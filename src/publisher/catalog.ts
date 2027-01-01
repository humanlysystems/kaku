// Immutable release-local indexes. A list stores ordered IDs, not page numbers:
// inserting a new first item never rewrites page 2 through the end of an archive.
import { videosInStoredBody } from "../render/videos";
import { hasOwnPage, parseFields } from "../render/entry-fields";
import { SEARCH_LIMITS } from "../config";
import { DEFAULT_SETTINGS } from "../db/settings";
import { dateFormatter, renderData, type PageWindow } from "../render/site";
import type { BuildInput } from "../render/input";
import type { PublishedEntry, TermRef } from "../render/types";
import { searchIndexFile } from "../search/index";
import type { SearchIndexEntry } from "../search/tools";
import { getRow, rank, sizeOf, sliceRows, updateRows, type Reader, type Table, type Put } from "./blocks";
import type { ContentContext, ContentIndex, Design, Pack } from "./snapshot";
import type { ListedObject, ListedRedirect } from "./version";

type Copy = BuildInput["entries"][number];
interface Membership { id: string; section: string | null }
interface List { rows: Table; sections: Record<string, number> }
export interface Catalog {
  bulk?: boolean;
  indexed?: boolean;
  providers: { youtube: number; vimeo: number };
  lists: Record<string, List>;
  copies: Table;
  routes: Table;
  search: Table;
  // Only for the small original index. A changed path shadows this copy.
  original: Record<string, string | null>;
  updated?: string;
}
interface Route { id?: string; redirect?: string }
export type Change = { pack: Pack | null; oldPath?: string };
export interface SearchChange { value: SearchIndexEntry; date: string }
export const emptyCatalog = (): Catalog => ({ providers: { youtube: 0, vimeo: 0 }, lists: {}, original: {}, copies: [], routes: [], search: [] });
export const catalogKeys = (catalog?: Catalog) => catalog ? [catalog.copies, catalog.routes, catalog.search, ...Object.values(catalog.lists).map((l) => l.rows)].flatMap((rows) => rows.map((r) => r.key)) : [];

const dated = (id: string, publishedAt: string) => String(999999999999999 - Date.parse(publishedAt)).padStart(16, "0") + "/" + id;
const latest = (name: string) => "latest:" + name;
export const top = (list: List | undefined, n: number, read: Reader) =>
  sliceRows<Membership>(list?.rows ?? [], 0, n, read).then((rows) => rows.map(([, item]) => item.id));

class ListEdits {
  private edits = new Map<string, Map<string, Membership | null>>();
  constructor(private catalog: Catalog) {}
  entry(entry: PublishedEntry, sign: 1 | -1) {
    const section = entry.section;
    const key = dated(entry.id, entry.publishedAt);
    const add = (path: string, order = key) => {
      const list = this.catalog.lists[path] ??= { rows: [], sections: {} };
      const edits = this.edits.get(path) ?? new Map<string, Membership | null>();
      edits.set(order, sign === 1 ? { id: entry.id, section } : null);
      this.edits.set(path, edits);
      if (section) {
        const n = (list.sections[section] ?? 0) + sign;
        if (n > 0) list.sections[section] = n;
        else delete list.sections[section];
      }
    };
    if (entry.type === "post" || entry.type === "note") add("feed");
    if (entry.type === "note") add(latest("/notes"));
    if (entry.type === "project" && section) add(latest(section));
    if (entry.type === "post" && section) {
      add(section, (entry.pinned ? "0" : "1") + key);
      add(latest(section));
      if (entry.authorProfile) add(entry.authorProfile.path);
    }
    if (entry.type !== "page") for (const tag of entry.tags) if (tag.path) add(tag.path);
  }
  async write(read: Reader, put: Put) {
    const pending = [...this.edits];
    for (let i = 0; i < pending.length; i += 5) {
      await Promise.all(pending.slice(i, i + 5).map(async ([path, edits]) => {
        const list = this.catalog.lists[path]!;
        list.rows = await updateRows(list.rows, edits, read, put);
      }));
    }
  }
}

