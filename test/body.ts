// Short ways to write an entry's body in tests, as the editor stores it.

import { bodyFromText, storedBody } from "../src/content/body";

export interface BodyNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: BodyNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

/** Plain text as a stored body. */
export const plain = (text: string): string => storedBody(bodyFromText(text));

export const words = (text: string): BodyNode => ({ type: "text", text });
export const link = (text: string, href: string): BodyNode => ({ type: "text", text, marks: [{ type: "link", attrs: { href } }] });
export const paragraph = (...content: (BodyNode | string)[]): BodyNode => ({ type: "paragraph", content: content.map((item) => (typeof item === "string" ? words(item) : item)) });
export const heading = (text: string, level: 2 | 3 = 2): BodyNode => ({ type: "heading", attrs: { level }, content: [words(text)] });
export const quote = (text: string): BodyNode => ({ type: "blockquote", content: [paragraph(text)] });
export const photo = (src: string, alt = "", caption = ""): BodyNode => ({ type: "image", attrs: { src, alt, caption } });
export const embed = (url: string): BodyNode => ({ type: "embed", attrs: { url } });
export const support: BodyNode = { type: "support" };

/** Blocks as a stored body. */
export const stored = (...blocks: BodyNode[]): string => JSON.stringify({ type: "doc", content: blocks });
