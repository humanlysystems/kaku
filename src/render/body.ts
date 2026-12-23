// Turns an entry's stored body into HTML for the public site. Only the nodes and marks of the body
// schema (src/content/body.ts) are written, every text and attribute is escaped, and every link and
// image address goes through safeUrl. That is the whole allowlist: no other markup can reach a page.
// Images from the media library get their size and WebP copies.

import type { Node } from "prosemirror-model";
import { bodyText, readBody } from "../content/body";
import { escapeHtml, raw, safeUrl, type SafeHtml } from "../lib/html";
import { slugify } from "../lib/paths";
import { videoLink } from "../lib/video-links";
import type { PublicSupportLink } from "./input";
import type { MediaRef } from "./types";

/** Looks up a /media/ address in the build input; null for anything that is not a known file. */
export type MediaLookup = (url: string) => MediaRef | null;

const HEADING_ID_CHARS = 80;
const WORDS_PER_MINUTE = 230;

interface RenderContext {
  lookup: MediaLookup;
  support: PublicSupportLink | null;
  headingIds: Set<string>;
}

const children = (node: Node): Node[] => Array.from({ length: node.childCount }, (_, index) => node.child(index));

interface Tag {
  open: string;
  close: string;
}

/** The tag of each mark on a piece of text, outermost first. A link that is not safe is left out. */
function markTags(node: Node): Tag[] {
  return node.marks.flatMap((mark): Tag[] => {
    if (mark.type.name !== "link") return [{ open: `<${mark.type.name}>`, close: `</${mark.type.name}>` }];
    const href = safeUrl(mark.attrs.href as string);
    // Links to other sites get noopener so the target page cannot reach back into this one.
    return href ? [{ open: `<a href="${escapeHtml(href)}"${/^https?:/i.test(href) ? ' rel="noopener"' : ""}>`, close: "</a>" }] : [];
  });
}

/** The text of a block, keeping one tag open across neighbouring pieces that share it. */
function inlineHtml(block: Node): string {
  let out = "";
  let open: Tag[] = [];
  const closeDownTo = (depth: number) => {
    out += open.slice(depth).reverse().map((tag) => tag.close).join("");
    open = open.slice(0, depth);
  };
  for (const piece of children(block)) {
    const tags = markTags(piece);
    const shared = tags.findIndex((tag, index) => tag.open !== open[index]?.open);
    closeDownTo(shared === -1 ? tags.length : shared);
    for (const tag of tags.slice(open.length)) {
      out += tag.open;
      open.push(tag);
    }
    out += piece.isText ? escapeHtml(piece.text ?? "") : "<br>\n";
  }
  closeDownTo(0);
  return out;
}

/** A paragraph that is only a link ending in an arrow is a way onward, so themes set it as a small link of its own. */
function isStandaloneLink(paragraph: Node): boolean {
  const links = children(paragraph).map((piece) => piece.marks.find((mark) => mark.type.name === "link"));
  return Boolean(links[0]) && links.every((link) => link?.eq(links[0]!)) && /(?:→|->)\s*$/.test(paragraph.textContent);
}

function photo(node: Node, { lookup }: RenderContext): string {
  const { src, alt, caption } = node.attrs as { src: string; alt: string; caption: string };
  if (!safeUrl(src)) return "";
  const media = lookup(src);
  const size = media?.width && media.height ? ` width="${media.width}" height="${media.height}"` : "";
  const srcset = media?.srcset ? ` srcset="${escapeHtml(media.srcset)}" sizes="(min-width: 760px) 720px, 100vw"` : "";
  const image = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt || media?.alt || "")}"${size}${srcset} loading="lazy" decoding="async">`;
  // The classes let a theme place a photo by its shape.
  const classes = media?.width && media.height && media.height > media.width ? "photo-block photo-tall" : "photo-block";
  return caption.trim() ? `<figure class="${classes}">${image}<figcaption>${escapeHtml(caption.trim())}</figcaption></figure>\n` : `<p class="${classes}">${image}</p>\n`;
}

function heading(node: Node, { headingIds }: RenderContext): string {
  const base = slugify(node.textContent, HEADING_ID_CHARS);
  let id = base;
  for (let suffix = 2; headingIds.has(id); suffix++) id = `${base}-${suffix}`;
  headingIds.add(id);
  return `<h${node.attrs.level} id="${id}">${inlineHtml(node)}</h${node.attrs.level}>\n`;
}

