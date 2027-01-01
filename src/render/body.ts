// Turns an entry's stored body into HTML for the public site. Only the nodes and marks of the body
// schema (src/content/body.ts) are written, every text and attribute is escaped, and every link and
// image address goes through safeUrl. That is the whole allowlist: no other markup can reach a page.
// Images from the media library get their size and WebP copies.

import { codeHtml } from "./code";
import { colourAllowance } from "../content/code-languages";
import type { Node } from "prosemirror-model";
import { bodyText, type GalleryImage, type GalleryLayout, photoSources, readBody, STAND_IN_MARK } from "../content/body";
import { escapeHtml, escapeText, raw, safeUrl, type SafeHtml } from "../lib/html";
import { slugify } from "../lib/paths";
import { videoLink } from "../lib/video-links";
import type { PublicSupportLink } from "./input";
import type { ContentsItem, MediaRef } from "./types";

/** Looks up a /media/ address in the build input; null for anything that is not a known file. */
export type MediaLookup = (url: string) => MediaRef | null;

const HEADING_ID_CHARS = 80;
const WORDS_PER_MINUTE = 230;

interface RenderContext {
  lookup: MediaLookup;
  support: PublicSupportLink | null;
  /** A note's code snippet carries a Copy button, which the page's script shows (docs/design.md, "Notes"). */
  copyButtons: boolean;
  headingIds: Set<string>;
  /** The body's code colouring allowance, used up in document order (src/content/code-languages.ts). */
  mayColour: (length: number) => boolean;
  /** Top-level headings in the order they are written, for the contents list. */
  contents: ContentsItem[];
}

const children = (node: Node): Node[] => Array.from({ length: node.childCount }, (_, index) => node.child(index));

interface Tag {
  open: string;
  close: string;
}

