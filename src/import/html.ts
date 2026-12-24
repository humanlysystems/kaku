// A small, forgiving HTML reader for the bodies of imported posts. It builds a tree that
// to-body.ts turns into Kaku's editor document; the HTML itself is never stored. Scripts, styles,
// forms and embedded objects are dropped with everything inside them, and nesting past
// IMPORT_LIMITS.htmlDepth is flattened, so hostile markup can neither run nor blow the stack.

import { IMPORT_LIMITS } from "../config";
import { ownValue } from "../lib/own";

export interface HtmlElement {
  tag: string;
  attributes: Record<string, string>;
  children: HtmlNode[];
}

export type HtmlNode = HtmlElement | string;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements whose content is never text for the reader: dropped whole. */
const DROPPED = new Set(["script", "style", "noscript", "template", "textarea", "select", "button", "form", "object", "svg", "math", "head", "title", "canvas", "audio", "video"]);
const BLOCKS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table", "figure", "hr", "section", "article", "header", "footer", "aside", "dl", "dd", "dt"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00A0", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»", middot: "·", bull: "•", deg: "°", times: "×", eacute: "é", egrave: "è", aacute: "á", agrave: "à",
  oacute: "ó", uacute: "ú", iacute: "í", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä", szlig: "ß", euro: "€", pound: "£", shy: "",
};

/** Decodes character references; an unknown named one is left as written. */
export function decodeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, entity: string) => {
    if (entity.startsWith("#")) {
      const code = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
    }
    return ownValue(NAMED, entity) ?? whole;
  });
}

function readAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = match[1]!.toLowerCase();
    if (!(name in attributes)) attributes[name] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

/** Reads HTML into a list of top-level nodes. Never throws: broken markup reads as best it can. */
export function parseHtml(source: string): HtmlNode[] {
  const root: HtmlElement = { tag: "#root", attributes: {}, children: [] };
  const stack: HtmlElement[] = [root];
  const top = () => stack[stack.length - 1]!;
  const closeTo = (tag: string) => {
    const at = stack.map((element) => element.tag).lastIndexOf(tag);
    if (at > 0) stack.length = at;
  };
  const closeOpenItem = () => {
    const tags = stack.map((element) => element.tag);
    const item = tags.lastIndexOf("li");
    if (item > 0 && item > Math.max(tags.lastIndexOf("ul"), tags.lastIndexOf("ol"))) stack.length = item;
  };
  const lower = source.toLowerCase();
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("<", index);
    const textEnd = open === -1 ? source.length : open;
    if (textEnd > index) top().children.push(decodeHtml(source.slice(index, textEnd)));
    if (open === -1) break;
    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4);
      index = end === -1 ? source.length : end + 3;
      continue;
    }
    // The tag ends at the next >; a > inside a quoted attribute value is rare enough to read as the end.
    const close = source.indexOf(">", open);
    if (close === -1) {
      top().children.push(decodeHtml(source.slice(open)));
      break;
    }
    const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)([^>]*)>$/.exec(source.slice(open, close + 1));
    if (!match) {
      // A < that starts no tag is text, as browsers read it.
      top().children.push("<");
      index = open + 1;
      continue;
    }
    index = open + match[0].length;
    const tag = match[2]!.toLowerCase();
    if (match[1]) {
      if (tag === "p" && !stack.some((element) => element.tag === "p")) continue;
      closeTo(tag);
      continue;
    }
    if (DROPPED.has(tag)) {
      const end = lower.indexOf(`</${tag}`, index);
      index = end === -1 ? source.length : source.indexOf(">", end) + 1 || source.length;
      continue;
    }
    // A block inside an open paragraph ends the paragraph, and a list item ends the one before it in
    // the same list only: an <li> of a nested list leaves the outer item open, so the nesting stays.
    if (BLOCKS.has(tag) && stack.some((element) => element.tag === "p")) closeTo("p");
    if (tag === "li") closeOpenItem();
    const element: HtmlElement = { tag, attributes: readAttributes(match[3] ?? ""), children: [] };
    top().children.push(element);
    if (!VOID.has(tag) && !match[3]?.trimEnd().endsWith("/") && stack.length <= IMPORT_LIMITS.htmlDepth) stack.push(element);
  }
  return root.children;
}

/** The text inside a node, line breaks as newlines. */
export function htmlText(node: HtmlNode): string {
  if (typeof node === "string") return node;
  if (node.tag === "br") return "\n";
  return node.children.map(htmlText).join("");
}

/** The first element in document order that passes `test`. */
export function findElement(nodes: readonly HtmlNode[], test: (element: HtmlElement) => boolean): HtmlElement | null {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (test(node)) return node;
    const found = findElement(node.children, test);
    if (found) return found;
  }
  return null;
}

/** Every element in document order that passes `test`. */
export function findElements(nodes: readonly HtmlNode[], test: (element: HtmlElement) => boolean, found: HtmlElement[] = []): HtmlElement[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (test(node)) found.push(node);
    findElements(node.children, test, found);
  }
  return found;
}

export const hasClass = (element: HtmlElement, name: string): boolean => (element.attributes.class ?? "").split(/\s+/).includes(name);

const escapeAttribute = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Writes a parsed tree back as HTML, for a source that picks part of a file before the converter reads it. */
export function serialiseHtml(nodes: readonly HtmlNode[]): string {
  return nodes
    .map((node) => {
      if (typeof node === "string") return node.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const attributes = Object.entries(node.attributes).map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join("");
      return VOID.has(node.tag) ? `<${node.tag}${attributes}>` : `<${node.tag}${attributes}>${serialiseHtml(node.children)}</${node.tag}>`;
    })
    .join("");
}
