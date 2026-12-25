// Some WordPress photography themes build a page in their own page builder and keep it outside the
// post content: the page's content:encoded is empty, and its sections sit in a post meta field as
// shortcodes. The Thena theme writes them to _thena_meta_post_page as a form-encoded string whose
// pt_sc_shortCodeText value holds shortcodes like
//   [section_title title="Wildlife" subtitle="…"][photo_wall][photo_wall_item image_1_1="2341" title_1_1="…"]…
// with photos named by their attachment id. This file turns those sections into ordinary HTML (a
// paragraph per text, a figure per photo), so the rest of the import reads them as it reads any page.

import { ENTRY_LIMITS } from "../../config";
import { escapeHtml } from "../../lib/html";
import { decodeHtml } from "../html";

/** The post meta keys that hold a page-builder page, by theme. */
export const PAGE_BUILDER_META_KEYS = ["_thena_meta_post_page"] as const;

/** A photo-wall item names up to three photos: two stacked in the first column, one in the second. */
const PHOTO_WALL_SLOTS = ["1_1", "1_2", "2"] as const;

/** The attachment ids of the photos a shortcode shows. */
const photoIds = (shortcode: Shortcode): (string | undefined)[] =>
  shortcode.name === "photo_wall_item" ? PHOTO_WALL_SLOTS.map((slot) => shortcode.attributes[`image_${slot}`]) : shortcode.name === "slider_item" ? [shortcode.attributes.item_img] : [];

interface Shortcode {
  name: string;
  attributes: Record<string, string>;
  /** The text between the opening tag and its closing tag, for the shortcodes that wrap text. */
  inner: string;
  /** Inside a section the builder hides, so not shown even when it is visible itself. */
  inHidden: boolean;
  /** Where its text starts on the page, which sets the order the page shows it in. */
  at: number;
}

export interface PageBuilderPage {
  html: string;
  /** The first section title's subtitle, the page's short description. */
  excerpt: string;
  /** True when the page holds photos from a photo wall or a slider, which the import gathers into galleries. */
  photoWall: boolean;
  /** True when the page holds more tags than any builder page does, so it was not read and is reported. */
  tooLarge?: true;
}

/**
 * The shortcode text inside the meta value. The builder writes each attribute quote as \&quot; and line
 * breaks as {{ptsc-eol}}; both are undone here so the attributes read normally. A bare &quot; is a quote
 * inside a value and stays an entity until the value is decoded, so it never ends the attribute.
 */
function shortcodeText(metaValue: string): string {
  const encoded = new URLSearchParams(metaValue).get("pt_sc_shortCodeText") ?? "";
  return encoded.replace(/\\&quot;/g, '"').replace(/\\(&[#a-zA-Z0-9]+;)/g, "$1").replace(/\{\{ptsc-eol\}\}/g, "\n");
}

// The builder writes every value in quotes, and a caption may hold brackets ("Egret [left]"), so the tag
// ends at the first "]" outside quotes. A quoted value counts only when another attribute or the tag's
// end follows it, so a stray quote cannot run the tag on; such a tag ends at its first "]", as WordPress
// reads it, and its section is kept. An unquoted "[" ends the scan, so hostile text with many unclosed
// tags stays linear.
const SHORTCODE_TAG = /\[(\/?)([a-z][a-z0-9_]*)((?:\s(?:"[^"]*"(?=\s+[a-z0-9_]+=|\s*\/?\])|[^\]"[])*)?|\s[^\][]*)\]/g;
// The lookbehind tries each name only from its first character: without it, a long run of name characters
// with no "=" is rescanned from every position in it.
const ATTRIBUTE = /(?<![a-z0-9_])([a-z0-9_]+)="([^"]*)"/g;
/** The shortcodes whose text between the tags is shown on the page. */
const WRAPPING = new Set(["mix_box_item"]);

/** More tags than any builder page holds. A page with more is not read at all, so memory stays bounded. */
const MAX_TAGS = 50_000;

interface TagPair {
  /** Where the text inside starts, just after the opening tag. */
  innerAt: number;
  /** Where the closing tag starts. */
  closeAt: number;
  /** The spans of tags of the same name directly inside it, from opening tag start to closing tag end. */
  sameNameSpans: [number, number][];
}

/**
 * Pairs each opening tag with its closing tag in one pass, a stack per name, so nested tags of the same name
 * close in order and "[/name]" inside a quoted value does not count. Keyed by where the opening tag starts.
 */
