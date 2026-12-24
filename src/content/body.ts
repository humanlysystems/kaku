// The body of an entry (docs/design.md, "Editor and content format"): a ProseMirror document, stored
// as JSON in entries.body_json. The editor, the server's checks and the site's renderer share this one
// schema, so what can be written, what is accepted and what is drawn are always the same set.
// It runs in the Worker and in the admin, so nothing here touches the DOM.

import { type DOMOutputSpec, Fragment, Node, Schema } from "prosemirror-model";
import { GALLERY_LIMITS } from "../config";
import { CODE_LANGUAGES, languageFromClasses } from "./code-languages";
import { videoLink } from "../lib/video-links";

/** Lists, quotes and tables nest; a document deeper than this was not written in the editor. */
const MAX_DEPTH = 40;

/** What the paste rules read from an element. The Worker's types have no HTMLElement. */
interface PastedElement {
  getAttribute(name: string): string | null;
  querySelector(selector: string): PastedElement | null;
  querySelectorAll(selector: string): ArrayLike<PastedElement>;
  readonly textContent: string | null;
}

/** Reads attributes in a paste rule; false means the rule does not apply to this element. */
const reads = (read: (element: PastedElement) => Record<string, unknown> | false) => (element: unknown) => read(element as PastedElement);

/**
 * The admin's content security policy blocks style attributes, on pasted HTML too, so the editor moves
 * them to this attribute before reading the HTML (editor-prosemirror.ts) and the rules below read it.
 */
export const PASTED_STYLE = "data-pasted-style";
const styled = (pattern: RegExp) => reads((element) => (pattern.test(element.getAttribute(PASTED_STYLE) ?? "") ? {} : false));
/** Above the rules for elements, and passed on to them, since one element can be bold, italic and a heading. */
const styleRule = (pattern: RegExp) => ({ tag: `[${PASTED_STYLE}]`, priority: 60, consuming: false, getAttrs: styled(pattern) });

/** The language a pasted pre names, on itself or on its code element. */
const pastedLanguage = (pre: PastedElement): string => languageFromClasses(pre.getAttribute("class") ?? "") || languageFromClasses(pre.querySelector("code")?.getAttribute("class") ?? "");

const oneOf = (allowed: readonly unknown[]) => (value: unknown) => {
  if (!allowed.includes(value)) throw new RangeError(`Expected one of ${allowed.join(", ")}.`);
};

function isVideoAddress(value: unknown): void {
  if (typeof value !== "string" || !videoLink(value)) throw new RangeError("Expected a YouTube or Vimeo video address.");
}

/** How a gallery sets out its photos (EditorGallery mockup): a grid, two columns, or one tall photo beside two small ones. */
export const GALLERY_LAYOUTS = ["grid", "columns", "feature"] as const;
export type GalleryLayout = (typeof GALLERY_LAYOUTS)[number];

/** One photo of a gallery. `src` is its /media/ address, so it counts as a use of that file as an image block does. */
export interface GalleryImage {
  src: string;
  alt: string;
  caption: string;
}

/** The longest key a library address may carry after /media/. */
const MEDIA_KEY_MAX_CHARS = 300;
/** The longest a gallery photo's src can be: /media/ and the longest key. */
export const MEDIA_ADDRESS_MAX_CHARS = "/media/".length + MEDIA_KEY_MAX_CHARS;
/** A library address: /media/ and a key of the characters the server's own keys use. */
const MEDIA_ADDRESS = new RegExp(`^/media/[A-Za-z0-9._\\-/]{1,${MEDIA_KEY_MAX_CHARS}}$`);

const isShortText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

function isGalleryImage(value: unknown): value is GalleryImage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const image = value as Record<string, unknown>;
  const keys = Object.keys(image);
  return keys.length === 3 && typeof image.src === "string" && MEDIA_ADDRESS.test(image.src) && !image.src.includes("..") && isShortText(image.alt, GALLERY_LIMITS.altChars) && isShortText(image.caption, GALLERY_LIMITS.captionChars);
}

