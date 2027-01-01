// The address part of a tag or category. Most names spell their own ("Slow travel" is slow-travel),
// but a name in a script addresses do not use, or one like "C++", loses what tells it apart. Those
// get a short code from the whole name, so two of them never share a tag page.

import { hash32 } from "./hash32";
import { slugify, TAG_SLUG_CHARS } from "./paths";

export type TermKind = "category" | "tag";

/** The names stored under slugs made before codes existed, by slug. Those terms keep their address. */
export type SlugHolders = ReadonlyMap<string, string>;

const CODE_CHARS = 7;

/** One name however it is typed: letter case, spacing and Unicode form aside. */
const nameKey = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

const plainSlug = (name: string): string => slugify(name, TAG_SLUG_CHARS);

/** True when slugify had nothing to spell and gave its stand-in. */
const hasNoSlug = (name: string): boolean => plainSlug(name) === "untitled" && !/untitled/i.test(name);

/** True when the plain slug drops a letter or number, or the marks that tell C, C++ and C# apart. */
export function losesItsName(name: string): boolean {
  const spelled = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return hasNoSlug(name) || /[\p{L}\p{N}][+#]/u.test(spelled) || /[\p{L}\p{N}]/u.test(spelled.replace(/[a-z0-9]/gi, ""));
}

function codedSlug(kind: TermKind, name: string): string {
  const stem = hasNoSlug(name) ? kind : plainSlug(name).slice(0, TAG_SLUG_CHARS - CODE_CHARS - 1).replace(/-+$/, "");
  return `${stem}-${hash32(nameKey(name)).toString(36).padStart(CODE_CHARS, "0")}`;
}

/** A term's slug. `holders` are the stored names that could hold its plain slug (see isHolder). */
export function termSlug(kind: TermKind, name: string, holders: SlugHolders): string {
  const plain = plainSlug(name);
  const holder = holders.get(plain);
  if (holder !== undefined && losesItsName(holder)) return nameKey(holder) === nameKey(name) ? plain : codedSlug(kind, name);
  return losesItsName(name) ? codedSlug(kind, name) : plain;
}

/** True for a stored term that keeps a plain slug its name does not spell. */
export const isHolder = (term: { slug: string; name: string }): boolean => losesItsName(term.name) && plainSlug(term.name) === term.slug;

/** The stored terms that hold the plain slugs of these names. Holders are never added or removed, so a read before a save stays true. */
export async function slugHolders(db: D1Database, kind: TermKind, names: readonly string[]): Promise<SlugHolders> {
  if (names.length === 0) return new Map();
  const { results } = await db.prepare("SELECT slug, name FROM terms WHERE kind = ? AND slug IN (SELECT value FROM json_each(?))").bind(kind, JSON.stringify([...new Set([...new Set(names)].map(plainSlug))])).all<{ slug: string; name: string }>();
  return new Map(results.filter(isHolder).map((row) => [row.slug, row.name] as const));
}
