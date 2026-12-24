// Turns an imported item's HTML into Kaku's editor document (src/content/body.ts), element by
// element. Only what the schema has survives: paragraphs, two heading sizes, quotes, lists, code,
// tables, images with captions, YouTube and Vimeo videos, and bold, italic, code and link marks.
// Everything else keeps only its text. The result then goes through checkedBody, the same check as a
// save from the editor, so an import can store nothing the editor could not.

import { languageFromClasses } from "../content/code-languages";
import { type Mark, type Node } from "prosemirror-model";
import { bodySchema, checkedBody, storedBody } from "../content/body";
import { safeUrl } from "../lib/html";
import { videoLink } from "../lib/video-links";
import { type HtmlElement, type HtmlNode, htmlText, parseHtml } from "./html";
import { ownValue } from "../lib/own";

const { nodes, marks } = bodySchema;

export interface ConvertOptions {
  /** WordPress keeps paragraphs as blank lines and line breaks as newlines, outside any <p>. */
  newlines: "wordpress" | "html";
  /** Reads a relative image or link address; returns null to drop it. */
  resolve: (address: string, kind: "image" | "link") => string | null;
}

export interface ConvertedBody {
  /** The stored document, or "" for an empty body. */
  body: string;
  images: string[];
}

const CONTAINERS = new Set(["div", "section", "article", "main", "header", "footer", "aside", "center", "span", "font", "body", "html", "dl", "dd", "dt", "details", "summary", "picture"]);
const HEADINGS: Record<string, 2 | 3> = { h1: 2, h2: 2, h3: 3, h4: 3, h5: 3, h6: 3 };

/** A YouTube player address written as youtube.com/embed, read as the nocookie player videoLink knows. */
function videoAddress(src: string): string | null {
  const address = src.startsWith("//") ? `https:${src}` : src;
  const embed = /^https?:\/\/(?:www\.)?youtube\.com\/embed\/([A-Za-z0-9_-]{11})/.exec(address);
  const candidate = embed ? `https://www.youtube-nocookie.com/embed/${embed[1]}` : address.replace(/^http:/, "https:");
  return videoLink(candidate) ? candidate : null;
}

class Converter {
  readonly images: string[] = [];

  constructor(private readonly options: ConvertOptions) {}

  private image(element: HtmlElement, caption = ""): Node | null {
    const src = this.options.resolve(element.attributes.src ?? element.attributes["data-src"] ?? "", "image");
    if (!src) return null;
    if (!this.images.includes(src)) this.images.push(src);
    return nodes.image.create({ src, alt: (element.attributes.alt ?? "").trim().slice(0, 500), caption: caption.trim().slice(0, 500) });
  }

  /** Inline content: text with marks, line breaks; images found inline come back as blocks after. */
  private inline(children: readonly HtmlNode[], active: readonly Mark[], out: Node[], blocks: Node[], preserve: boolean): void {
    for (const child of children) {
      if (typeof child === "string") {
        const text = preserve ? child : child.replace(/\s+/g, " ");
        if (!text) continue;
        if (this.options.newlines === "wordpress" && !preserve) {
          child.split("\n").forEach((line, index) => {
            if (index > 0) out.push(nodes.hard_break.create());
            const cleaned = line.replace(/\s+/g, " ");
            if (cleaned) out.push(bodySchema.text(cleaned, active));
          });
        } else out.push(bodySchema.text(text, active));
        continue;
      }
      const tag = child.tag;
      if (tag === "br") out.push(nodes.hard_break.create());
      else if (tag === "img") {
        const image = this.image(child);
        if (image) blocks.push(image);
      } else if (tag === "iframe") {
        const url = videoAddress(child.attributes.src ?? "");
        if (url) blocks.push(nodes.embed.create({ url }));
      } else {
        let next = active;
        if (tag === "strong" || tag === "b") next = marks.strong.create().addToSet(active);
        else if (tag === "em" || tag === "i") next = marks.em.create().addToSet(active);
        else if (tag === "code" || tag === "kbd" || tag === "tt") next = marks.code.create().addToSet(active);
        else if (tag === "a") {
          const href = this.options.resolve(child.attributes.href ?? "", "link");
          if (href && safeUrl(href)) next = marks.link.create({ href }).addToSet(active);
        }
        this.inline(child.children, next, out, blocks, preserve);
      }
    }
  }