/** A gallery holds 1 to GALLERY_LIMITS.images photos from the library, each with exactly src, alt and caption. A project's photos follow the same rule. */
export function isGalleryImages(value: unknown): void {
  if (!Array.isArray(value) || value.length === 0 || value.length > GALLERY_LIMITS.images || !value.every(isGalleryImage)) {
    throw new RangeError(`A gallery holds 1 to ${GALLERY_LIMITS.images} photos from Media, each with a description and a caption.`);
  }
}

function galleryAttributes(gallery: PastedElement): Record<string, unknown> | false {
  const layout = gallery.getAttribute("data-gallery");
  const images = Array.from(gallery.querySelectorAll("figure")).flatMap((figure) => {
    const image = figure.querySelector("img[src]");
    const src = image?.getAttribute("src") ?? "";
    return MEDIA_ADDRESS.test(src) ? [{ src, alt: image?.getAttribute("alt") ?? "", caption: figure.querySelector("figcaption")?.textContent?.trim() ?? "" }] : [];
  });
  return images.length > 0 && (GALLERY_LAYOUTS as readonly (string | null)[]).includes(layout) ? { layout, images: images.slice(0, GALLERY_LIMITS.images) } : false;
}

function photoAttributes(figure: PastedElement): Record<string, unknown> | false {
  const image = figure.querySelector("img[src]");
  return image ? { src: image.getAttribute("src"), alt: image.getAttribute("alt") ?? "", caption: figure.querySelector("figcaption")?.textContent?.trim() ?? "" } : false;
}

/** The attributes an image block has, and so the ones a stand-in keeps for it. */
export interface StandInImage {
  src: string;
  alt: string;
  caption: string;
}

/**
 * The mark an import puts on the paragraph that stands in for an image it could not copy (src/import/images.ts).
 * It holds the image's own attributes, so Try again can put the image back as it was, caption included,
 * and only paragraphs the import wrote carry it: it has no paste rule, so nothing an author types or
 * pastes ever has it.
 */
export const STAND_IN_MARK = "image_stand_in";

function isStandInImage(value: unknown): void {
  const image = value as Record<string, unknown> | null;
  const valid = typeof image === "object" && image !== null && !Array.isArray(image) && Object.keys(image).length === 3 && typeof image.src === "string" && image.src !== "" && typeof image.alt === "string" && typeof image.caption === "string";
  if (!valid) throw new RangeError("A stand-in keeps an image's src, alt and caption.");
}