/** List items. While every item is a single paragraph, with or without a list inside, the paragraphs need no tags. */
function listItems(list: Node, context: RenderContext): string {
  const items = children(list);
  const isTight = items.every((item) => children(item).filter((child) => child.type.name === "paragraph").length === 1);
  return items
    .map((item) => {
      const [first, ...rest] = children(item);
      const opening = !first ? "" : isTight ? inlineHtml(first) : `\n${blockHtml(first, context)}`;
      return `<li>${opening}${rest.length > 0 && isTight ? "\n" : ""}${rest.map((child) => blockHtml(child, context)).join("")}</li>\n`;
    })
    .join("");
}

function tableHtml(table: Node): string {
  const row = (node: Node) =>
    `<tr>${children(node)
      .map((cell) => {
        const tag = cell.type.name === "table_header" ? "th" : "td";
        return `<${tag}>${children(cell).map(inlineHtml).join("<br>")}</${tag}>`;
      })
      .join("")}</tr>\n`;
  const rows = children(table);
  const hasHead = children(rows[0]!).every((cell) => cell.type.name === "table_header");
  const bodyRows = hasHead ? rows.slice(1) : rows;
  return `<table>\n${hasHead ? `<thead>\n${row(rows[0]!)}</thead>\n` : ""}${bodyRows.length > 0 ? `<tbody>\n${bodyRows.map(row).join("")}</tbody>\n` : ""}</table>\n`;
}

function embed(node: Node): string {
  const player = videoLink(node.attrs.url as string)?.player;
  return player ? `<figure class="embed"><iframe src="${escapeHtml(player)}" title="Video" loading="lazy" allow="fullscreen; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin"></iframe></figure>\n` : "";
}

const supportBlock = ({ support }: RenderContext): string =>
  support && safeUrl(support.url) ? `<p class="support-block"><a class="support-button" href="${escapeHtml(support.url)}" rel="noopener">${escapeHtml(support.buttonText)}</a></p>\n` : "";

function blockHtml(node: Node, context: RenderContext): string {
  const inside = () => children(node).map((child) => blockHtml(child, context)).join("");
  switch (node.type.name) {
    case "paragraph":
      // An empty line in the editor is where the next thing goes, not a gap on the page.
      return node.content.size > 0 ? `<p${isStandaloneLink(node) ? ' class="standalone-link"' : ""}>${inlineHtml(node)}</p>\n` : "";
    case "heading":
      return node.content.size > 0 ? heading(node, context) : "";
    case "blockquote":
      return `<blockquote>\n${inside()}</blockquote>\n`;
    case "code_block":
      return `<pre><code>${escapeHtml(node.textContent)}\n</code></pre>\n`;
    case "bullet_list":
      return `<ul>\n${listItems(node, context)}</ul>\n`;
    case "ordered_list":
      return `<ol${node.attrs.order === 1 ? "" : ` start="${Number(node.attrs.order)}"`}>\n${listItems(node, context)}</ol>\n`;
    case "horizontal_rule":
      return "<hr>\n";
    case "image":
      return photo(node, context);
    case "embed":
      return embed(node);
    case "support":
      return supportBlock(context);
    case "table":
      return tableHtml(node);
    default:
      throw new Error(`The renderer has no rule for a ${node.type.name}.`);
  }
}

export interface RenderedBody {
  html: SafeHtml;
  /** The same body as plain text. */
  text: string;
  /** True when the body holds photos and nothing else. */
  onlyPhotos: boolean;
  readingMinutes: number;
}

export function renderBody(body: Node, lookup: MediaLookup, support: PublicSupportLink | null = null): RenderedBody {
  const context: RenderContext = { lookup, support, headingIds: new Set() };
  const text = bodyText(body);
  const words = text.split(/\s+/).filter(Boolean).length;
  const shown = children(body).filter((block) => block.type.name !== "paragraph" || block.content.size > 0);
  return {
    html: raw(children(body).map((block) => blockHtml(block, context)).join("")),
    text,
    onlyPhotos: shown.length > 0 && shown.every((block) => block.type.name === "image"),
    readingMinutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)),
  };
}

export const renderStoredBody = (stored: string, lookup: MediaLookup, support: PublicSupportLink | null = null): RenderedBody => renderBody(readBody(stored), lookup, support);
