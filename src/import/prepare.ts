// Reads an uploaded export with its source's parser and prepares every item for the run: its body
// becomes Kaku's editor document here, once, through the same check as a save, so what is stored for
// the run is the document and never the HTML. WordPress shortcodes are taken out first, except the
// caption and embed ones, which have a place in the document.

import { ENTRY_LIMITS, IMPORT_LIMITS } from "../config";
import { unzip, type UnzipResult } from "../lib/unzip";
import { slugify } from "../lib/paths";
import { GHOST_PLACEHOLDER, type ImportedMenuLink, type ImportSource, PACKED_PREFIX, type ParsedExport, type PreparedExport, type PreparedItem } from "./model";
import { parseBlogger } from "./sources/blogger";
import { parseGhost } from "./sources/ghost";
import { parseMedium } from "./sources/medium";
import { zipPath } from "./sources/packed";
import { parseSubstack } from "./sources/substack";
import { parseTumblr } from "./sources/tumblr";
import { parseWordPress } from "./sources/wordpress";
import { type ConvertedBody, type ConvertOptions, htmlToBody, htmlToText } from "./to-body";

/** A file Kaku cannot import, with a message for the owner. */
export class ImportFileError extends Error {}

/** What each source's file is, for the upload screen's "WordPress export file, read and ready". */
export const SOURCE_FILE_LABEL: Record<ImportSource, string> = {
  wordpress: "WordPress export file",
  ghost: "Ghost export file",
  tumblr: "Tumblr export",
  medium: "Medium export",
  substack: "Substack export",
  blogger: "Blogger export file",
};

const ZIP_SOURCES: ReadonlySet<ImportSource> = new Set(["tumblr", "medium", "substack"]);

/** Files a zip export may hold: its pages, data and pictures. Anything else is left out unread. */
const ZIP_EXTENSIONS = new Set(["html", "htm", "xml", "csv", "json", "txt", "jpg", "jpeg", "png", "gif", "webp", "avif", "zip"]);

async function unzipExport(bytes: Uint8Array): Promise<UnzipResult> {
  const limits = { archiveBytes: IMPORT_LIMITS.fileBytes, files: IMPORT_LIMITS.zipFiles, unpackedBytes: IMPORT_LIMITS.zipUnpackedBytes, ratio: IMPORT_LIMITS.zipRatio, allowedExtensions: ZIP_EXTENSIONS };
  const result = await unzip(bytes, limits);
  const fatal = result.problems.find((problem) => problem.kind === "size" || problem.kind === "count" || problem.kind === "unpacked" || problem.kind === "ratio" || problem.kind === "format");
  if (fatal) throw new ImportFileError(`Kaku could not read the zip: ${fatal.reason}`);
  // Tumblr packs its posts in a second zip, posts.zip; it is read once, under the same limits.
  const inner = [...result.files.values()].find((file) => /(^|\/)posts\.zip$/.test(file.path));
  if (!inner) return result;
  const nested = await unzip(inner.bytes, { ...limits, unpackedBytes: limits.unpackedBytes - result.unpackedBytes });
  const nestedFatal = nested.problems.find((problem) => problem.kind !== "type" && problem.kind !== "path" && problem.kind !== "duplicate");
  if (nestedFatal) throw new ImportFileError(`Kaku could not read posts.zip inside the export: ${nestedFatal.reason}`);
  const files = new Map(result.files);
  for (const [path, file] of nested.files) if (!files.has(path)) files.set(path, file);
  return { ...nested, files, unpackedBytes: result.unpackedBytes + nested.unpackedBytes };
}

/** Reads an export with its source's parser. Throws ImportFileError with a message for the owner. */
export async function readExport(source: ImportSource, bytes: Uint8Array): Promise<ParsedExport> {
  try {
    if (ZIP_SOURCES.has(source)) {
      const { files } = await unzipExport(bytes);
      const parsed = source === "tumblr" ? parseTumblr(files) : source === "medium" ? parseMedium(files) : parseSubstack(files);
      return { ...parsed, source };
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "");
    const parsed = source === "wordpress" ? parseWordPress(text) : source === "ghost" ? parseGhost(text) : parseBlogger(text);
    return { ...parsed, source, packedImages: new Map() };
  } catch (error) {
    if (error instanceof ImportFileError || !(error instanceof Error) || error instanceof RangeError || error instanceof TypeError) throw error;
    // Each parser's own error class carries a message written for the owner.
    throw new ImportFileError(error.message);
  }
}

// The start of a shortcode tag: "[", an optional "/", and a name followed by a space, "/]" or "]", so
// bracketed prose such as "[and/or]" is left alone. The tag
// then ends at the first "]" after its name, as WordPress reads it, quotes or not.
const SHORTCODE_START = /\[\/?[a-z][a-z0-9_-]*(?=[\s\]]|\/\])/g;

/**
 * Finds each tag that `start` begins, ends it at the first "]" after its name, and asks `onTag` what to
 * put from the tag's start up to an end it chooses (at least the tag's own end); null keeps the tag.
 * One forward pass: the next "]" is looked up again only once the scan passes it, so a body full of
 * unclosed tags costs no more than reading it.
 */