export const bodySchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block", parseDOM: [{ tag: "p" }], toDOM: (): DOMOutputSpec => ["p", 0] },
    // A note's quote can name who said it (docs/design.md, "Notes"); a post's quotes leave it empty.
    blockquote: { attrs: { source: { default: "", validate: "string" } }, content: "block+", group: "block", parseDOM: [{ tag: "blockquote" }], toDOM: (): DOMOutputSpec => ["blockquote", 0] },
    horizontal_rule: { group: "block", parseDOM: [{ tag: "hr" }], toDOM: (): DOMOutputSpec => ["div", ["hr"]] },
    // The title is the page's only first-level heading, so text has two sizes, as the editor offers.
    heading: {
      attrs: { level: { default: 2, validate: oneOf([2, 3]) } },
      content: "inline*",
      group: "block",
      defining: true,
      parseDOM: [...["h1", "h2"].map((tag) => ({ tag, attrs: { level: 2 } })), ...["h3", "h4", "h5", "h6"].map((tag) => ({ tag, attrs: { level: 3 } }))],
      toDOM: (node): DOMOutputSpec => [`h${String(node.attrs.level)}`, 0],
    },
    code_block: {
      // The language colours the code on the site (src/render/code.ts). Pasted code keeps the one its
      // classes name (`language-rust` on the pre or its code element), so a post copied from another
      // site is coloured the same way.
      attrs: { language: { default: "", validate: oneOf(["", ...CODE_LANGUAGES.map((language) => language.id)]) } },
      content: "text*",
      group: "block",
      code: true,
      defining: true,
      marks: "",
      parseDOM: [{ tag: "pre", preserveWhitespace: "full", getAttrs: (dom) => ({ language: pastedLanguage(dom as unknown as PastedElement) }) }],
      toDOM: (node): DOMOutputSpec => (node.attrs.language ? ["pre", ["code", { class: `language-${String(node.attrs.language)}` }, 0]] : ["pre", ["code", 0]]),
    },
    ordered_list: {
      attrs: { order: { default: 1, validate: "number" } },
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ol", getAttrs: reads((list) => ({ order: Number(list.getAttribute("start")) || 1 })) }],
      toDOM: (node): DOMOutputSpec => ["ol", { start: node.attrs.order === 1 ? null : (node.attrs.order as number) }, 0],
    },
    bullet_list: { content: "list_item+", group: "block", parseDOM: [{ tag: "ul" }], toDOM: (): DOMOutputSpec => ["ul", 0] },
    list_item: { content: "paragraph block*", defining: true, parseDOM: [{ tag: "li" }], toDOM: (): DOMOutputSpec => ["li", 0] },
    image: {
      attrs: { src: { validate: "string" }, alt: { default: "", validate: "string" }, caption: { default: "", validate: "string" } },
      group: "block",
      draggable: true,
      parseDOM: [
        // Below the embed and support rules, which are figures too.
        { tag: "figure", priority: 40, getAttrs: reads(photoAttributes) },
        { tag: "img[src]", getAttrs: reads((image) => ({ src: image.getAttribute("src"), alt: image.getAttribute("alt") ?? "" })) },
      ],
      toDOM: (node): DOMOutputSpec => ["figure", ["img", { src: node.attrs.src as string, alt: node.attrs.alt as string }], ["figcaption", node.attrs.caption as string]],
    },
    gallery: {
      attrs: { layout: { default: "grid", validate: oneOf(GALLERY_LAYOUTS) }, images: { validate: isGalleryImages } },
      group: "block",
      draggable: true,
      // Above the image rule, which would read the gallery's first figure as one photo.
      parseDOM: [{ tag: "div[data-gallery]", priority: 60, getAttrs: reads(galleryAttributes) }],
      toDOM: (node): DOMOutputSpec => [
        "div",
        { "data-gallery": node.attrs.layout as string, class: "ed-gallery-copy" },
        ...(node.attrs.images as GalleryImage[]).map((image): DOMOutputSpec => ["figure", ["img", { src: image.src, alt: image.alt }], ["figcaption", image.caption]]),
      ],
    },
    embed: {
      attrs: { url: { validate: isVideoAddress } },
      group: "block",
      draggable: true,
      parseDOM: [{ tag: "figure[data-embed]", getAttrs: reads((figure) => (videoLink(figure.getAttribute("data-embed") ?? "") ? { url: figure.getAttribute("data-embed") } : false)) }],
      toDOM: (node): DOMOutputSpec => {
        const url = node.attrs.url as string;
        return ["figure", { "data-embed": url, class: "ed-embed" }, ["span", { class: "ed-embed-kind" }, videoLink(url)?.provider === "vimeo" ? "Vimeo video" : "YouTube video"], ["span", { class: "ed-embed-url" }, url]];
      },
    },
    // Where the owner's support button goes. It holds no address, so the button always follows the
    // current support link, and turning the link off takes every block off the site.
    support: {
      group: "block",
      draggable: true,
      parseDOM: [{ tag: "figure[data-support]" }],
      toDOM: (): DOMOutputSpec => ["figure", { "data-support": "", class: "ed-support" }, ["span", { class: "ed-support-kind" }, "Support button"], ["span", { class: "ed-support-note" }, "Shows your support link from Integrations"]],
    },
    table: { content: "table_row+", group: "block", isolating: true, parseDOM: [{ tag: "table" }], toDOM: (): DOMOutputSpec => ["div", { class: "ed-table" }, ["table", ["tbody", 0]]] },
    table_row: { content: "(table_header | table_cell)+", parseDOM: [{ tag: "tr" }], toDOM: (): DOMOutputSpec => ["tr", 0] },
    table_header: { content: "paragraph+", isolating: true, parseDOM: [{ tag: "th" }], toDOM: (): DOMOutputSpec => ["th", 0] },
    table_cell: { content: "paragraph+", isolating: true, parseDOM: [{ tag: "td" }], toDOM: (): DOMOutputSpec => ["td", 0] },
    text: { group: "inline" },
    hard_break: { inline: true, group: "inline", selectable: false, parseDOM: [{ tag: "br" }], toDOM: (): DOMOutputSpec => ["br"] },
  },
  // Marks nest in this order, so a link stays one link around text that is partly bold.
  marks: {
    link: { attrs: { href: { validate: "string" } }, inclusive: false, parseDOM: [{ tag: "a[href]", getAttrs: reads((link) => ({ href: link.getAttribute("href") })) }], toDOM: (mark): DOMOutputSpec => ["a", { href: mark.attrs.href as string }] },
    em: { parseDOM: [{ tag: "i" }, { tag: "em" }, styleRule(/font-style:\s*italic/i)], toDOM: (): DOMOutputSpec => ["em"] },
    strong: {
      parseDOM: [
        { tag: "strong" },
        // Google Docs wraps everything it copies in <b style="font-weight: normal">.
        { tag: "b", getAttrs: reads((bold) => (/font-weight:\s*(?:normal|400)/i.test(bold.getAttribute(PASTED_STYLE) ?? "") ? false : {})) },
        styleRule(/font-weight:\s*(?:bold|[6-9]00)/i),
      ],
      toDOM: (): DOMOutputSpec => ["strong"],
    },
    code: { code: true, parseDOM: [{ tag: "code" }], toDOM: (): DOMOutputSpec => ["code"] },
    // Not inclusive, so text typed next to a stand-in is the author's own and never part of it.
    [STAND_IN_MARK]: { attrs: { image: { validate: isStandInImage } }, inclusive: false, toDOM: (): DOMOutputSpec => ["span", 0] },
  },
});

