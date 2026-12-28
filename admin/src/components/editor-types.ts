// What the editor reads from and sends to /entries (src/api/entries.ts), and small helpers the
// editor's parts share.

import { formatDateTime } from "./format";
import { session } from "../session";

export type EntryType = "post" | "page";
export type EntryStatus = "draft" | "scheduled" | "published";

export interface Entry {
  id: string;
  type: EntryType | "project";
  public_path: string;
  section: string | null;
  slug: string;
  status: EntryStatus;
  title: string;
  subtitle: string;
  body_json: string;
  excerpt: string;
  cover_media_id: string | null;
  seo_title: string;
  seo_description: string;
  preview_title: string;
  preview_description: string;
  fields_json: string;
  pinned: number;
  published_at: string | null;
  scheduled_for: string | null;
  version: number;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

/** The live copy, or the one a schedule holds (src/content/entries.ts, frozenCopies). */
export interface FrozenCopy {
  path: string;
  section: string | null;
  savedAt: string | null;
  /** The working copy was saved again after it was made, so it leaves those edits out. */
  editedSince: boolean;
}

export interface EntryResponse {
  entry: Entry;
  tags: string[];
  category: string | null;
  liveCopy?: FrozenCopy | null;
  scheduledCopy?: FrozenCopy | null;
  /** How many revisions the server keeps of this entry now. */
  revisionCount: number;
}

export interface RevisionSummary {
  id: string;
  version: number;
  saved_at: string;
  saved_by_name: string | null;
}

/** A revision's snapshot: the working copy as it was, with its labels. */
export interface RevisionSnapshot {
  title?: string;
  subtitle?: string;
  body_json?: string;
  tags?: string[];
  category?: string | null;
}

export interface PostSection {
  path: string;
  name: string;
  type: "post" | "project";
}

/** Extra settings kept in fields_json. */
export interface EntryFields {
  /** How a post shows its cover on its own page (Publish mockup, "Cover on the post page"). */
  cover?: "full" | "inline" | "none";
  /** A page's width (PublishPage mockup). */
  width?: "standard" | "wide" | "full";
  /** Whether this post takes comments (Publish mockup); missing means yes. */
  comments?: boolean;
  /** The line under the cover on the post's own page (Publish mockup, "Cover caption"). */
  coverCaption?: string;
  /** Whether this post shows the site's share buttons; missing means it follows Settings › Reading. */
  share?: boolean;
  /** Whether this post shows a contents list (PublishContents mockup); missing means yes, with 3 or more headings. */
  contents?: boolean;
  /** Standard or Photo (PublishFormatPhoto mockup); missing means Standard. */
  format?: "standard" | "photo";
  [other: string]: unknown;
}

export function parseFields(json: string): EntryFields {
  try {
    const value = JSON.parse(json || "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as EntryFields) : {};
  } catch {
    return {};
  }
}

/** The site's host as visitors see it, for addresses shown in the publish step. */
export const siteHost = (): string => {
  try {
    return new URL(session.config?.siteOrigin ?? location.origin).host;
  } catch {
    return location.host;
  }
};

/** Since when the entry is on the site, or null. One that was taken off keeps its date on the server, for when it is published again. */
export const liveDate = (entry: Pick<Entry, "status" | "published_at">): string | null => (entry.status === "published" ? entry.published_at : null);

/** A section's name, from the list when it is known, else made from its address ("/blog" → "Blog"). */
export function sectionName(path: string | null, sections: PostSection[]): string {
  if (!path) return "";
  const known = sections.find((section) => section.path === path);
  if (known) return known.name;
  const last = path.split("/").filter(Boolean).pop() ?? path;
  return last.charAt(0).toUpperCase() + last.slice(1).replace(/-/g, " ");
}

/** "Today, 10:42" for times today, else "20 Dec, 18:02", as in the Revisions mockup. */
export function revisionTime(iso: string, now = new Date()): string {
  if (new Date(iso).toDateString() !== now.toDateString()) return formatDateTime(iso);
  return `Today, ${formatDateTime(iso).split(", ")[1] ?? ""}`;
}