function replaceShortcodeTags(html: string, start: RegExp, onTag: (tagEnd: number) => { text: string; end: number } | null): string {
  let result = "";
  let from = 0;
  let bracket = html.indexOf("]");
  start.lastIndex = 0;
  for (let match = start.exec(html); match; match = start.exec(html)) {
    const nameEnd = match.index + match[0].length;
    if (bracket >= 0 && bracket < nameEnd) bracket = html.indexOf("]", nameEnd);
    // No "]" left means no tag can end, so the rest stays as it is.
    if (bracket < 0) break;
    const replacement = onTag(bracket + 1);
    if (!replacement) continue;
    result += html.slice(from, match.index) + replacement.text;
    from = replacement.end;
    start.lastIndex = from;
  }
  return result + html.slice(from);
}

/**
 * Where the HTML tag starting at `start` ends, just past its ">", or -1 when a quoted value is never
 * closed. A quote counts only where a value starts, after "=", as a browser reads it, so a word such as
 * "Don't" in an unquoted value does not open one. One forward pass, with no regular expression.
 */
function tagEnd(html: string, start: number): number {
  for (let index = start + 1; index < html.length; index++) {
    const character = html[index];
    if (character === ">") return index + 1;
    if (character !== "=") continue;
    let valueStart = index + 1;
    while (valueStart < html.length && /\s/.test(html[valueStart]!)) valueStart++;
    const quote = html[valueStart];
    if (quote !== '"' && quote !== "'") continue;
    const close = html.indexOf(quote, valueStart + 1);
    if (close < 0) return -1;
    index = close;
  }
  return -1;
}

/**
 * Where an <a> tag that holds only the given tag (and white space) starts and ends, or null. Found with
 * one backward search for its opening tag, so it costs one pass however the text is made.
 */
function surroundingLink(html: string, inside: { start: number; end: number }): { start: number; end: number } | null {
  let openingEnd = inside.start;
  while (openingEnd > 0 && /\s/.test(html[openingEnd - 1]!)) openingEnd--;
  if (html[openingEnd - 1] !== ">") return null;
  // The last "<a" before it, which must be a link tag that ends exactly there, its quoted values included.
  const openingStart = Math.max(html.lastIndexOf("<a", openingEnd - 1), html.lastIndexOf("<A", openingEnd - 1));
  if (openingStart < 0 || !/[\s>]/.test(html[openingStart + 2] ?? "") || tagEnd(html, openingStart) !== openingEnd) return null;
  // White space of any length may sit before the closing tag; it is skipped once, without a copy.
  let closingStart = inside.end;
  while (closingStart < html.length && /\s/.test(html[closingStart]!)) closingStart++;
  return html.slice(closingStart, closingStart + 4).toLowerCase() === "</a>" ? { start: openingStart, end: closingStart + 4 } : null;
}

/** Where the first <img> tag in HTML starts and ends, scanning forward once. */
function firstImageTag(html: string): { start: number; end: number } | null {
  // "<imgx" is another tag; "<img", then a space, "/" or ">" is an image. Searched on the text itself:
  // a lowercased copy can differ in length (such as for "İ") and shift every index.
  const start = html.search(/<img[\s/>]/i);
  if (start < 0) return null;
  // A quoted value that is never closed falls back to the first ">".
  const end = tagEnd(html, start);
  if (end > 0) return { start, end };
  const firstClose = html.indexOf(">", start);
  return firstClose < 0 ? null : { start, end: firstClose + 1 };
}

/**
 * Replaces each `[name ...]inner[/name]` with what `render` makes of inner, scanning forward once: a
 * regular expression that looks ahead for the closing tag from every opening tag is quadratic on a body
 * full of unclosed ones.
 */
function replaceWrapped(html: string, name: string, render: (inner: string) => string): string {
  const close = `[/${name}]`;
  // Opening tags of this name only: "[name" followed by a space or "]", not "[names" or "[/name".
  const opening = new RegExp(`\\[${name}(?=[\\s\\]])`, "g");
  // Where the next closing tag is, looked up again only once the scan passes it; -1 once there is none,
  // which means none after any later opening tag either.
  let closeAt = -2;
  return replaceShortcodeTags(html, opening, (tagEnd) => {
    if (closeAt !== -1 && closeAt < tagEnd) closeAt = html.indexOf(close, tagEnd);
    return closeAt < 0 ? null : { text: render(html.slice(tagEnd, closeAt)), end: closeAt + close.length };
  });
}

/** WordPress's caption and embed shortcodes as HTML, and every other shortcode taken out. */
export function wordpressShortcodes(html: string): { html: string; changed: boolean } {
  let changed = false;
  const figures = replaceWrapped(html, "caption", (inner) => {
    const image = firstImageTag(inner);
    if (!image) return `<figure><figcaption>${inner.trim()}</figcaption></figure>`;
    // The link WordPress wraps around a captioned image goes with it.
    const cut = surroundingLink(inner, image) ?? image;
    const caption = (inner.slice(0, cut.start) + inner.slice(cut.end)).trim();
    return `<figure>${inner.slice(image.start, image.end)}<figcaption>${caption}</figcaption></figure>`;
  });
  const captioned = replaceWrapped(figures, "embed", (address) => `\n\n${address.trim()}\n\n`);
  const stripped = replaceShortcodeTags(captioned, SHORTCODE_START, (tagEnd) => {
    changed = true;
    return { text: "", end: tagEnd };
  });
  return { html: stripped, changed };
}