export async function catalogOf(input: BuildInput, plan: import("../render/site").PlannedSite, put: Put) {
  const catalog = emptyCatalog();
  const edits = new ListEdits(catalog);
  for (const entry of renderData(input).entries) {
    edits.entry(entry, 1);
    catalog.original[entry.path] = entry.type === "post" || entry.type === "note" ? entry.publishedAt : "";
  }
  for (const entry of input.entries) {
    if (!hasOwnPage({ type: entry.type, fields: parseFields(entry.fields_json) })) continue;
    const services = plan.texts.factsOf(entry).videos;
    for (const key of ["youtube", "vimeo"] as const) if (services[key]) catalog.providers[key]++;
  }
  await edits.write(async () => { throw new Error("Unexpected read building a new index"); }, put);
  return catalog;
}

export async function changeFor(id: string, index: ContentIndex, read: Reader) {
  return index.catalog && getRow<Change>(index.catalog.copies, id, read);
}

export async function updateCatalog(index: ContentIndex, previous: BuildInput, next: BuildInput, ids: string[], read: Reader, put: Put) {
  const catalog = structuredClone(index.catalog!);
  const context = structuredClone(await read<ContentContext>(index.context));
  const { facts } = context;
  const before = renderData(previous);
  const after = renderData(next);
  const edits = new ListEdits(catalog);
  const tags = new Map(facts.tags.map((tag) => [tag.slug, tag]));
  const words = new Map<string, SearchChange | null>();
  const copies = new Map<string, Change>();
  const routes = new Map<string, Route>();
  const search = next.settings.reading.search ?? DEFAULT_SETTINGS.reading.search;
  const updateTag = (tag: TermRef, delta: number) => {
    const count = (tags.get(tag.slug)?.count ?? 0) + delta;
    if (!count) tags.delete(tag.slug);
    else tags.set(tag.slug, { ...tag, count });
  };
  for (const entry of before.entries) {
    edits.entry(entry, -1);
    for (const tag of entry.tags) updateTag(tag, -1);
    routes.set(entry.path, {});
    if (Object.hasOwn(catalog.original, entry.path)) catalog.original[entry.path] = null;
    words.set(dated(entry.id, entry.publishedAt), null);
  }
  for (const entry of after.entries) {
    edits.entry(entry, 1);
    for (const tag of entry.tags) updateTag(tag, 1);
    routes.set(entry.path, { id: entry.id });
  }
  if (after.site.search) {
    for (const piece of searchIndexFile(after.entries, after.sections, search, dateFormatter(after.site)).pieces) {
      words.set(dated(piece.entry.id, piece.entry.publishedAt), { value: JSON.parse(piece.draw()), date: piece.entry.publishedAt });
    }
  }
  const comments = new Map<string, NonNullable<Pack["comments"]>>();
  for (const row of next.comments ?? []) {
    const list = comments.get(row.entryId) ?? [];
    list.push(row);
    comments.set(row.entryId, list);
  }
  const images = new Map(Object.values(next.media).map((item) => [item.url, item]));
  const entries = new Map(next.entries.map((row) => [row.entryId, row]));
  for (const id of ids) {
    const current = entries.get(id);
    const old = previous.entries.find((row) => row.entryId === id);
    const media: Pack["media"] = {};
    const authors: NonNullable<Pack["authors"]> = {};
    if (current?.author_id && next.authors?.[current.author_id]) authors[current.author_id] = next.authors[current.author_id]!;
    for (const key of [current?.cover_media_id, current?.author_id && authors[current.author_id]?.photoMediaId]) {
      if (key && next.media[key]) media[key] = next.media[key]!;
    }
    if (current) for (const url of after.texts.factsOf(current).photos) {
      const item = images.get(url);
      if (item) media[item.id] = item;
    }
    const pack = current ? { entries: [current], authors, media, comments: comments.get(id) } : null;
    copies.set(id, { pack, oldPath: old?.path });
    const aliases = context.aliases ??= {};
    for (const path of aliases[id] ?? []) {
      delete context.moved[path];
      if (!routes.has(path)) routes.set(path, {});
    }
    aliases[id] = next.redirects.filter((r) => r.entryId === id).map((r) => r.from);
    for (const path of aliases[id]!) {
      if (current) context.moved[path] = current.path;
      if (!routes.get(path)?.id) routes.set(path, { redirect: id });
    }
    if (!aliases[id]?.length) delete aliases[id];
    if (current) delete context.moved[current.path];
  }
  for (const key of ["youtube", "vimeo"] as const) {
    for (const row of previous.entries) if (videosInStoredBody(row.body_json)[key]) catalog.providers[key]--;
    for (const row of next.entries) if (after.texts.factsOf(row).videos[key]) catalog.providers[key]++;
    const present = catalog.providers[key] > 0;
    if (context.videos[key] !== present) context.shared.videosChangedAt = next.builtAt;
    context.videos[key] = present;
  }
  [catalog.routes, catalog.copies, catalog.search] = await Promise.all([
    updateRows(catalog.routes, routes, read, put),
    updateRows(catalog.copies, copies, read, put, 256),
    updateRows(catalog.search, words, read, put),
    edits.write(read, put),
  ]);
  facts.tags = [...tags.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name));
  for (const section of next.settings.reading.sections) {
    if (section.type !== "post") continue;
    const path = section.path;
    facts.totals[path] = sizeOf(catalog.lists[path]?.rows ?? []);
    facts.home[path] = await top(catalog.lists[path], Math.max(20, section.perPage ?? next.settings.reading.postsPerPage), read);
    facts.latest[path] = await top(catalog.lists[latest(path)], Math.max(4, SEARCH_LIMITS.recentOnEmpty), read);
  }
  context.shared.heldTagSlugs = next.heldTagSlugs;
  catalog.updated = await put(context);
  return catalog;
}

