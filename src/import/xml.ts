// A small XML reader for export files (WordPress WXR, Blogger Atom, Tumblr posts.xml). An export is
// hostile input, so the reader accepts much less than XML allows: any DOCTYPE is refused, which rules
// out external and internal entities at once; only the five predefined entities and numeric
// character references are read; and the file size, the nesting depth and the number of elements are
// capped. CDATA sections and comments are read; processing instructions are skipped.

import { IMPORT_LIMITS } from "../config";
import { ownValue } from "../lib/own";

export interface XmlElement {
  /** The qualified name as written, such as wp:post_name. */
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
}

export type XmlNode = XmlElement | string;

export class XmlError extends Error {}

const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const NAME = /^[A-Za-z_][\w.:-]*/;

/** Replaces the predefined entities and numeric references; any other entity makes the file unreadable. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]+);/g, (_whole, entity: string) => {
    if (entity.startsWith("#")) {
      const code = entity[1] === "x" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
    }
    const known = ownValue(PREDEFINED, entity);
    if (known === undefined) throw new XmlError(`The file uses an entity, &${entity};, that Kaku does not read.`);
    return known;
  });
}

function readAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[match[1]!] = decodeEntities(match[2] ?? match[3] ?? "");
  return attributes;
}

/** Reads a whole document into its root element. Throws XmlError when the file is not one Kaku reads. */
export function parseXml(source: string): XmlElement {
  if (source.length > IMPORT_LIMITS.fileBytes) throw new XmlError("The file is too large.");
  const root: XmlElement = { name: "#document", attributes: {}, children: [] };
  const stack: XmlElement[] = [root];
  let elements = 0;
  let index = 0;
  const top = () => stack[stack.length - 1]!;
  while (index < source.length) {
    const open = source.indexOf("<", index);
    const textEnd = open === -1 ? source.length : open;
    if (textEnd > index) {
      const text = source.slice(index, textEnd);
      if (stack.length > 1) top().children.push(decodeEntities(text));
      else if (text.trim()) throw new XmlError("The file has text outside its root element.");
    }
    if (open === -1) break;
    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4);
      if (end === -1) throw new XmlError("A comment in the file is never closed.");
      index = end + 3;
    } else if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9);
      if (end === -1) throw new XmlError("A CDATA section in the file is never closed.");
      if (stack.length > 1) top().children.push(source.slice(open + 9, end));
      index = end + 3;
    } else if (source.startsWith("<?", open)) {
      const end = source.indexOf("?>", open + 2);
      if (end === -1) throw new XmlError("The file's XML declaration is never closed.");
      index = end + 2;
    } else if (source.startsWith("<!", open)) {
      // DOCTYPE, ENTITY and the rest: an export never needs them, and they are how entity attacks start.
      throw new XmlError("The file declares a document type, which Kaku does not read.");
    } else if (source.startsWith("</", open)) {
      const end = source.indexOf(">", open);
      if (end === -1) throw new XmlError("The file ends inside a tag.");
      const name = source.slice(open + 2, end).trim();
      if (stack.length < 2 || top().name !== name) throw new XmlError(`The file closes <${name}> where it is not open.`);
      stack.pop();
      index = end + 1;
    } else {
      const end = tagEnd(source, open);
      const inside = source.slice(open + 1, end);
      const selfClosing = inside.endsWith("/");
      const body = selfClosing ? inside.slice(0, -1) : inside;
      const name = NAME.exec(body)?.[0];
      if (!name) throw new XmlError("The file has a tag with no name.");
      if (++elements > IMPORT_LIMITS.xmlElements) throw new XmlError("The file holds too many elements.");
      const element: XmlElement = { name, attributes: readAttributes(body.slice(name.length)), children: [] };
      top().children.push(element);
      if (!selfClosing) {
        if (stack.length > IMPORT_LIMITS.xmlDepth) throw new XmlError("The file nests elements too deeply.");
        stack.push(element);
      }
      index = end + 1;
    }
  }
  if (stack.length > 1) throw new XmlError(`The file ends before <${top().name}> is closed.`);
  const element = root.children.find((child): child is XmlElement => typeof child !== "string");
  if (!element) throw new XmlError("The file holds no XML.");
  return element;
}

/** The index of the > that ends the tag opened at `open`, skipping > inside quoted attribute values. */
function tagEnd(source: string, open: number): number {
  let quote = "";
  for (let index = open + 1; index < source.length; index++) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === '"' || character === "'") quote = character;
    else if (character === ">") return index;
  }
  throw new XmlError("The file ends inside a tag.");
}

/** Child elements with the qualified name `name`, such as wp:post_name. */
export const childrenNamed = (element: XmlElement, name: string): XmlElement[] => element.children.filter((child): child is XmlElement => typeof child !== "string" && child.name === name);

export const firstChild = (element: XmlElement, name: string): XmlElement | undefined => childrenNamed(element, name)[0];

/** All the text inside an element, its descendants' included. */
export function textOf(element: XmlElement | undefined): string {
  if (!element) return "";
  return element.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

export const childText = (element: XmlElement, name: string): string => textOf(firstChild(element, name)).trim();
