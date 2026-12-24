// Reads a template into its tree once. The syntax is exactly docs/design.md's: {{path}}, {{#if}},
// {{#unless}}, {{#each}} with {{else}}, {{> partial}}, {{> kaku/<part>}} and the helpers date,
// asset, first-letter and plural. There are no expressions: a tag is a path, a helper with literal
// or path arguments, or a block keyword, and nothing in it can call code.
//
// A line that holds only a block tag or a partial, and spaces, leaves no blank line behind, the way
// Mustache and Handlebars treat standalone tags, so templates can be laid out one tag per line.

import { HtmlContext, HtmlRefusal, type HtmlSnapshot } from "./html-context";
import { LineMap, TemplateError } from "./errors";
import { MAX_NESTING_DEPTH, MAX_PATH_SEGMENTS, MAX_TEMPLATE_CHARS } from "./limits";
import { tagWords, tokenize, type Token } from "./tokenizer";
import { HELPER_NAMES, type HelperArgument, type HelperName, type LoopVariable, type ParsedTemplate, type PathReference, type SourcePosition, type TemplateNode } from "./types";

// Names are capped at 64 characters, far past any field or partial name, so the text of a placeholder
// that is checked again each time a partial is placed costs the same whatever the template holds.
const SEGMENT = /^(?:[A-Za-z_][A-Za-z0-9_-]{0,63}|\d{1,9})$/;
const PARTIAL_NAME = /^(?=.{1,64}$)(?:kaku\/)?[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;
/**
 * Whether a file under templates/partials/ is named so a template can place it. Other names, such as
 * __proto__ or kaku/x (kaku/ names Kaku's own parts), are refused rather than kept unreachable.
 */
export function isPartialFileName(name: string): boolean {
  return PARTIAL_NAME.test(name) && !name.startsWith("kaku/");
}

const LOOP_VARIABLES: readonly LoopVariable[] = ["index", "first", "last"];
const BLOCKS = ["if", "unless", "each"] as const;
type BlockKind = (typeof BLOCKS)[number];

interface OpenBlock {
  kind: BlockKind;
  node: Extract<TemplateNode, { type: "if" | "each" }>;
  /** The list the next node goes into: the block's first branch, then its {{else}} branch. */
  target: TemplateNode[];
  start: HtmlSnapshot;
  /** Set once {{else}} is read: the HTML place the first branch ended at. */
  firstBranchEnd: HtmlSnapshot | null;
  at: SourcePosition;
}

/** Reads a path such as entry.title, this, this.url or @index. Returns null when it is not one. */
export function parsePath(text: string): PathReference | null {
  if (text.startsWith("@")) {
    const variable = text.slice(1) as LoopVariable;
    return LOOP_VARIABLES.includes(variable) ? { kind: "loop", variable } : null;
  }
  const segments = text === "." ? ["this"] : text.split(".");
  if (segments.length > MAX_PATH_SEGMENTS || !segments.every((segment) => SEGMENT.test(segment))) return null;
  if (segments[0] === "this") return { kind: "this", segments: segments.slice(1) };
  return /^\d/.test(segments[0] ?? "") ? null : { kind: "name", segments };
}

class Parser {
  private readonly lines: LineMap;
  private readonly html = new HtmlContext();
  private readonly root: TemplateNode[] = [];
  private readonly open: OpenBlock[] = [];
  private readonly tokens: Token[];
  /** The text node each text token became, so a standalone tag can trim the spaces before it. */
  private readonly textNodes = new Map<number, Extract<TemplateNode, { type: "text" }>>();
  private readonly originals = new Map<number, string>();

  constructor(
    private readonly source: string,
    private readonly file: string,
  ) {
    this.lines = new LineMap(source);
    this.tokens = tokenize(source, file, this.lines);
    this.tokens.forEach((token, index) => token.kind === "text" && this.originals.set(index, token.text));
  }

  parse(): ParsedTemplate {
    this.tokens.forEach((token, index) => (token.kind === "text" ? this.text(token, index) : this.tag(token, index)));
    const unclosed = this.open.at(-1);
    if (unclosed) throw this.error(unclosed.at, `{{#${unclosed.kind}}} is never closed with {{/${unclosed.kind}}}.`);
    if (this.html.state !== "data") throw this.error(this.lines.at(this.source.length), "The template ends inside a tag, attribute or comment.");
    return { file: this.file, nodes: this.root };
  }

  private get target(): TemplateNode[] {
    return this.open.at(-1)?.target ?? this.root;
  }

  private error(at: SourcePosition, reason: string): TemplateError {
    return new TemplateError(this.file, at, reason);
  }

  private guarded<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (error instanceof HtmlRefusal) throw this.error(this.lines.at(error.offset), error.message);
      throw error;
    }
  }

  private text(token: Extract<Token, { kind: "text" }>, index: number): void {
    if (!token.text) return;
    this.guarded(() => this.html.feed(token.text, token.offset));
    const node = { type: "text" as const, text: token.text };
    this.textNodes.set(index, node);
    this.target.push(node);
  }

  /**
   * Drops the line a standalone tag sits on: the spaces before it on its line and the line break
   * after it. Only between tags, where whitespace never changes what the HTML means. The test reads
   * each text as written, so two standalone tags on neighbouring lines both count.
   */
  private trimStandalone(index: number): void {
    if (this.html.state !== "data") return;
    const last = this.tokens.length - 1;
    const before = index > 0 ? this.originalText(index - 1) : "\n";
    const after = index < last ? this.originalText(index + 1) : "\n";
    const beforeOk = before !== null && (/\n[ \t]*$/.test(before) || (index - 1 === 0 && /^[ \t]*$/.test(before)));
    const afterOk = after !== null && (/^[ \t]*\r?\n/.test(after) || (index + 1 === last && /^[ \t]*$/.test(after)));
    if (!beforeOk || !afterOk) return;
    const previousNode = this.textNodes.get(index - 1);
    // beforeOk leaves only spaces and tabs after the last line break, so cutting there trims them; a
    // trailing /[ \t]*$/ would be retried from every space of a long run and make the check slow.
    if (previousNode) previousNode.text = previousNode.text.slice(0, previousNode.text.lastIndexOf("\n") + 1);
    const next = this.tokens[index + 1];
    if (next?.kind === "text") {
      const skipped = next.text.match(/^[ \t]*(?:\r?\n)?/)?.[0] ?? "";
      next.text = next.text.slice(skipped.length);
      next.offset += skipped.length;
    }
  }

  /** A text token's text as the file has it, before any standalone trimming; null for a tag. */
  private originalText(index: number): string | null {
    const token = this.tokens[index];
    return token?.kind === "text" ? (this.originals.get(index) ?? token.text) : null;
  }

  private tag(token: Extract<Token, { kind: "tag" }>, index: number): void {
    const at = this.lines.at(token.offset);
    const { body } = token;
    if (body.startsWith("#")) return this.openBlock(body.slice(1), token.offset, at, index);
    if (body === "else") return this.elseBranch(token.offset, at, index);
    if (body.startsWith("/")) return this.closeBlock(body.slice(1).trim(), token.offset, at, index);
    if (body.startsWith(">")) return this.partial(body.slice(1).trim(), at, index);
    this.placeValue(body, token.offset, at);
  }

  private openBlock(text: string, offset: number, at: SourcePosition, index: number): void {
    const words = tagWords(text);
    const kind = words?.[0]?.word as BlockKind | undefined;
    if (!words || !kind || !BLOCKS.includes(kind)) throw this.error(at, `Unknown block {{#${text}}}. The blocks are {{#if}}, {{#unless}} and {{#each}}.`);
    const subject = words[1];
    if (words.length !== 2 || !subject || subject.quoted) throw this.error(at, `{{#${kind}}} takes one placeholder, as in {{#${kind} entry.cover}}; there are no expressions.`);
    const path = parsePath(subject.word);
    if (!path) throw this.error(at, `"${subject.word}" is not a placeholder name.`);
    if (this.open.length >= MAX_NESTING_DEPTH) throw this.error(at, `Blocks are nested more than ${MAX_NESTING_DEPTH} deep.`);
    this.trimStandalone(index);
    this.guarded(() => this.html.beforeBlock(offset));
    const node: OpenBlock["node"] = kind === "each" ? { type: "each", path, body: [], otherwise: [], at } : { type: "if", path, negate: kind === "unless", then: [], otherwise: [], at };
    this.target.push(node);
    this.open.push({ kind, node, target: node.type === "each" ? node.body : node.then, start: this.html.snapshot(), firstBranchEnd: null, at });
  }

  private elseBranch(offset: number, at: SourcePosition, index: number): void {
    const block = this.open.at(-1);
    if (!block) throw this.error(at, "{{else}} sits outside any {{#if}}, {{#unless}} or {{#each}}.");
    if (block.firstBranchEnd) throw this.error(at, `{{#${block.kind}}} already has an {{else}}.`);
    this.trimStandalone(index);
    this.guarded(() => this.html.beforeBlock(offset));
    this.requireSamePlace(block, at);
    this.guarded(() => this.html.endBranch(offset, block.start));
    block.firstBranchEnd = this.html.snapshot();
    block.target = block.node.otherwise;
    this.html.restore(block.start);
  }

  private closeBlock(kind: string, offset: number, at: SourcePosition, index: number): void {
    const block = this.open.at(-1);
    if (!block) throw this.error(at, `{{/${kind}}} closes a block that was never opened.`);
    if (block.kind !== kind) throw this.error(at, `{{/${kind}}} closes {{#${block.kind}}}, opened at line ${block.at.line}; close it with {{/${block.kind}}}.`);
    this.trimStandalone(index);
    this.guarded(() => this.html.beforeBlock(offset));
    this.requireSamePlace(block, at);
    this.guarded(() => this.html.endBranch(offset, block.start));
    // Either branch may have run, and an {{#each}} body may run any number of times, so a link
    // attribute counts as unwritten after the block if it was unwritten at either end. Without an
    // {{else}} the other branch is the empty one, which ends where the block started.
    const end = this.html.snapshot();
    const otherBranch = block.firstBranchEnd ?? block.start;
    this.html.restore({ ...end, valueStart: block.start.valueStart || end.valueStart || otherBranch.valueStart, ...this.html.linkAfterBlock([end, otherBranch]) });
    this.open.pop();
  }

  private requireSamePlace(block: OpenBlock, at: SourcePosition): void {
    if (!HtmlContext.same(block.start, this.html.snapshot())) throw this.error(at, `The {{#${block.kind}}} opened at line ${block.at.line} ends in a different place in the HTML than it starts, such as inside a tag or an attribute. Open and close each block in the same place.`);
  }

  private partial(name: string, at: SourcePosition, index: number): void {
    if (!PARTIAL_NAME.test(name)) throw this.error(at, `"${name}" is not a partial name. Partials are named like card or kaku/comments.`);
    this.trimStandalone(index);
    if (this.html.state !== "data") throw this.error(at, "A partial can only be placed between tags.");
    this.target.push({ type: "partial", name, at });
  }

  private placeValue(body: string, offset: number, at: SourcePosition): void {
    const words = tagWords(body);
    if (!words || words.length === 0) throw this.error(at, `{{${body}}} has an unclosed quote.`);
    const [first, ...rest] = words;
    if (!first || first.quoted) throw this.error(at, `{{${body}}} starts with a string; a placeholder starts with a name, as in {{entry.title}}.`);
    const helper = (HELPER_NAMES as readonly string[]).includes(first.word) ? (first.word as HelperName) : null;
    if (!helper) {
      if (rest.length > 0) throw this.error(at, `Unknown helper "${first.word}". The helpers are date, asset, first-letter and plural; there are no others.`);
      const path = parsePath(first.word);
      if (!path) throw this.error(at, `"${first.word}" is not a placeholder name.`);
      this.target.push({ type: "value", path, escape: this.guarded(() => this.html.escapeHere(offset)), at });
      return;
    }
    if (rest.length === 0) throw this.error(at, `The ${helper} helper needs a value, as in {{${helper} ${helper === "asset" ? '"images/logo.png"' : "entry.title"}}}.`);
    const args = rest.map((word): HelperArgument => {
      if (word.quoted) return { kind: "literal", value: word.word };
      if (/^-?\d+$/.test(word.word)) return { kind: "literal", value: Number(word.word) };
      const path = parsePath(word.word);
      if (!path) throw this.error(at, `"${word.word}" is not a placeholder name.`);
      return path;
    });
    this.target.push({ type: "helper", name: helper, args, escape: this.guarded(() => this.html.escapeHere(offset)), at });
  }
}

/** Reads one template file into its tree. Throws a TemplateError with the file, line and column. */
export function parseTemplate(source: string, file: string): ParsedTemplate {
  if (source.length > MAX_TEMPLATE_CHARS) throw new TemplateError(file, null, `The template is ${source.length} characters long; the limit is ${MAX_TEMPLATE_CHARS}.`);
  return new Parser(source, file).parse();
}