const html = (page: PageWindow): ListedObject => ({ type: "text/html; charset=utf-8", key: "render", page });
type Hit = { object?: ListedObject; redirect?: ListedRedirect };
export async function lookup(catalog: Catalog, design: Design, path: string, original: Hit, read: Reader): Promise<Hit> {
  const { reading } = design.input.settings;
  const route = await getRow<Route>(catalog.routes, path, read);
  if (route?.redirect) {
    const to = (await getRow<Change>(catalog.copies, route.redirect, read))?.pack?.entries[0]?.path;
    return to && to !== path ? { redirect: { to, code: 301 } } : {};
  }
  if (route && !route.id) return {};
  const redirect = original.redirect;
  if (redirect) {
    const target = await getRow<Route>(catalog.routes, redirect.to, read);
    if (target && !target.redirect && !target.id) return {};
    if (target?.redirect) {
      const to = (await getRow<Change>(catalog.copies, target.redirect, read))?.pack?.entries[0]?.path;
      return to ? { redirect: { ...redirect, to } } : {};
    }
  }
  const parts = /^(.*)\/page\/([1-9]\d*)$/.exec(path);
  const base = parts?.[1] ?? path;
  const group = catalog.lists[base];
  if (group && !route?.id) {
    const section = reading.sections.find((s) => s.path === base);
    const perPage = section?.perPage ?? reading.postsPerPage;
    const total = sizeOf(group.rows);
    const pages = Math.max(1, Math.ceil(total / perPage));
    const page = Number(parts?.[2] ?? 1);
    if (page > pages || (parts && page === 1) || (!total && !section)) return {};
    const rows = await sliceRows<Membership>(group.rows, (page - 1) * perPage, perPage, read);
    const address = (n: number) => n === 1 ? base : base + "/page/" + n;
    const mainSection = Object.entries(group.sections).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return { object: html({ ids: rows.map(([, row]) => row.id), mainSection, list: { total, pagination: {
      page, pages, previous: page > 1 ? address(page - 1) : null, next: page < pages ? address(page + 1) : null,
    } } }) };
  }
  if (path === "/search" && original.object?.page && !route?.id) {
    const first = reading.sections.find((s) => s.type === "post");
    if (first) return { object: html({ ids: await top(catalog.lists[latest(first.path)], SEARCH_LIMITS.recentOnEmpty, read) }) };
  }
  const editableId = route?.id;
  if (!editableId) return original;
  const copy = (await getRow<Change>(catalog.copies, editableId, read))?.pack?.entries[0];
  return copy ? { object: html({ ids: [editableId], editableId, section: copy.section ?? undefined }) } : {};
}

export async function adjacent(catalog: Catalog, copy: Copy, read: Reader) {
  if (!copy.section || copy.type !== "post") return [];
  const table = catalog.lists[latest(copy.section)]?.rows ?? [];
  const index = await rank(table, dated(copy.entryId, copy.published_at), read);
  if (index < 0) throw new Error("Article absent from published collection");
  return (await sliceRows<Membership>(table, Math.max(0, index - 1), index === 0 ? 2 : 3, read)).map(([, row]) => row.id);
}