  /** A textblock of `type` from inline children, then any images that sat inside it. */
  private textblock(children: readonly HtmlNode[], make: (content: Node[]) => Node): Node[] {
    const content: Node[] = [];
    const after: Node[] = [];
    this.inline(children, [], content, after, false);
    const trimmed = trimInline(content);
    if (trimmed.length === 1 && trimmed[0]!.isText && !trimmed[0]!.marks.some((mark) => mark.type !== marks.link)) {
      const url = videoAddress(trimmed[0]!.text ?? "");
      if (url) return [nodes.embed.create({ url }), ...after];
    }
    return [...(trimmed.length > 0 ? [make(trimmed)] : []), ...after];
  }

  private figure(element: HtmlElement): Node[] {
    const captionElement = element.children.find((child): child is HtmlElement => typeof child !== "string" && child.tag === "figcaption");
    const caption = captionElement ? htmlText(captionElement).replace(/\s+/g, " ") : "";
    const image = findFirst(element, "img");
    if (image) {
      const made = this.image(image, caption);
      return made ? [made] : [];
    }
    const frame = findFirst(element, "iframe");
    const url = frame ? videoAddress(frame.attributes.src ?? "") : null;
    if (url) return [nodes.embed.create({ url })];
    return this.blocks(element.children.filter((child) => child !== captionElement));
  }

  private list(element: HtmlElement): Node[] {
    const items = element.children.flatMap((child) => {
      if (typeof child === "string" || child.tag !== "li") return [];
      const blocks = this.blocks(child.children);
      const content = blocks[0]?.type === nodes.paragraph ? blocks : [nodes.paragraph.create(), ...blocks];
      return [nodes.list_item.create(null, content)];
    });
    if (items.length === 0) return [];
    return [element.tag === "ol" ? nodes.ordered_list.create({ order: Number(element.attributes.start) || 1 }, items) : nodes.bullet_list.create(null, items)];
  }

  private table(element: HtmlElement): Node[] {
    const rows = findAll(element, "tr").flatMap((row) => {
      const cells = row.children.flatMap((cell) => {
        if (typeof cell === "string" || (cell.tag !== "td" && cell.tag !== "th")) return [];
        const paragraphs = this.blocks(cell.children).filter((block) => block.type === nodes.paragraph);
        return [(cell.tag === "th" ? nodes.table_header : nodes.table_cell).create(null, paragraphs.length > 0 ? paragraphs : [nodes.paragraph.create()])];
      });
      return cells.length > 0 ? [nodes.table_row.create(null, cells)] : [];
    });
    return rows.length > 0 ? [nodes.table.create(null, rows)] : [];
  }

  /** Block content: loose text and inline elements between blocks become paragraphs. */
  blocks(children: readonly HtmlNode[]): Node[] {
    const out: Node[] = [];
    let loose: HtmlNode[] = [];
    const flushLoose = () => {
      if (loose.length === 0) return;
      for (const run of this.splitParagraphs(loose)) out.push(...this.textblock(run, (content) => nodes.paragraph.create(null, content)));
      loose = [];
    };
    for (const child of children) {
      if (typeof child === "string" || !isBlock(child)) {
        loose.push(child);
        continue;
      }
      flushLoose();
      out.push(...this.block(child));
    }
    flushLoose();
    return out;
  }

  /** In WordPress bodies a blank line between loose text ends a paragraph. */
  private splitParagraphs(run: HtmlNode[]): HtmlNode[][] {
    if (this.options.newlines !== "wordpress") return [run];
    const runs: HtmlNode[][] = [[]];
    for (const node of run) {
      if (typeof node !== "string") {
        runs[runs.length - 1]!.push(node);
        continue;
      }
      node.split(/\n[^\S\n]*\n\s*/).forEach((piece, index) => {
        if (index > 0) runs.push([]);
        if (piece) runs[runs.length - 1]!.push(piece.replace(/^\n+|\n+$/g, ""));
      });
    }
    return runs.filter((nodesInRun) => nodesInRun.length > 0);
  }