function pairTags(tags: readonly RegExpMatchArray[]): Map<number, TagPair> {
  const pairs = new Map<number, TagPair>();
  const open = new Map<string, { at: number; innerAt: number; sameNameSpans: [number, number][] }[]>();
  for (const tag of tags) {
    const at = tag.index ?? 0;
    const stack = open.get(tag[2]!) ?? [];
    open.set(tag[2]!, stack);
    if (!tag[1]) {
      stack.push({ at, innerAt: at + tag[0].length, sameNameSpans: [] });
      continue;
    }
    const opener = stack.pop();
    if (!opener) continue;
    pairs.set(opener.at, { innerAt: opener.innerAt, closeAt: at, sameNameSpans: opener.sameNameSpans });
    stack.at(-1)?.sameNameSpans.push([opener.at, at + tag[0].length]);
  }
  return pairs;
}

/**
 * The pieces of text inside a pair around the boxes of the same name inside it, which show their own text,
 * each with where it starts. Each character is copied for one box only, so hostile nesting cannot copy the
 * page once per tag.
 */
function ownTexts(text: string, pair: TagPair): { at: number; text: string }[] {
  const pieces: { at: number; text: string }[] = [];
  let from = pair.innerAt;
  for (const [start, end] of pair.sameNameSpans) {
    pieces.push({ at: from, text: text.slice(from, start) });
    from = end;
  }
  pieces.push({ at: from, text: text.slice(from, pair.closeAt) });
  return pieces;
}

/** The page's shortcodes in the order the page shows them; null when it holds more tags than MAX_TAGS. */
function readShortcodes(text: string): Shortcode[] | null {
  // Counted one at a time first, so a hostile page is refused before its tags are held in memory.
  let tagCount = 0;
  let tags: RegExpExecArray[];
  try {
    for (const _tag of text.matchAll(SHORTCODE_TAG)) if (++tagCount > MAX_TAGS) return null;
    // Every tag is paired, so a hidden section closing past the limit still hides what is read before it.
    tags = [...text.matchAll(SHORTCODE_TAG)];
  } catch (error) {
    // A single tag millions of characters long runs the engine out of stack: the page is reported.
    if (error instanceof RangeError) return null;
    throw error;
  }
  const pairs = pairTags(tags);
  const found: Shortcode[] = [];
  // Where the hidden section that holds the current position closes; everything before it is hidden.
  let hiddenUntil = -1;
  for (const match of tags) {
    const [, closing, name, attributeText] = match;
    if (closing) continue;
    const attributes = Object.fromEntries([...(attributeText ?? "").matchAll(ATTRIBUTE)].map(([, key, value]) => [key!, decodeHtml(value!)]));
    const at = match.index ?? 0;
    const pair = pairs.get(at);
    const inHidden = at < hiddenUntil;
    // A text box with a box of its kind inside shows its words before, between and after the inner boxes.
    if (pair && WRAPPING.has(name!)) for (const piece of ownTexts(text, pair)) found.push({ name: name!, attributes, inner: decodeHtml(piece.text), inHidden, at: piece.at });
    else found.push({ name: name!, attributes, inner: "", inHidden, at });
    // A hidden tag without a closing tag hides only itself.
    if (attributes.ptsc_visible === "0" && pair) hiddenUntil = Math.max(hiddenUntil, pair.closeAt);
  }
  // Pieces of an outer text box start after the inner boxes they surround; the stable sort puts them in place.
  return found.sort((first, second) => first.at - second.at);
}

/**
 * Text as HTML, with square brackets as entities: the import strips WordPress shortcodes from the HTML
 * afterwards, and a caption such as "Egret [left]" must not read as one.
 */
const builderText = (text: string): string => escapeHtml(text).replace(/\[/g, "&#91;").replace(/\]/g, "&#93;");

const paragraphs = (text: string): string[] => text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean).map((part) => `<p>${builderText(part).replace(/\n/g, "<br>")}</p>`);

function figure(attachmentId: string | undefined, title: string | undefined, attachments: ReadonlyMap<string, string>): string[] {
  const src = attachmentId ? attachments.get(attachmentId) : undefined;
  if (!src) return [];
  const words = (title ?? "").trim();
  return [`<figure><img src="${escapeHtml(src)}" alt="${builderText(words)}">${words ? `<figcaption>${builderText(words)}</figcaption>` : ""}</figure>`];
}

/**
 * A text list as one paragraph, a line per row, as the builder showed it: a block of lines such as a
 * place and an address. A row the builder set in a bold size reads as bold. Its text_data is
 * form-encoded JSON, rows of {var, value} pairs.
 */
