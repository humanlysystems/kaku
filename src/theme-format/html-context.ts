// Follows a template's literal HTML, character by character, so the parser knows where each
// placeholder sits: between tags, inside a quoted attribute value, or somewhere it may not go (a tag
// name, an attribute name, an unquoted value, a comment). It also refuses the markup that would let a
// theme run script on the page, since an uploaded theme's scripts stay off until the owner turns
// them on: <script> and friends, event handler attributes and javascript: links.

import type { Escape } from "./types";

export type HtmlState =
  | "data"
  /** Just after a literal "<": a placeholder here would write a tag name. */
  | "tag-open"
  | "tag-name"
  | "end-tag"
  | "in-tag"
  | "attribute-name"
  | "after-attribute-name"
  | "before-value"
  | "value-double"
  | "value-single"
  | "value-unquoted"
  | "comment";

type AttributeKind = "plain" | "url" | "style";

/** Everything a branch of a block must end with to match its start. */
export interface HtmlSnapshot {
  state: HtmlState;
  attributeKind: AttributeKind;
  /** True while nothing has been written in the current attribute value. */
  valueStart: boolean;
  /** Literal characters written in the current attribute value. */
  written: number;
  /** True once the value holds ":", "/", "?" or "#": text after it can no longer change the scheme. */
  settled: boolean;
  /** True once the value holds "/", "?" or "#", after which a character reference cannot spell a scheme. */
  pathStarted: boolean;
  /** True when a "&" came before any "/", "?" or "#": a character reference could spell the scheme. */
  referenceInScheme: boolean;
  /** The value's first SCHEME_HEAD_LENGTH characters without whitespace and control characters. */
  schemeHead: string;
  /** Which attribute value this is, so a branch that opens a new value is told apart. */
  value: number;
  /**
   * True right after a block tag inside a start tag. The next character must then end the attribute
   * (space, "/" or ">"): browsers join the text on both sides of a block into one name, so
   * <me{{#if x}}{{/if}}ta> would be <meta> to them while this reader saw <me ta>.
   */
  afterBlockInTag?: boolean;
}

/** Elements a template may not write. Styles live in assets/*.css and scripts in assets/scripts. */
const REFUSED_ELEMENTS = new Set(["script", "style", "iframe", "frame", "frameset", "object", "embed", "base", "meta", "link", "html", "head", "body", "noscript", "template", "animate", "set", "animatemotion", "animatetransform", "handler",
  // Text-only elements: the browser reads everything up to their end tag as text, so this reader's
  // view of tags and attributes inside them would not match the browser's.
  "textarea", "title", "xmp", "noembed", "noframes", "plaintext"]);

/** Attributes whose value is an address, so a placed value must not carry a script scheme. */
const URL_ATTRIBUTES = new Set(["href", "src", "srcset", "action", "formaction", "poster", "cite", "data", "xlink:href", "background", "manifest", "ping", "longdesc", "usemap", "imagesrcset", "lowsrc", "dynsrc"]);

const REFUSED_ATTRIBUTES = new Set(["srcdoc", "http-equiv"]);

const SCRIPT_SCHEME = /^(?:javascript|vbscript|data):/i;

export class HtmlRefusal extends Error {
  constructor(readonly offset: number, reason: string) {
    super(reason);
  }
}

const isSpace = (character: string): boolean => character === " " || character === "\n" || character === "\t" || character === "\r" || character === "\f";
const isLetter = (character: string): boolean => /[A-Za-z]/.test(character);

/**
 * What decides a link's scheme, kept as the value is read. A character reference before a link's first
 * "/", "?" or "#" could spell a scheme, as in &#106;avascript: or javascript&colon;, so it is refused
 * there; references in a path or query are fine.
 */
type LinkStart = Pick<HtmlSnapshot, "written" | "settled" | "pathStarted" | "referenceInScheme" | "schemeHead">;

const EMPTY_LINK_START: LinkStart = { written: 0, settled: false, pathStarted: false, referenceInScheme: false, schemeHead: "" };

const linkStartOf = ({ written, settled, pathStarted, referenceInScheme, schemeHead }: LinkStart): LinkStart => ({ written, settled, pathStarted, referenceInScheme, schemeHead });

/** Characters of a scheme SCRIPT_SCHEME needs to see: "javascript:" is its longest. */
const SCHEME_HEAD_LENGTH = "javascript:".length;

/** Characters that end a link's scheme, or show it has none. */
const SCHEME_END = new Set([":", "/", "?", "#"]);

