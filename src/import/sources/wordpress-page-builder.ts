// Some WordPress photography themes build a page in their own page builder and keep it outside the
// post content: the page's content:encoded is empty, and its sections sit in a post meta field as
// shortcodes. The Thena theme writes them to _thena_meta_post_page as a form-encoded string whose
// pt_sc_shortCodeText value holds shortcodes like
//   [section_title title="Wildlife" subtitle="…"][photo_wall][photo_wall_item image_1_1="2341" title_1_1="…"]…
// with photos named by their attachment id. This file turns those sections into ordinary HTML (a
// paragraph per text, a figure per photo), so the rest of the import reads them as it reads any page.

import { escapeHtml } from "../../lib/html";
import { decodeHtml } from "../html";

/** The post meta keys that hold a page-builder page, by theme. */
export const PAGE_BUILDER_META_KEYS = ["_thena_meta_post_page"] as const;

/** A photo-wall item names up to three photos: two stacked in the first column, one in the second. */
const PHOTO_WALL_SLOTS = ["1_1", "1_2", "2"] as const;

interface Shortcode {
  name: string;
  attributes: Record<string, string>;
  /** The text between the opening tag and its closing tag, for the shortcodes that wrap text. */
  inner: string;
  /** Inside a section the builder hides, so not shown even when it is visible itself. */
  inHidden: boolean;
}

export interface PageBuilderPage {
  html: string;
  /** The first section title's subtitle, the page's short description. */
  excerpt: string;
  /** True when the page holds photos from a photo wall or a slider, which the import gathers into galleries. */
  photoWall: boolean;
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

// A quoted value may hold "]", so the tag ends at the first "]" outside quotes.
// An unquoted "[" ends the scan too, so hostile text with many unclosed tags stays linear per tag.
const SHORTCODE_TAG = /\[(\/?)([a-z][a-z0-9_]*)((?:\s(?:"[^"]*"|[^\]"[])*)?)\]/g;
const ATTRIBUTE = /([a-z0-9_]+)="([^"]*)"/g;
/** The shortcodes whose text between the tags is shown on the page. */
const WRAPPING = new Set(["mix_box_item"]);

/**
 * Where the tag opened just before `from` closes, counting nested tags of the same name; -1 when it never
 * does. Tags are read as SHORTCODE_TAG reads them, so "[/name]" inside a quoted value does not count.
 */
function closingIndex(text: string, name: string, from: number): number {
  const tags = new RegExp(SHORTCODE_TAG.source, "g");
  tags.lastIndex = from;
  let depth = 1;
  for (let match = tags.exec(text); match; match = tags.exec(text)) {
    if (match[2] !== name) continue;
    depth += match[1] ? -1 : 1;
    if (depth === 0) return match.index;
  }
  return -1;
}

function readShortcodes(text: string): Shortcode[] {
  const found: Shortcode[] = [];
  // Where the hidden section that holds the current position closes; everything before it is hidden.
  let hiddenUntil = -1;
  for (const match of text.matchAll(SHORTCODE_TAG)) {
    const [whole, closing, name, attributeText] = match;
    if (closing) continue;
    const attributes = Object.fromEntries([...(attributeText ?? "").matchAll(ATTRIBUTE)].map(([, key, value]) => [key!, decodeHtml(value!)]));
    const at = match.index ?? 0;
    const start = at + whole.length;
    const end = WRAPPING.has(name!) ? closingIndex(text, name!, start) : -1;
    found.push({ name: name!, attributes, inner: end >= 0 ? decodeHtml(text.slice(start, end)) : "", inHidden: at < hiddenUntil });
    // A hidden tag without a closing tag hides only itself.
    if (attributes.ptsc_visible === "0") hiddenUntil = Math.max(hiddenUntil, closingIndex(text, name!, start));
  }
  return found;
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
  const sections = shortcodes.map((shortcode) => sectionHtml(shortcode, attachments));
  const html = sections.flatMap((section) => section.html).join("\n");
  const title = shortcodes.find((shortcode) => shortcode.name === "section_title" && !shortcode.inHidden && shortcode.attributes.ptsc_visible !== "0");
  const excerpt = (title?.attributes.subtitle ?? "").replace(/\s+/g, " ").trim();
  return html || excerpt ? { html, excerpt, photoWall: sections.some((section) => section.photos > 0) } : null;
}