/**
 * Reads one image or link address in an item's body; null drops it. Ghost's __GHOST_URL__ stands for
 * the old site's address. When the export does not name it, a link keeps its path, which the import's
 * redirects or the same page here answer, and an image keeps the placeholder so the run reports it as
 * not found (GHOST_PLACEHOLDER in ./model.ts) and the body shows its description instead.
 */
function resolverFor(base: string | null, oldOrigin: string | null, packed: ReadonlyMap<string, Uint8Array>): ConvertOptions["resolve"] {
  return (address, kind) => {
    const trimmed = address.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("#")) return null;
    if (trimmed.startsWith(GHOST_PLACEHOLDER)) {
      const rest = trimmed.slice(GHOST_PLACEHOLDER.length);
      if (oldOrigin) return `${oldOrigin}${rest}`;
      return kind === "image" ? trimmed : rest.startsWith("/") ? rest : `/${rest}`;
    }
    if (/^(?:https?|mailto):/i.test(trimmed)) return trimmed;
    if (trimmed.startsWith("//")) return `https:${trimmed}`;
    if (base?.startsWith(PACKED_PREFIX)) {
      const path = zipPath(base.slice(PACKED_PREFIX.length), trimmed);
      return path && packed.has(`${PACKED_PREFIX}${path}`) ? `${PACKED_PREFIX}${path}` : null;
    }
    const against = base ?? oldOrigin;
    if (!against) return null;
    try {
      return new URL(trimmed, against).href;
    } catch {
      return null;
    }
  };
}

/** The converted body, or null when the result would not pass the save check. */
function convertSafely(html: string, options: ConvertOptions): ConvertedBody | null {
  try {
    return htmlToBody(html, options);
  } catch (error) {
    if (error instanceof RangeError || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The menu without links to items past the import's item limit, which are not imported; their children take their place. */
const menuWithin = (links: readonly ImportedMenuLink[], itemCount: number): ImportedMenuLink[] =>
  links.flatMap((link) => {
    const children = menuWithin(link.children, itemCount);
    return link.itemSeq === null || link.itemSeq < itemCount ? [{ ...link, children }] : children;
  });

/** Every item's body as Kaku's document, with the images it uses. An item whose body cannot be read keeps an empty one. */
export function prepareExport(parsed: ParsedExport): { prepared: Omit<PreparedExport, "packedImages">; packed: Map<string, Uint8Array> } {
  const used = new Map<string, Uint8Array>();
  const items: PreparedItem[] = parsed.items.slice(0, IMPORT_LIMITS.items).map(({ html: source, unreadableSource, ...item }) => {
    // A guard on memory, not the editor's limit, which the converted body is checked against below.
    // Converting builds a tree several times the size of its HTML, so an item past this is reported
    // without being converted. Twenty bodies' worth leaves room for heavy markup; a post holding that
    // much HTML is almost always pictures pasted in as data, which the import leaves out anyway.
    const tooLong = source.length > ENTRY_LIMITS.bodyChars * 20;
    const html = tooLong ? "" : source;
    const shortcodes = parsed.source === "wordpress" ? wordpressShortcodes(html) : { html, changed: false };
    const converted = convertSafely(shortcodes.html, { newlines: parsed.source === "wordpress" ? "wordpress" : "html", resolve: resolverFor(item.baseUrl, parsed.oldOrigin, parsed.packedImages) });
    // A body too long for the editor, or one the check refuses, is left empty and reported.
    const body = converted && converted.body.length <= ENTRY_LIMITS.bodyChars ? converted.body : "";
    // Only a kept body's pictures are uploaded.
    for (const image of body && converted ? converted.images : []) {
      const bytes = parsed.packedImages.get(image);
      if (bytes) used.set(image, bytes);
    }
    return {
      ...item,
      title: item.title.replace(/\s+/g, " ").trim().slice(0, ENTRY_LIMITS.titleChars),
      excerpt: htmlToText(item.excerpt).slice(0, ENTRY_LIMITS.excerptChars),
      slug: slugify(item.slug || item.title, ENTRY_LIMITS.slugChars) || slugify(item.title, ENTRY_LIMITS.slugChars),
      comments: item.comments.map((comment) => ({ ...comment, text: htmlToText(comment.text) })),
      body,
      images: body && converted ? converted.images : [],
      changed: shortcodes.changed,
      unreadable: unreadableSource === true || tooLong || (!body && html.trim() !== ""),
    };
  });
  return { prepared: { source: parsed.source, oldOrigin: parsed.oldOrigin, items, authors: parsed.authors, categories: parsed.categories, skipped: parsed.skipped, imageBytes: parsed.imageBytes, ...(parsed.menu ? { menu: menuWithin(parsed.menu, items.length) } : {}) }, packed: used };
}