export class HtmlContext {
  private snapshotValue: HtmlSnapshot = { state: "data", attributeKind: "plain", valueStart: false, ...EMPTY_LINK_START, value: 0 };
  /** Attribute values started so far; kept outside the snapshot so a restored branch never reuses a number. */
  private valuesStarted = 0;
  private name = "";
  /** Characters read since a comment's "<!--", for the browser's early endings "<!-->" and "<!--->". */
  private commentLength = 0;
  /** True once a space follows a block inside a tag, while the next character is still unread. */
  private spacedAfterBlock = false;

  get state(): HtmlState {
    return this.snapshotValue.state;
  }

  snapshot(): HtmlSnapshot {
    return { ...this.snapshotValue };
  }

  restore(snapshot: HtmlSnapshot): void {
    this.snapshotValue = { ...snapshot };
  }

  /** True when two places in the HTML are the same kind of place, as a block's branches must be. */
  static same(left: HtmlSnapshot, right: HtmlSnapshot): boolean {
    return left.state === right.state && left.attributeKind === right.attributeKind;
  }

  /** Reads literal template text starting at `offset` in the file. */
  feed(text: string, offset: number): void {
    for (let index = 0; index < text.length; index++) this.step(text, index, offset + index);
  }

  /**
   * Called before a block tag: a tag or attribute name in progress ends there, so a block can add
   * attributes, as in <a{{#if x}} class="y"{{/if}}>.
   */
  beforeBlock(offset: number): void {
    const current = this.snapshotValue;
    if (current.state === "tag-name" || current.state === "attribute-name" || current.state === "after-attribute-name" || current.state === "in-tag") {
      current.afterBlockInTag = true;
      this.spacedAfterBlock = false;
    }
    if (current.state === "tag-name") this.endTagName(offset, "in-tag");
    else if (current.state === "attribute-name" || current.state === "after-attribute-name") this.endAttributeName(offset, "in-tag");
    else if (current.state === "before-value") throw new HtmlRefusal(offset, "A block cannot stand in place of an attribute value; put it inside the quotes.");
    else if (current.state === "tag-open" || current.state === "value-unquoted" || current.state === "comment" || current.state === "end-tag") throw new HtmlRefusal(offset, this.misplacedReason());
  }

  /** How a value placed here is written, or a refusal when a value may not go here. */
  escapeHere(offset: number): Escape {
    const current = this.snapshotValue;
    if (current.state === "data") return "html";
    if (current.state === "value-double" || current.state === "value-single") {
      if (current.attributeKind === "style") throw new HtmlRefusal(offset, "A value cannot be placed in a style attribute; themes style pages from assets/*.css.");
      // Text or an earlier value before a placeholder could join with it into a scheme ("j" + "ava" +
      // "script:", or an empty first value then "javascript"), and the url-part escape sees only the
      // value; so a link's written text must settle its scheme before a mid-link value.
      if (current.attributeKind === "url" && !current.valueStart && !current.settled) throw new HtmlRefusal(offset, "Write the start of a link before any value placed in it, such as /tag/{{name}}.");
      const escape: Escape = current.attributeKind === "url" ? (current.valueStart ? "url" : "url-part") : "attribute";
      current.valueStart = false;
      return escape;
    }
    throw new HtmlRefusal(offset, this.misplacedReason());
  }

  private misplacedReason(): string {
    switch (this.snapshotValue.state) {
      case "tag-open":
      case "tag-name":
      case "end-tag":
        return "A placeholder cannot be part of a tag name.";
      case "in-tag":
      case "attribute-name":
      case "after-attribute-name":
        return "A placeholder cannot be an attribute name; place it inside a quoted value, as in class=\"{{name}}\".";
      case "before-value":
      case "value-unquoted":
        return "Attribute values that hold a placeholder must be quoted, as in href=\"{{entry.url}}\".";
      case "comment":
        return "A placeholder cannot sit inside an HTML comment.";
      default:
        return "A placeholder cannot sit here.";
    }
  }

