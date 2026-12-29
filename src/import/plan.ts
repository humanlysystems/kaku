// What the preview shows (ImportPreview mockup) and the choices the owner makes there. The counts
// are worked out once, on upload; the choices are checked on the server at Start import against the
// file's own categories and authors, the site's sections and its people.

import type { Section } from "../db/settings";
import { slugify } from "../lib/paths";
import type { PreparedExport } from "./model";
import type { MayBeHere, NewItems } from "./repeats";

export interface ImportFound {
  fileName: string;
  fileBytes: number;
  fileLabel: string;
  oldOrigin: string | null;
  posts: { published: number; drafts: number };
  pages: { published: number; drafts: number };
  tags: number;
  /** Each category with the posts whose first category it is; "" holds the posts with none. */
  categories: { name: string; posts: number }[];
  authors: { key: string; name: string; login: string; posts: number; pages: number }[];
  /** Distinct image addresses in the bodies, the bytes the file states for them, and where most live. */
  images: { count: number; bytes: number | null; place: string | null };
  comments: number;
  /** Published items of types Kaku does not import, with up to SKIPPED_TITLES titles each for the done screen. */
  skipped: { type: string; count: number; titles: { title: string; date: string }[]; comments?: number }[];
  /** Posts and pages an earlier import added, which this one leaves as they are (repeats.ts). */
  alreadyHere: { count: number; titles: string[] };
  /** Items that may be here from an import made before items kept their identity. Missing on uploads from before this list. */
  mayBeHere?: MayBeHere[];
  /** Titles of those the owner left out at Start import (withoutLeftOut). */
  leftOut?: string[];
  /** One old address and where it leads, for the Old addresses panel. */
  example: { from: string; to: string } | null;
}

export interface ImportChoices {
  /** Section path, or "new:<category name>", by category name ("" for posts with none). */
  sections: Record<string, string>;
  /** Kaku user id by author key. */
  authors: Record<string, string>;
  copyImages: boolean;
  importComments: boolean;
  status: "keep" | "drafts";
  /** Items of `mayBeHere` the owner does not want again, by seq. Missing on imports started before the question was asked. */
  leaveOut?: number[];
}

/** What was found without what the owner left out, so the running and finished import count only what was asked for. */
export function withoutLeftOut(found: ImportFound, choices: ImportChoices | null): ImportFound {
  const left = (found.mayBeHere ?? []).filter(({ seq }) => choices?.leaveOut?.includes(seq));
  if (left.length === 0) return found;
  const count = (kind: "post" | "page", status: "published" | "draft") => left.filter((item) => item.kind === kind && item.status === status).length;
  return {
    ...found,
    posts: { published: found.posts.published - count("post", "published"), drafts: found.posts.drafts - count("post", "draft") },
    pages: { published: found.pages.published - count("page", "published"), drafts: found.pages.drafts - count("page", "draft") },
    comments: found.comments - left.reduce((sum, item) => sum + item.comments, 0),
    leftOut: left.map((item) => item.title),
  };
}

export const NEW_SECTION = "new:";

/** Titles kept per skipped type; the rest are counted. */
const SKIPPED_TITLES = 50;

/** The first category of a post, which picks its section; "" when it has none. */
export const firstCategory = (categories: readonly string[]): string => categories[0] ?? "";

/** The folder most images live in, such as oldsite.example/wp-content/uploads, for the preview. */
function commonPlace(addresses: readonly string[]): string | null {
  const places = new Map<string, number>();
  for (const address of addresses) {
    const url = URL.parse(address);
    if (!url || !url.protocol.startsWith("http")) continue;
    const folder = url.pathname.split("/").slice(1, 3).join("/");
    const place = `${url.host}${folder ? `/${folder}` : ""}`;
    places.set(place, (places.get(place) ?? 0) + 1);
  }
  return [...places].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
}

