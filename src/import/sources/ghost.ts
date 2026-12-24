// Ghost's export (Settings › Advanced › Import/Export › Export content): one JSON file, either
// {"db": [{"meta", "data"}]} or {"meta", "data"}, whose data holds posts (with their HTML), tags,
// users and the tables joining them. Ghost has tags but no categories; its primary tag is a tag like
// the rest. Image addresses start with __GHOST_URL__, standing for the site's own address. The file
// names that address only in some exports: a "url" settings row, or a url in its meta. When it does
// not, prepare.ts reports those images as not found rather than keep the placeholder.

import { type ImportedItem, type ParsedExport, isoDate, originOf } from "../model";

export class GhostError extends Error {}

interface GhostPost {
  id: string;
  title?: string;
  slug?: string;
  html?: string | null;
  type?: string;
  status?: string;
  published_at?: string | null;
  created_at?: string;
  custom_excerpt?: string | null;
  visibility?: string;
}

interface GhostData {
  posts?: GhostPost[];
  tags?: { id: string; name: string; slug: string }[];
  posts_tags?: { post_id: string; tag_id: string; sort_order?: number }[];
  users?: { id: string; name: string; slug: string }[];
  posts_authors?: { post_id: string; author_id: string; sort_order?: number }[];
  settings?: { key?: string; value?: unknown }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

function containerOf(parsed: unknown): { data: GhostData; meta: Record<string, unknown> } {
  const container = isRecord(parsed) && Array.isArray(parsed.db) ? parsed.db[0] : parsed;
  if (!isRecord(container) || !isRecord(container.data) || !Array.isArray(container.data.posts)) throw new GhostError("This is not a Ghost export file. In Ghost, open Settings › Advanced › Import/Export and choose Export content.");
  return { data: container.data as GhostData, meta: isRecord(container.meta) ? container.meta : {} };
}

/** Setting keys and meta fields in which some Ghost exports name the site's address. */
const ORIGIN_KEYS = ["url", "site_url"];

/** The site's address, from the export's settings rows or its meta; null when the file names none. */
function siteOrigin(data: GhostData, meta: Record<string, unknown>): string | null {
  const settings = Array.isArray(data.settings) ? data.settings.filter(isRecord) : [];
  const candidates = [...ORIGIN_KEYS.flatMap((key) => settings.filter((row) => row.key === key).map((row) => row.value)), ...ORIGIN_KEYS.map((key) => meta[key])];
  for (const candidate of candidates) {
    const origin = typeof candidate === "string" ? originOf(candidate.trim()) : null;
    if (origin) return origin;
  }
  return null;
}

/** Ghost shows a post with any visibility other than public to members, paying members or chosen tiers only. */
const membersOnly = (post: GhostPost): boolean => typeof post.visibility === "string" && post.visibility !== "" && post.visibility !== "public";

const bySortOrder = <T extends { sort_order?: number }>(rows: T[]): T[] => [...rows].sort((left, right) => (left.sort_order ?? 0) - (right.sort_order ?? 0));

export function parseGhost(source: string): Omit<ParsedExport, "source" | "packedImages"> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new GhostError("The file is not valid JSON. Choose the .json file Ghost's Export content downloads.");
  }
  const { data, meta } = containerOf(parsed);
  const tagName = new Map((data.tags ?? []).map((tag) => [tag.id, text(tag.name)]));
  const tagsOf = (postId: string) => bySortOrder((data.posts_tags ?? []).filter((row) => row.post_id === postId)).flatMap((row) => tagName.get(row.tag_id) ?? []);
  const authorOf = (postId: string) => bySortOrder((data.posts_authors ?? []).filter((row) => row.post_id === postId))[0]?.author_id ?? null;
  const now = new Date().toISOString();
  const items: ImportedItem[] = (data.posts ?? []).flatMap((post) => {
    if (!isRecord(post) || (post.type !== "post" && post.type !== "page")) return [];
    const slug = text(post.slug);
    // A members-only post stays a draft: published here it would be public to everyone.
    const heldBack = post.status === "published" && membersOnly(post);
    return [{
      key: text(post.id),
      kind: post.type,
      title: text(post.title),
      html: text(post.html),
      excerpt: text(post.custom_excerpt),
      slug,
      status: post.status === "published" && !heldBack ? "published" : "draft",
      ...(heldBack ? { drafted: "members" as const } : {}),
      date: isoDate(text(post.published_at) || text(post.created_at), now),
      oldPaths: slug ? [`/${slug}`] : [],
      categories: [],
      tags: tagsOf(text(post.id)),
      authorKey: authorOf(text(post.id)),
      comments: [],
      baseUrl: null,
    } satisfies ImportedItem];
  });
  return {
    oldOrigin: siteOrigin(data, meta),
    items,
    authors: (data.users ?? []).map((user) => ({ key: text(user.id), name: text(user.name), login: text(user.slug) })),
    categories: [],
    skipped: [],
    imageBytes: {},
  };
}