function textListRows(textData: string): string[] {
  try {
    const rows = JSON.parse(decodeURIComponent(textData)) as unknown;
    if (!Array.isArray(rows)) return [];
    const lines = rows.flatMap((row) => {
      const fields = Array.isArray(row) ? (row as { var?: unknown; value?: unknown }[]) : [];
      const field = (name: string) => fields.find((candidate) => candidate.var === name)?.value;
      const text = field("text");
      if (typeof text !== "string" || !text.trim()) return [];
      const line = builderText(text.trim()).replace(/\n/g, "<br>");
      const size = field("text_size");
      return [typeof size === "string" && size.endsWith("-bold") ? `<strong>${line}</strong>` : line];
    });
    return lines.length ? [`<p>${lines.join("<br>")}</p>`] : [];
  } catch {
    // A text list the builder wrote in a form this file does not know adds nothing, rather than failing the page.
    return [];
  }
}

/** One shortcode's HTML. A section title adds none: its title is the page's title and its subtitle the excerpt. */
function sectionHtml(shortcode: Shortcode, attachments: ReadonlyMap<string, string>): { html: string[]; photos: number } {
  const { name, attributes } = shortcode;
  if (shortcode.inHidden || attributes.ptsc_visible === "0") return { html: [], photos: 0 };
  switch (name) {
    case "section_title":
      return { html: [], photos: 0 };
    case "photo_wall_item": {
      const photos = PHOTO_WALL_SLOTS.flatMap((slot) => figure(attributes[`image_${slot}`], attributes[`title_${slot}`], attachments));
      return { html: photos, photos: photos.length };
    }
    case "slider_item": {
      // The slide's longer intro text is left out: a gallery photo carries one short caption.
      const photo = figure(attributes.item_img, attributes.item_title, attachments);
      return { html: photo, photos: photo.length };
    }
    case "mix_box_item":
      return { html: paragraphs(shortcode.inner), photos: 0 };
    case "text_list_item":
      return { html: textListRows(attributes.text_data ?? ""), photos: 0 };
    default:
      return { html: [], photos: 0 };
  }
}

/**
 * The page-builder page in a meta value as HTML, with photos named by attachment id read through
 * `attachments` (id to address). Null when the value holds neither a section this file can show nor a subtitle.
 */
export function pageBuilderPage(metaValue: string, attachments: ReadonlyMap<string, string>): PageBuilderPage | null {
  const shortcodes = readShortcodes(shortcodeText(metaValue));
  const tooLarge = { html: "", excerpt: "", photoWall: false, tooLarge: true } as const;
  if (!shortcodes) return tooLarge;
  // A guard on memory, not the editor's limit: the import checks the finished body against
  // ENTRY_LIMITS.bodyChars exactly (prepare.ts). This bound is twice that, so no page the editor holds is
  // refused here, and neither one huge text nor many repeated photos can grow far past it first.
  const memoryBound = ENTRY_LIMITS.bodyChars * 2;
  const sections: { html: string[]; photos: number }[] = [];
  let length = 0;
  // A box with boxes inside comes as one entry per piece, all sharing the box's attributes: count them once.
  const countedAttributes = new Set<Readonly<Record<string, string>>>();
  for (const shortcode of shortcodes) {
    const attributeChars = countedAttributes.has(shortcode.attributes) ? 0 : Object.values(shortcode.attributes).reduce((sum, value) => sum + value.length, 0);
    countedAttributes.add(shortcode.attributes);
    // Escaping can make text several times longer, so a source text past the bound is refused before it.
    // Photo addresses count too: each is written into the page, so a long one repeated grows it.
    const photoUrlChars = photoIds(shortcode).reduce((sum, id) => sum + (id ? attachments.get(id)?.length ?? 0 : 0), 0);
    const sourceLength = shortcode.inner.length + attributeChars + photoUrlChars;
    if (sourceLength > memoryBound) return tooLarge;
    const section = sectionHtml(shortcode, attachments);
    length += section.html.reduce((sum, part) => sum + part.length + 1, 0);
    if (length > memoryBound) return tooLarge;
    sections.push(section);
  }
  const html = sections.flatMap((section) => section.html).join("\n");
  const title = shortcodes.find((shortcode) => shortcode.name === "section_title" && !shortcode.inHidden && shortcode.attributes.ptsc_visible !== "0");
  const excerpt = (title?.attributes.subtitle ?? "").replace(/\s+/g, " ").trim();
  return html || excerpt ? { html, excerpt, photoWall: sections.some((section) => section.photos > 0) } : null;
}
