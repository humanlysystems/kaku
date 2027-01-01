// Each person's public profile: display name, photo, bio, website, social links, author page address
// and the author box switch (Account and UserProfileEdit mockups). The admin edits the users row;
// visitors see it only once a site version is built, which reads it fresh (src/publisher/build.ts).

import { PROFILE_LIMITS } from "../config";
import { SOCIAL_NETWORKS, type SocialNetwork } from "../db/settings";
import { safeUrl } from "../lib/html";
import { isValidSlug, slugify } from "../lib/paths";

export type SocialHandles = Partial<Record<SocialNetwork, string>>;

/** A profile as the users row keeps it. `slug` is null until someone saves one. */
export interface ProfileRow {
  id: string;
  name: string;
  bio: string;
  website: string;
  social_json: string;
  author_slug: string | null;
  author_box: number;
  photo_media_id: string | null;
  created_at: string;
}

/** The public part of a profile, as a build input stores it. */
export interface StoredProfile {
  name: string;
  bio: string;
  website: string;
  social: SocialHandles;
  slug: string;
  showBox: boolean;
  photoMediaId: string | null;
}

/** The columns of users that may reach a build input. Email, role and sign-in fields never do. */
export const PROFILE_COLUMNS = "id, name, bio, website, social_json, author_slug, author_box, photo_media_id, created_at";

export const authorPath = (slug: string): string => `/author/${slug}`;

const FALLBACK_SLUG = "author";

/** `base-suffix`, with the base cut short where needed so the whole slug stays within the slug limit. */
function withSuffix(base: string, suffix: number): string {
  const ending = `-${suffix}`;
  return `${base.slice(0, PROFILE_LIMITS.authorSlugChars - ending.length).replace(/-+$/, "")}${ending}`;
}

/**
 * Every person's author page address. A saved slug is kept as it is; someone who has not saved one
 * gets one from their name, made unique against every saved slug and against the people who joined
 * before them, so the result is the same however often it is worked out.
 */
export function authorSlugs(rows: readonly Pick<ProfileRow, "id" | "name" | "author_slug" | "created_at">[]): Map<string, string> {
  const slugs = new Map<string, string>();
  const taken = new Set(rows.flatMap((row) => (row.author_slug ? [row.author_slug] : [])));
  for (const row of [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
    if (row.author_slug) {
      slugs.set(row.id, row.author_slug);
      continue;
    }
    const base = row.name.trim() ? slugify(row.name, PROFILE_LIMITS.authorSlugChars) : FALLBACK_SLUG;
    let candidate = base;
    for (let suffix = 2; taken.has(candidate); suffix++) candidate = withSuffix(base, suffix);
    taken.add(candidate);
    slugs.set(row.id, candidate);
  }
  return slugs;
}

// Only legacy users without a slug need the collision algorithm. Page
// identity columns and check reserved slugs in batches via the unique index.
export async function publicSlugs(db: D1Database) {
  const generated = new Map<string,string>();
  const used = new Set<string>();
  let cursor = "", created = "";
  for (;;) {
    const page = await db.prepare(`SELECT id,name,created_at FROM users
        WHERE author_slug IS NULL AND (created_at,id)>(?,?) ORDER BY created_at,id LIMIT 128`)
      .bind(created,cursor).all<{id:string;name:string;created_at:string}>();
    if (!page.results.length) break;
    const bases = page.results.map(row=>row.name.trim() ? slugify(row.name,PROFILE_LIMITS.authorSlugChars) : FALLBACK_SLUG);
    const {results} = await db.prepare("SELECT author_slug FROM users WHERE author_slug IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(bases)).all<{author_slug:string}>();
    for (const row of results) used.add(row.author_slug);
    for (const [i,row] of page.results.entries()) {
      const base = bases[i]!;
      let candidate = base;
      for (let suffix = 2; used.has(candidate); suffix++) {
        candidate = withSuffix(base,suffix);
        if (!used.has(candidate) && await db.prepare("SELECT 1 FROM users WHERE author_slug=?").bind(candidate).first()) used.add(candidate);
      }
      generated.set(row.id,candidate);
      used.add(candidate);
      cursor = row.id;
      created = row.created_at;
    }
    if (page.results.length<128) break;
  }
  return generated;
}

/** Social handles from the stored JSON, keeping only known networks with text. */
export function parseSocial(json: string): SocialHandles {
  let stored: unknown;
  try {
    stored = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof stored !== "object" || stored === null) return {};
  const handles: SocialHandles = {};
  for (const network of SOCIAL_NETWORKS) {
    const value = (stored as Record<string, unknown>)[network];
    if (typeof value === "string" && value) handles[network] = value;
  }
  return handles;
}

export const storedProfile = (row: ProfileRow, slug: string): StoredProfile => ({
  name: row.name,
  bio: row.bio,
  website: row.website,
  social: parseSocial(row.social_json),
  slug,
  showBox: row.author_box === 1,
  photoMediaId: row.photo_media_id,
});

/** Why an author page address cannot be used, or null when its shape is fine. Uniqueness is checked against the database. */
export function authorSlugProblem(slug: string): string | null {
  if (!slug) return "Give your author page an address.";
  if (slug.length > PROFILE_LIMITS.authorSlugChars) return `Keep the address to ${PROFILE_LIMITS.authorSlugChars} characters.`;
  return isValidSlug(slug) ? null : "Use lowercase letters, numbers and single hyphens.";
}

/** The website as it may be linked from a public page: http or https only. Null when it is neither. */
export function websiteUrl(value: string): string | null {
  const url = safeUrl(value);
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/** A photo works for a profile when it is an image that is square and big enough. One pixel either way still counts as square. */
export const photoFits = (media: { mime: string; width: number | null; height: number | null }): boolean =>
  media.mime.startsWith("image/") && (media.width ?? 0) >= PROFILE_LIMITS.photoMinPixels && (media.height ?? 0) >= PROFILE_LIMITS.photoMinPixels && Math.abs((media.width ?? 0) - (media.height ?? 0)) <= 1;