  private step(text: string, index: number, offset: number): void {
    const character = text[index] ?? "";
    const current = this.snapshotValue;
    if (current.afterBlockInTag) {
      if (current.state === "in-tag" && isSpace(character)) this.spacedAfterBlock = true;
      else {
        const spaced = this.spacedAfterBlock;
        current.afterBlockInTag = false;
        this.spacedAfterBlock = false;
        // Browsers keep an attribute name waiting for its "=" across spaces, so "href {{#if}}{{/if}} =" gives
        // href the value; this reader has ended the name at the block, so an "=" here is refused.
        if (current.state === "in-tag" && character === "=") throw new HtmlRefusal(offset, "A block inside a tag cannot be followed by =: put the block around the whole attribute.");
        if (current.state === "in-tag" && !spaced && character !== "/" && character !== ">") throw new HtmlRefusal(offset, "A block inside a tag must be followed by a space, / or >: text right after it would join the name before it.");
      }
    }
    switch (current.state) {
      case "data":
        if (character === "<") current.state = "tag-open";
        return;
      case "tag-open":
        if (isLetter(character)) {
          this.name = character;
          current.state = "tag-name";
        } else if (character === "/") current.state = "end-tag";
        else if (character === "!") {
          // Only comments: browsers read <!DOCTYPE, <![CDATA[ (inside svg) and the rest by rules this
          // reader does not follow, so text after them could be markup to the browser.
          if (!text.startsWith("--", index + 1)) throw new HtmlRefusal(offset, "Templates can hold <!-- comments --> but no other <! declarations; Kaku writes the doctype.");
          current.state = "comment";
          this.commentLength = -2;
        }
        else if (character === "?") throw new HtmlRefusal(offset, "Templates cannot hold <? processing instructions.");
        else if (character === "<") current.state = "tag-open";
        else current.state = "data";
        return;
      case "tag-name":
        if (isSpace(character) || character === "/") this.endTagName(offset, "in-tag");
        else if (character === ">") this.endTagName(offset, "data");
        else this.name += character;
        return;
      case "end-tag":
        // A closing tag holds only its name: browsers read attributes there too, so a ">" inside a
        // quoted value would not end it for them while it would for this reader.
        if (character === ">") current.state = "data";
        else if (!/[A-Za-z0-9-]/.test(character) && !isSpace(character)) throw new HtmlRefusal(offset, "A closing tag holds only its name, as in </p>.");
        return;
      case "comment": {
        // A comment ends at "-->", at "--!>", and, as browsers read it, at once after "<!--" with
        // ">" or "->". The two dashes of "<!--" count first, so commentLength is 0 right after them.
        const before = text.slice(Math.max(0, index - 3), index);
        const earlyEnd = this.commentLength === 0 || (this.commentLength === 1 && text[index - 1] === "-");
        if (character === ">" && ((before.endsWith("--") && this.commentLength >= 2) || (before === "--!" && this.commentLength >= 3) || earlyEnd)) current.state = "data";
        this.commentLength += 1;
        return;
      }
      case "in-tag":
        if (character === ">") current.state = "data";
        else if (!isSpace(character) && character !== "/") {
          this.name = character;
          current.state = "attribute-name";
        }
        return;
      case "attribute-name":
        if (character === "=") this.endAttributeName(offset, "before-value");
        else if (isSpace(character)) this.endAttributeName(offset, "after-attribute-name");
        else if (character === ">") this.endAttributeName(offset, "data");
        else if (character === "/") this.endAttributeName(offset, "in-tag");
        else this.name += character;
        return;
      case "after-attribute-name":
        if (character === "=") current.state = "before-value";
        else if (character === ">") current.state = "data";
        // As browsers read it, a "/" here ends the attribute: an "=" after it starts a new attribute
        // name, so <img alt /="..."> holds an attribute named ="..., not alt with a quoted value.
        else if (character === "/") current.state = "in-tag";
        else if (!isSpace(character)) {
          this.name = character;
          current.state = "attribute-name";
        }
        return;
      case "before-value":
        if (isSpace(character)) return;
        current.valueStart = true;
        Object.assign(current, EMPTY_LINK_START);
        current.value = ++this.valuesStarted;
        if (character === '"') current.state = "value-double";
        else if (character === "'") current.state = "value-single";
        else if (character === ">") current.state = "data";
        else {
          current.state = "value-unquoted";
          this.addLiteral(character);
        }
        return;
      case "value-double":
      case "value-single":
        if (character === (current.state === "value-double" ? '"' : "'")) this.endValue(offset, "in-tag");
        else this.addLiteral(character);
        return;
      case "value-unquoted":
        if (isSpace(character)) this.endValue(offset, "in-tag");
        else if (character === ">") this.endValue(offset, "data");
        else this.addLiteral(character);
        return;
    }
  }

