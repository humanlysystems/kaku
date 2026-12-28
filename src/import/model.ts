// What every export becomes once read: one shape for WordPress, Ghost, Tumblr, Medium, Substack and
// Blogger, so the preview, the background run and the report never ask which site a file came from.
// A source parser fills in ParsedExport with each item's body still as HTML; prepare.ts then turns
// each body into Kaku's editor document, and only that prepared form is stored.

export const IMPORT_SOURCES = ["wordpress", "ghost", "tumblr", "medium", "substack", "blogger"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export interface ImportedComment {
  key: string;
  parentKey: string | null;
  name: string;
  email: string;
  /** Plain text: the comment's HTML is read for its text only. */
  text: string;
  date: string;
}

export interface ImportedItem {
  /** The id the export gives the item, unique within the file. */
  key: string;
  kind: "post" | "page";
  title: string;
  html: string;
  excerpt: string;
  /** The slug the old site used, or one made from the title. */
  slug: string;
  status: "published" | "draft";
  /** When it was first published (or created, for a draft), as an ISO string. */
  date: string;
  /** Paths on the old site that showed this item, the first being its address there. */
  oldPaths: string[];
  categories: string[];
  tags: string[];
  authorKey: string | null;
  comments: ImportedComment[];
  /** The item's own address on the old site, for reading relative image addresses in its body. */
  baseUrl: string | null;
  /**
   * Why an item published on the old site comes in as a draft: it was password-protected (WordPress)
   * or shown to members only (Ghost), so making it public here would show what its author kept back.
   */
  drafted?: DraftedReason;
  /**
   * True for a page a WordPress page builder made as a photo wall or slider: once its photos are in
   * Media, the import gathers each run of them into a gallery (see gatherGalleries in ../images.ts).
   */
  photoWall?: boolean;
  /** The page's content could not be read (a page-builder page too large to read), so it is reported. */
  unreadableSource?: true;
}

export type DraftedReason = "password" | "members";

export interface ImportedAuthor {
  key: string;
  name: string;
  /** The sign-in name the old site showed, such as samlee; empty when the export has none. */
  login: string;
}

export interface ImportedCategory {
  name: string;
  /** The category's list page on the old site, such as /category/travel. */
  oldPath: string | null;
}

/** Items of a type Kaku does not import, such as a plugin's "recipe". */
export interface SkippedGroup {
  type: string;
  titles: { title: string; date: string }[];
  /** Approved comments on these items, which are not imported either. */
  comments?: number;
}

/** A category or tag of the old site, by name. */
export interface ImportedTerm {
  kind: "category" | "tag";
  name: string;
}

/** A link in the old site's main menu: to an imported item, to a category's or tag's list, or to an address. */
export interface ImportedMenuLink {
  label: string;
  /** The item's place in `items`, which is also its seq in the run; null for an address. */
  itemSeq: number | null;
  /** A path on this site for a link the old site made to itself, or an address elsewhere; null for an item or a list. */
  url: string | null;
  /** The category or tag whose list the link opens; the run finds where its posts went. */
  term?: ImportedTerm;
  children: ImportedMenuLink[];
}

export interface ParsedExport {
  source: ImportSource;
  /** The old site's address (scheme and host), when the file names it. */
  oldOrigin: string | null;
  items: ImportedItem[];
  authors: ImportedAuthor[];
  categories: ImportedCategory[];
  skipped: SkippedGroup[];
  /** The old site's main menu, in order; only exports that hold menus have one. */
  menu?: ImportedMenuLink[];
  /** Bytes of images the export lists, by address, where it says. */
  imageBytes: Record<string, number>;
  /** Images packed in a zip export, by the address the bodies use for them (zip:<path>). */
  packedImages: Map<string, Uint8Array>;
}

/** An item as stored for the run: its body already Kaku's document. */
export interface PreparedItem extends Omit<ImportedItem, "html"> {
  /** The editor document as stored JSON (src/content/body.ts). */
  body: string;
  /** Image addresses the body uses, in order, each once. */
  images: string[];
  /** Plugin shortcodes were taken out of the text. */
  changed: boolean;
  /** The body could not be read into the editor's document, or was too long for it, and is empty. */
  unreadable: boolean;
}

export interface PreparedExport extends Omit<ParsedExport, "items" | "packedImages"> {
  items: PreparedItem[];
  /** Packed images saved beside the prepared export, by address (zip:<path>) to their R2 key. */
  packedImages: Record<string, string>;
}

/** Ghost's stand-in for its own address in the addresses its export writes. */
export const GHOST_PLACEHOLDER = "__GHOST_URL__";

/** The prefix bodies use for an image that came inside a zip export. */
export const PACKED_PREFIX = "zip:";

/** A path from a full address or a path, without its query; null when it is neither. */
export function pathOf(address: string): string | null {
  try {
    const url = new URL(address, "https://old.invalid");
    return url.pathname || "/";
  } catch {
    return null;
  }
}

/** The scheme and host of an address; null when it has none. */
export function originOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** An ISO date from what an export wrote; `fallback` when it cannot be read. */
export function isoDate(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("0000")) return fallback;
  // WordPress writes "2024-03-18 09:15:00" in GMT fields; read it as UTC.
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed) ? `${trimmed.replace(" ", "T")}Z` : trimmed);
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}