export function foundIn(prepared: Omit<PreparedExport, "packedImages">, file: { name: string; bytes: number; label: string }, { alreadyHere, mayBeHere }: Pick<NewItems, "alreadyHere" | "mayBeHere"> = { alreadyHere: [], mayBeHere: [] }): ImportFound {
  const count = (kind: "post" | "page", status: "published" | "draft") => prepared.items.filter((item) => item.kind === kind && item.status === status).length;
  const posts = prepared.items.filter((item) => item.kind === "post");
  const categories = new Map<string, number>();
  for (const post of posts) categories.set(firstCategory(post.categories), (categories.get(firstCategory(post.categories)) ?? 0) + 1);
  const tags = new Set(posts.flatMap((post) => [...post.tags, ...post.categories.slice(1)].map((tag) => tag.toLowerCase())));
  const images = [...new Set(prepared.items.flatMap((item) => item.images))];
  const knownBytes = images.map((image) => prepared.imageBytes[image]).filter((bytes): bytes is number => typeof bytes === "number");
  const withPath = prepared.items.find((item) => item.oldPaths[0]);
  return {
    fileName: file.name,
    fileBytes: file.bytes,
    fileLabel: file.label,
    oldOrigin: prepared.oldOrigin,
    posts: { published: count("post", "published"), drafts: count("post", "draft") },
    pages: { published: count("page", "published"), drafts: count("page", "draft") },
    tags: tags.size,
    categories: [...categories].map(([name, total]) => ({ name, posts: total })).sort((left, right) => right.posts - left.posts || left.name.localeCompare(right.name)),
    authors: prepared.authors.map((author) => ({ ...author, posts: posts.filter((item) => item.authorKey === author.key).length, pages: prepared.items.filter((item) => item.kind === "page" && item.authorKey === author.key).length })),
    images: { count: images.length, bytes: knownBytes.length > 0 ? knownBytes.reduce((sum, bytes) => sum + bytes, 0) : null, place: commonPlace(images) },
    // Comments on skipped items count as found, so the done screen can say why they were not imported.
    comments: posts.reduce((sum, post) => sum + post.comments.length, 0) + prepared.skipped.reduce((sum, group) => sum + (group.comments ?? 0), 0),
    skipped: prepared.skipped.map((group) => ({ type: group.type, count: group.titles.length, titles: group.titles.slice(0, SKIPPED_TITLES), comments: group.comments ?? 0 })),
    alreadyHere: { count: alreadyHere.length, titles: alreadyHere.slice(0, SKIPPED_TITLES) },
    mayBeHere,
    example: withPath ? { from: withPath.oldPaths[0]!, to: `/${withPath.slug}` } : null,
  };
}

/** Sections a category may go to: the site's post sections, then a new one per category without a match. */
export function sectionOptions(found: ImportFound, sections: readonly Section[]): { value: string; label: string }[] {
  const postSections = sections.filter((section) => section.type === "post");
  const named = new Set(postSections.map((section) => section.name.toLowerCase()));
  const fresh = found.categories.filter((category) => category.name && !named.has(category.name.toLowerCase())).map((category) => ({ value: `${NEW_SECTION}${category.name}`, label: `New section: ${category.name}` }));
  return [...postSections.map((section) => ({ value: section.path, label: section.name })), ...fresh];
}

/** The section each category starts on: the one with its name, else the first post section. */
export function defaultSections(found: ImportFound, sections: readonly Section[]): Record<string, string> {
  const postSections = sections.filter((section) => section.type === "post");
  return Object.fromEntries(found.categories.map((category) => [category.name, postSections.find((section) => section.name.toLowerCase() === category.name.toLowerCase())?.path ?? postSections[0]?.path ?? `${NEW_SECTION}${category.name}`]));
}

/** The path a new section named `name` tries first, such as /my-cat for "My Cat"; later tries add -2, -3 and on. */
export const sectionBasePath = (name: string): string => `/${slugify(name, 60) || "section"}`;

/** A free path for a new section named `name`, avoiding `taken`. */
export function newSectionPath(name: string, taken: (path: string) => boolean): string {
  const base = sectionBasePath(name);
  for (let suffix = 1; suffix < 100; suffix++) {
    const path = suffix === 1 ? base : `${base}-${suffix}`;
    if (!taken(path)) return path;
  }
  return `${base}-${Date.now()}`;
}