const { nodes, marks } = bodySchema;

const documentOf = (blocks: readonly Node[]): Node => nodes.doc.create(null, blocks.length > 0 ? Fragment.from(blocks) : nodes.paragraph.create());

function depthOf(node: Node): number {
  let deepest = 0;
  node.forEach((child) => (deepest = Math.max(deepest, depthOf(child))));
  return deepest + 1;
}

/**
 * Checks a body sent by the editor and returns it as it is stored: attributes the schema does not know
 * are gone, and an empty body stays the empty string. Throws when it is not a valid document.
 */
export function checkedBody(sent: string): string {
  if (sent === "") return "";
  const body = Node.fromJSON(bodySchema, JSON.parse(sent));
  if (body.type !== nodes.doc) throw new RangeError("A body starts at its document node.");
  if (depthOf(body) > MAX_DEPTH) throw new RangeError("The body is nested too deeply.");
  body.check();
  return storedBody(body);
}

/** Reads a stored body. Text that is not a document is read as plain text, so it is never lost. */
export const readBody = (stored: string): Node => (stored.startsWith("{") ? Node.fromJSON(bodySchema, JSON.parse(stored)) : bodyFromText(stored));

export const storedBody = (body: Node): string => JSON.stringify(body.toJSON());

const WEB_ADDRESS = /https?:\/\/[^\s<>"]+/g;
/** Punctuation right after an address belongs to the sentence around it. */
const SENTENCE_END = /[.,;:!?'’”)\]]+$/;

/** A line of plain text with its web addresses as links. */
function linkedLine(line: string): Node[] {
  const pieces: Node[] = [];
  let from = 0;
  for (const match of line.matchAll(WEB_ADDRESS)) {
    const address = match[0].replace(SENTENCE_END, "");
    if (match.index > from) pieces.push(bodySchema.text(line.slice(from, match.index)));
    pieces.push(bodySchema.text(address, [marks.link.create({ href: address })]));
    from = match.index + address.length;
  }
  if (from < line.length) pieces.push(bodySchema.text(line.slice(from)));
  return pieces;
}

/**
 * Plain text as a body: a blank line starts a new paragraph, a single line break stays one, web
 * addresses become links, and a video address on its own becomes the video. No characters have a
 * formatting meaning.
 */
export function bodyFromText(text: string): Node {
  const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n[^\S\n]*\n\s*/).map((paragraph) => paragraph.trim()).filter(Boolean);
  return documentOf(
    paragraphs.map((paragraph) =>
      videoLink(paragraph) ? nodes.embed.create({ url: paragraph }) : nodes.paragraph.create(null, paragraph.split("\n").flatMap((line, index) => [...(index > 0 ? [nodes.hard_break.create()] : []), ...linkedLine(line)])),
    ),
  );
}

/** The text of one block of text, with line breaks kept. */
// By name, so a note box document (src/content/note.ts, its own schema with the same nodes) reads the same.
export const lineText = (block: Node): string => block.textBetween(0, block.content.size, "\n", (leaf) => (leaf.type.name === "hard_break" ? "\n" : ""));

/** A table as text: a line for each row, with a tab between cells. */
export function tableText(table: Node): string {
  const rows: string[] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => void cells.push(lineText(cell).replace(/\n/g, " ")));
    rows.push(cells.join("\t"));
  });
  return rows.join("\n");
}