  private addLiteral(character: string): void {
    // What decides a link's scheme is kept as each character is read, so no check reads the value again.
    const current = this.snapshotValue;
    current.written += 1;
    current.valueStart = false;
    if (!current.settled && SCHEME_END.has(character)) current.settled = true;
    if (character === "&" && !current.pathStarted) current.referenceInScheme = true;
    if (character === "/" || character === "?" || character === "#") current.pathStarted = true;
    // Browsers drop whitespace and control characters inside a scheme, so they are left out here too.
    if (current.schemeHead.length < SCHEME_HEAD_LENGTH && character > " ") current.schemeHead += character;
  }

  private endTagName(offset: number, next: HtmlState): void {
    const element = this.name.toLowerCase();
    if (REFUSED_ELEMENTS.has(element)) throw new HtmlRefusal(offset, element === "script" ? "Templates cannot hold <script> elements; a theme's scripts go in assets/scripts." : `Templates cannot hold <${element}> elements.`);
    this.snapshotValue.state = next;
  }

  private endAttributeName(offset: number, next: HtmlState): void {
    const attribute = this.name.toLowerCase();
    if (attribute.startsWith("on")) throw new HtmlRefusal(offset, `Event handler attributes such as ${attribute} are not allowed; a theme's scripts go in assets/scripts.`);
    if (REFUSED_ATTRIBUTES.has(attribute)) throw new HtmlRefusal(offset, `The ${attribute} attribute is not allowed in templates.`);
    this.snapshotValue.attributeKind = URL_ATTRIBUTES.has(attribute) ? "url" : attribute === "style" ? "style" : "plain";
    this.snapshotValue.state = next;
  }

  private endValue(offset: number, next: HtmlState): void {
    if (this.snapshotValue.attributeKind === "url") checkScheme(offset, this.snapshotValue);
    this.snapshotValue.state = next;
    this.snapshotValue.attributeKind = "plain";
  }

  /** True while the HTML is inside a quoted link attribute value, where the literal so far is a link's start. */
  private inLinkValue(): boolean {
    const current = this.snapshotValue;
    return current.attributeKind === "url" && (current.state === "value-double" || current.state === "value-single");
  }

  /**
   * Called at a block's {{else}} and at its close, with the place the block started. Only one branch's
   * text reaches the page, and the value's end sees only the last branch, so inside a link each branch's
   * link start is checked here. A branch that adds text while the scheme is unsettled must settle it
   * itself, as {{#if a}}/notes{{/if}} does: otherwise its text joins the text around the block into a
   * scheme no single reading checked, as in {{#if a}}java{{else}}https{{/if}}script:.
   */
  endBranch(offset: number, start: HtmlSnapshot): void {
    if (!this.inLinkValue()) return;
    const { written, settled, value } = this.snapshotValue;
    // Within one value, text is only ever added, so the same count in the same value means none was.
    if (written === start.written && value === start.value) return;
    // The same value, already past its scheme at the block's start, keeps that scheme whatever the
    // branch adds, and the value's end checks it; reading the whole value at every block close would
    // make a long link slow. A branch that closed the value and opened another is checked here, since
    // an {{else}} drops its snapshot and the value's end never sees it.
    if (start.settled && value === start.value) return;
    checkScheme(offset, this.snapshotValue);
    if (!settled) throw new HtmlRefusal(offset, "Write the start of a link outside {{#if}} blocks: text in a block here would join the text around it into the link's scheme.");
  }

  /**
   * The link start a value carries on with after a block. A branch that left the scheme unsettled added no
   * text (endBranch refuses the rest), so its literal is the block's start; the text after the block
   * is checked against that one, since a settled branch cannot be joined into a scheme any more.
   */
  linkAfterBlock(branchEnds: readonly HtmlSnapshot[]): LinkStart {
    const current = linkStartOf(this.snapshotValue);
    if (!this.inLinkValue()) return current;
    const unsettled = branchEnds.find((end) => !end.settled);
    return unsettled ? linkStartOf(unsettled) : current;
  }
}

/** Refuses a link start that is, or spells with character references, a script scheme. */
function checkScheme(offset: number, start: LinkStart): void {
  if (start.referenceInScheme) throw new HtmlRefusal(offset, "Links in templates cannot spell their scheme with character references such as &#106;; write the address plainly.");
  if (SCRIPT_SCHEME.test(start.schemeHead)) throw new HtmlRefusal(offset, "Links in templates cannot use javascript:, vbscript: or data: addresses.");
}