/** The tag of each mark on a piece of text, outermost first. A link that is not safe is left out. */
function markTags(node: Node): Tag[] {
  return node.marks.flatMap((mark): Tag[] => {
    // A stand-in mark only records where an imported image was; readers see its text and link.
    if (mark.type.name === STAND_IN_MARK) return [];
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
    out += piece.isText ? escapeText(piece.text ?? "") : "<br>\n";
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
  // The loading frame (`shot`) keeps the photo's place with a sheen and a spinner until the file arrives, as a gallery's photos do.
  const image = `<span class="shot"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt || media?.alt || "")}"${size}${srcset} loading="lazy" decoding="async"></span>`;
  // The classes let a theme place a photo by its shape.
  const classes = media?.width && media.height && media.height > media.width ? "photo-block photo-tall" : "photo-block";
  return caption.trim() ? `<figure class="${classes}">${image}<figcaption>${escapeHtml(caption.trim())}</figcaption></figure>\n` : `<p class="${classes}">${image}</p>\n`;
}

/**
 * A heading's id: its text as a slug, so a link to it stays the same while the heading does, with -2,
 * -3 and so on after a heading whose text an earlier one already used. A slug is lowercase letters,
 * digits and hyphens only, so it is safe in an attribute and in an address.
 */
export function headingId(text: string, taken: Set<string>): string {
  const base = slugify(text, HEADING_ID_CHARS);
  let id = base;
  for (let suffix = 2; taken.has(id); suffix++) id = `${base}-${suffix}`;
  taken.add(id);
  return id;
}

function heading(node: Node, { headingIds, contents }: RenderContext): string {
  const id = headingId(node.textContent, headingIds);
  // Only top-level (h2) headings make the contents list (MinimalPostContents mockup).
  if (node.attrs.level === 2) contents.push({ id, text: node.textContent.trim() });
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
  // A table wider than the screen scrolls inside its own box. The page keeps its width.
  return `<div class="table-scroll"><table>\n${hasHead ? `<thead>\n${row(rows[0]!)}</thead>\n` : ""}${bodyRows.length > 0 ? `<tbody>\n${bodyRows.map(row).join("")}</tbody>\n` : ""}</table></div>\n`;
}

/** How wide each layout draws a photo, so the browser picks the smallest copy that is sharp enough. */
const GALLERY_SIZES: Record<GalleryLayout, { first: string; rest: string }> = {
  grid: { first: "(min-width: 760px) 240px, 33vw", rest: "(min-width: 760px) 240px, 33vw" },
  columns: { first: "(min-width: 760px) 360px, 50vw", rest: "(min-width: 760px) 360px, 50vw" },
  feature: { first: "(min-width: 760px) 480px, 66vw", rest: "(min-width: 760px) 240px, 33vw" },
};

/**
 * A gallery: each photo in a loading frame (`shot`), which a theme's stylesheet fills with a sheen
 * and a spinner until the file arrives, so no broken-image icon or alt text ever shows. Every photo
 * after the first screen loads lazily, which a gallery never is at the very top of a post.
 * A photo whose address is not a known library file is left out.
 */
function gallery(node: Node, { lookup }: RenderContext): string {
  return galleryHtml(node.attrs.layout as GalleryLayout, node.attrs.images as GalleryImage[], lookup);
}

/** A gallery's HTML; a project's photos use it too, so they look and open like a gallery in a post. */
function galleryHtml(layout: GalleryLayout, images: readonly GalleryImage[], lookup: MediaLookup): string {
  const sizes = GALLERY_SIZES[layout];
  const items = images.flatMap((image, index) => {
    if (!safeUrl(image.src)) return [];
    const media = lookup(image.src);
    const size = media?.width && media.height ? ` width="${media.width}" height="${media.height}"` : "";
    const srcset = media?.srcset ? ` srcset="${escapeHtml(media.srcset)}" sizes="${index === 0 ? sizes.first : sizes.rest}"` : "";
    const picture = `<span class="shot"><img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt || media?.alt || "")}"${size}${srcset} loading="lazy" decoding="async"></span>`;
    const caption = image.caption.trim() ? `<figcaption>${escapeHtml(image.caption.trim())}</figcaption>` : "";
    // As with a photo in the text, the class lets a theme place a portrait photo by its shape.
    const tall = media?.width && media.height && media.height > media.width ? " photo-tall" : "";
    return [`<figure class="gallery-item${tall}">${picture}${caption}</figure>`];
  });
  return items.length > 0 ? `<div class="gallery gallery-${layout}" data-count="${items.length}">\n${items.join("\n")}\n</div>\n` : "";
}

/** A project's photos (ProjectEditorPortfolio mockup), drawn as a gallery block is. */
export const renderGallery = (layout: GalleryLayout, images: readonly GalleryImage[], lookup: MediaLookup): SafeHtml => raw(galleryHtml(layout, images, lookup));

/** A quote whose source line is filled in is a figure, with the source as its caption. */
function quote(node: Node, inside: string): string {
  const source = String(node.attrs.source ?? "").trim();
  const block = `<blockquote>\n${inside}</blockquote>\n`;
  return source ? `<figure class="quote">${block}<figcaption>${escapeHtml(source)}</figcaption></figure>\n` : block;
}

/**
 * A code block. In a note it sits in a snippet box with a Copy button sent hidden: the page's copy
 * script shows the button, so without scripts there is none and the code stays selectable.
 */
function codeBlock(node: Node, { copyButtons, mayColour }: RenderContext): string {
  const language = node.attrs.language as string;
  const text = node.textContent;
  const coloured = language !== "" && mayColour(text.length);
  const classes = language ? ` class="language-${language}${coloured ? " hljs" : ""}"` : "";
  const code = `<pre><code${classes}>${codeHtml(text, coloured ? language : "")}\n</code></pre>`;
  return copyButtons ? `<div class="snip">${code}<button type="button" class="copy" data-copy aria-label="Copy code" hidden>Copy</button></div>\n` : `${code}\n`;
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
      return quote(node, inside());
    case "code_block":
      return codeBlock(node, context);
    case "bullet_list":
      return `<ul>\n${listItems(node, context)}</ul>\n`;
    case "ordered_list":
      return `<ol${node.attrs.order === 1 ? "" : ` start="${Number(node.attrs.order)}"`}>\n${listItems(node, context)}</ol>\n`;
    case "horizontal_rule":
      return "<hr>\n";
    case "image":
      return photo(node, context);
    case "gallery":
      return gallery(node, context);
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
  /** Every top-level heading, with the id its page anchor uses. */
  contents: ContentsItem[];
  /** The first photo of the body, from an image or a gallery; a photo post shows it in lists. */
  firstPhoto: MediaRef | null;
  /** Photos in the body, each image and each gallery photo, for a photo post's "6 photos". */
  photoCount: number;
}

function photoFacts(body: Node, lookup: MediaLookup): Pick<RenderedBody, "firstPhoto" | "photoCount"> {
  const sources = photoSources(body);
  return { firstPhoto: sources.reduce<MediaRef | null>((found, src) => found ?? lookup(src), null), photoCount: sources.length };
}

export interface BodyOptions {
  /** Draws code blocks as snippets with a Copy button, as notes show them. */
  copyButtons?: boolean;
}

export function renderBody(body: Node, lookup: MediaLookup, support: PublicSupportLink | null = null, options: BodyOptions = {}): RenderedBody {
  const context: RenderContext = { lookup, support, copyButtons: options.copyButtons ?? false, headingIds: new Set(), mayColour: colourAllowance(), contents: [] };
  const text = bodyText(body);
  const word = /\S+/g;
  let words = 0;
  while (word.test(text)) words++;
  const shown = children(body).filter((block) => block.type.name !== "paragraph" || block.content.size > 0);
  const blocks = children(body).map((block) => blockHtml(block, context)).join("");
  return {
    html: raw(blocks),
    text,
    onlyPhotos: shown.length > 0 && shown.every((block) => block.type.name === "image" || block.type.name === "gallery"),
    readingMinutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)),
    contents: context.contents,
    ...photoFacts(body, lookup),
  };
}

export const renderStoredBody = (stored: string, lookup: MediaLookup, support: PublicSupportLink | null = null, options: BodyOptions = {}): RenderedBody => renderBody(readBody(stored), lookup, support, options);