/** The body as plain text with a blank line between blocks, for AI models, llms-full.txt and word counts. */
export function bodyText(body: Node): string {
  const blocks: string[] = [];
  const visit = (node: Node): boolean => {
    if (node.type === nodes.image) blocks.push([node.attrs.alt, node.attrs.caption].filter(Boolean).join("\n"));
    else if (node.type === nodes.gallery) blocks.push((node.attrs.images as GalleryImage[]).flatMap((image) => [image.alt, image.caption]).filter(Boolean).join("\n"));
    else if (node.type === nodes.table) blocks.push(tableText(node));
    else if (node.isTextblock) blocks.push(lineText(node));
    else if (node.type === nodes.blockquote) {
      // A note's quote names its source under it; the source is text the reader sees, so search finds it.
      node.descendants(visit);
      blocks.push(String(node.attrs.source ?? ""));
      return false;
    }
    return !node.isTextblock && node.type !== nodes.table;
  };
  body.descendants(visit);
  return blocks.filter((block) => block.trim()).join("\n\n");
}

/**
 * True when the body holds at least one photo and nothing else but empty lines: the publish step then
 * picks the Photo format for the post (PublishFormatPhoto mockup). Captions and descriptions belong to
 * the photos, so they do not count as text.
 */
export function onlyPhotos(body: Node): boolean {
  let photos = 0;
  let other = false;
  body.forEach((block) => {
    if (block.type === nodes.image || block.type === nodes.gallery) photos++;
    else if (!(block.type === nodes.paragraph && block.content.size === 0)) other = true;
  });
  return photos > 0 && !other;
}

/**
 * The body's photo addresses in reading order: each image, and each photo of each gallery. The site
 * shows the first as a photo post's picture in lists, and the publish step shows it as the cover.
 */
export function photoSources(body: Node): string[] {
  const sources: string[] = [];
  body.descendants((node) => {
    if (node.type.name === "image") sources.push(node.attrs.src as string);
    if (node.type.name === "gallery") for (const image of node.attrs.images as GalleryImage[]) sources.push(image.src);
    return true;
  });
  return sources;
}