  private block(element: HtmlElement): Node[] {
    const tag = element.tag;
    if (tag === "p") return this.textblock(element.children, (content) => nodes.paragraph.create(null, content));
    const level = ownValue(HEADINGS, tag);
    if (level) return this.textblock(element.children, (content) => nodes.heading.create({ level }, content));
    if (tag === "blockquote") {
      const inner = this.blocks(element.children);
      return inner.length > 0 ? [nodes.blockquote.create(null, inner)] : [];
    }
    if (tag === "pre") {
      const text = htmlText(element).replace(/^\n/, "").replace(/\s+$/, "");
      // The language comes from a class on the pre or on its code element, as the editor's paste reads it.
      const code = element.children.find((child): child is HtmlElement => typeof child !== "string" && child.tag === "code");
      const language = languageFromClasses(ownValue(element.attributes, "class") ?? "") || (code ? languageFromClasses(ownValue(code.attributes, "class") ?? "") : "");
      return text ? [nodes.code_block.create({ language }, bodySchema.text(text))] : [];
    }
    if (tag === "ul" || tag === "ol") return this.list(element);
    if (tag === "hr") return [nodes.horizontal_rule.create()];
    if (tag === "table") return this.table(element);
    if (tag === "figure") return this.figure(element);
    return this.blocks(element.children);
  }
}

const BLOCK_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "hr", "table", "figure", "li"]);

/**
 * Images and frames are read inline and lifted out after their paragraph. A container counts as a
 * block, and a <span> or other inline element only when it holds a block.
 */
function isBlock(element: HtmlElement): boolean {
  if (BLOCK_TAGS.has(element.tag)) return true;
  if (CONTAINERS.has(element.tag) && element.tag !== "span" && element.tag !== "font") return true;
  return element.tag !== "img" && element.tag !== "iframe" && element.children.some((child) => typeof child !== "string" && isBlock(child));
}

function findAll(element: HtmlElement, tag: string, found: HtmlElement[] = []): HtmlElement[] {
  for (const child of element.children) {
    if (typeof child === "string") continue;
    if (child.tag === tag) found.push(child);
    else if (child.tag !== "table") findAll(child, tag, found);
  }
  return found;
}

function findFirst(element: HtmlElement, tag: string): HtmlElement | null {
  for (const child of element.children) {
    if (typeof child === "string") continue;
    if (child.tag === tag) return child;
    const found = findFirst(child, tag);
    if (found) return found;
  }
  return null;
}

/** Inline content without spaces or line breaks at either end. */
function trimInline(content: Node[]): Node[] {
  const out = [...content];
  while (out[0] && (out[0].type === nodes.hard_break || (out[0].isText && !out[0].text?.trim()))) out.shift();
  while (out.at(-1) && (out.at(-1)!.type === nodes.hard_break || (out.at(-1)!.isText && !out.at(-1)!.text?.trim()))) out.pop();
  const first = out[0];
  if (first?.isText) out[0] = bodySchema.text(first.text!.replace(/^\s+/, ""), first.marks);
  const last = out.at(-1);
  if (last?.isText) out[out.length - 1] = bodySchema.text(last.text!.replace(/\s+$/, ""), last.marks);
  return out;
}

/** The document for an item's HTML, through the same check as a save. Empty HTML gives an empty body. */
export function htmlToBody(source: string, options: ConvertOptions): ConvertedBody {
  const converter = new Converter(options);
  const blocks = converter.blocks(parseHtml(source));
  if (blocks.length === 0) return { body: "", images: [] };
  return { body: checkedBody(storedBody(nodes.doc.create(null, blocks))), images: converter.images };
}

/** A comment's or excerpt's text from its HTML: tags dropped, spaces collapsed, paragraphs kept apart. */
export function htmlToText(source: string): string {
  return parseHtml(source.replace(/<\/p>/gi, "\n\n").replace(/<br\s*\/?>/gi, "\n"))
    .map(htmlText)
    .join("")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}
