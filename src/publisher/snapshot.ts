// Immutable content shared by any number of designs. A route names only the entries
// it shows. Sorted, size-limited packs let a cold reader find them by binary search.
import { adjacent, catalogOf, changeFor } from "./catalog";
import type { Reader } from "./blocks";
import { projectIconId } from "../content/entries";
import { parseFields } from "../render/entry-fields";
import { homeShowsOf } from "../db/settings";
import { hash32 } from "../lib/hash32";
import { sha256Hex } from "../lib/crypto";
import type { BuildInput } from "../render/input";
import type { CollectionFacts, PageDesign, PageWindow, PlannedSite } from "../render/site";
import type { VideoServices } from "../render/videos";
import type { BuildSource, ObjectStore } from "./draw";
import type { DrawnMemory } from "./drawn";
import type { ListedObject } from "./version";

export const presentation = ({ settings, menus, fonts, uploadedThemeScripts, appliedSeq, builtAt }: BuildInput) =>
  ({ settings, menus, fonts, uploadedThemeScripts, appliedSeq, builtAt });

export interface Design extends PageDesign {
  input: ReturnType<typeof presentation>;
  assets: Record<string, ListedObject>;
  directory?: string;
  changes?: import('./catalog').Catalog;
}

export interface ContentContext {
  shared: BuildInput;
  facts: CollectionFacts;
  videos: VideoServices;
  moved: Record<string, string>;
  aliases?: Record<string, string[]>;
}
export interface Pack {
  entries: BuildInput["entries"];
  comments: BuildInput["comments"];
  media: BuildInput["media"];
  authors: BuildInput["authors"];
}

export interface ContentIndex {
  context: string;
  catalog?: import('./catalog').Catalog;
  parts: { first: string; key: string }[];
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const JSON_TYPE = "application/json";

export async function snapshot(source: BuildSource, plan: PlannedSite, videos: VideoServices, memory: DrawnMemory, objects: ObjectStore, check: () => void, over: () => boolean): Promise<ContentIndex | null> {
  const { input } = source;
  const { entries, media, comments, authors, redirects, customRedirects, ...header } = input;
  const siteMedia: BuildInput["media"] = {};
  for (const id of [input.settings.general.iconMediaId, input.settings.seo.shareImageMediaId]) {
    if (id && Object.hasOwn(media, id)) siteMedia[id] = media[id]!;
  }
  const shared: BuildInput = { ...header, entries: [], media: siteMedia, redirects: [] };
  const groups: BuildInput["entries"][] = [];
  let chars = 0;
  let group: BuildInput["entries"] = [];
  for (const entry of [...entries].sort((a, b) => a.entryId < b.entryId ? -1 : 1)) {
    const n = source.sizeOf(entry.publicationId);
    // A natural boundary keeps a new article from shifting all subsequent packs.
    if (group.length && (chars + n > 128_000 || group.length >= 96 || hash32(entry.entryId) % 48 === 0)) {
      groups.push(group);
      group = [];
      chars = 0;
    }
    group.push(entry);
    chars += n;
  }
  if (group.length) groups.push(group);
  const byEntry = new Map<string, NonNullable<Pack["comments"]>>();
  for (const comment of comments ?? []) {
    const list = byEntry.get(comment.entryId) ?? [];
    list.push(comment);
    byEntry.set(comment.entryId, list);
  }
  const byUrl = new Map(Object.values(media).map((item) => [item.url, item]));
  const parts: ContentIndex["parts"] = [];
  let wrote = false;
  for (const rows of groups) {
    const images: Pack["media"] = {};
    const profiles: NonNullable<Pack["authors"]> = {};
    const include = (id?: string | null) => { if (id && Object.hasOwn(media, id)) images[id] = media[id]!; };
    for (const row of rows) {
      include(row.cover_media_id);
      const author = row.author_id && authors?.[row.author_id];
      if (author && row.author_id) {
        profiles[row.author_id] = author;
        include(author.photoMediaId);
      }
      for (const url of memory.factsOf(row.publicationId)?.photos ?? []) include(byUrl.get(url)?.id);
      if (row.type === "project") {
        include(projectIconId(row.fields_json));
        const images = (parseFields(row.fields_json).gallery as { images?: unknown })?.images;
        if (Array.isArray(images)) for (const photo of images) include(byUrl.get(photo?.src)?.id);
      }
    }
    const pack: Pack = { entries: rows, media: images, authors: profiles, comments: rows.flatMap((row) => byEntry.get(row.entryId) ?? []) };
    // Public copies are immutable. Their non-enumerable bodies need reading only on a miss.
    const fingerprint = "pack:1:" + await sha256Hex(bytes(pack));
    let key = memory.keyOf(fingerprint, () => "");
    if (!key) {
      if (wrote && over()) return null;
      await source.read(rows.map((e) => e.publicationId));
      pack.entries = rows.map((entry) => ({ ...entry, body_json: entry.body_json }));
      key = await objects.put(bytes(pack), JSON_TYPE);
      source.release();
      check();
      memory.keepKey(fingerprint, key);
      wrote = true;
    }
    parts.push({ first: rows[0]!.entryId, key });
  }
  const facts = plan.collections();
  const paths = new Map(entries.map((row) => [row.entryId, row.path]));
  const taken = new Set(paths.values());
  const moved = Object.fromEntries(redirects.flatMap(({ from, entryId }) =>
    !taken.has(from) && paths.has(entryId) ? [[from, paths.get(entryId)!]] : []));
  const aliases: Record<string, string[]> = {};
  for (const { from, entryId } of redirects) (aliases[entryId] ??= []).push(from);
  const context = await objects.put(bytes({ shared, facts, videos, moved, aliases } satisfies ContentContext), JSON_TYPE);
  memory.keepKey("object:" + context, context);
  check();
  const catalog = await catalogOf(input, plan, async (rows) => {
    const key = await objects.put(bytes(rows), JSON_TYPE);
    memory.keepKey("object:" + key, key);
    check();
    return key;
  });
  return { context, parts, catalog };
}

export function partOf({ parts }: ContentIndex, id: string): string | undefined {
  let lo = 0, hi = parts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (parts[mid]!.first <= id) lo = mid + 1;
    else hi = mid;
  }
  return parts[lo - 1]?.key;
}

export async function packsFor(index: ContentIndex, ids: Set<string>, read: Reader) {
  const packs: Pack[] = [];
  const keys = new Set<string>();
  const changed = new Set<string>();
  for (const id of ids) {
    const amendment = await changeFor(id, index, read);
    if (amendment) {
      changed.add(id);
      if (amendment.pack) packs.push(amendment.pack);
    } else {
      const key = partOf(index, id);
      if (key) keys.add(key);
    }
  }
  const list = [...keys];
  for (let at = 0; at < list.length; at += 6) {
    for (const part of await Promise.all(list.slice(at, at + 6).map((key) => read<Pack>(key)))) {
      packs.push({ ...part, entries: part.entries.filter((row) => ids.has(row.entryId) && !changed.has(row.entryId)),
        comments: part.comments?.filter((row) => ids.has(row.entryId) && !changed.has(row.entryId)) });
    }
  }
  return packs;
}

export async function pageInput(index: ContentIndex, design: { input: Partial<Design["input"]> }, path: string, window: PageWindow,
  read: <T extends object>(key: string) => Promise<T>) {
  const { shared, facts, videos, moved = {} } = await read<ContentContext>(index.context);
  const input: BuildInput = { ...shared, ...design.input, entries: [], comments: [], authors: {}, media: { ...shared.media } };
  const follow = (link: BuildInput["menus"]["header"][number]): typeof link => ({
    ...link, url: Object.hasOwn(moved, link.url) ? moved[link.url]! : link.url, children: link.children.map(follow),
  });
  input.menus = { header: input.menus.header.map(follow), footer: input.menus.footer.map(follow) };
  const ids = new Set(window.ids);
  const add = (values: string[] = []) => values.forEach((id) => ids.add(id));
  if (window.section) add(facts.latest[window.section]);
  if (path === "/") {
    const reading = input.settings.reading;
    const home = homeShowsOf(reading);
    if (home.kind === "latest") add(facts.home[home.section]);
    if (home.kind === "page") ids.add(home.entryId);
    const useBlocks = home.kind !== "latest" || !facts.home[home.section];
    for (const block of useBlocks ? reading.home : []) {
      if (block.kind === "page") ids.add(block.entryId);
      if (block.kind === "notes") add(facts.home["/notes"]?.slice(0, block.count));
      if (block.kind === "latest") add(facts.home[block.section]?.slice(0, block.count));
      if (block.kind === "projects") add(facts.home[block.section]);
    }
  }
  if (index.catalog?.updated && window.editableId && window.section) {
    const own = await packsFor(index, new Set([window.editableId]), read);
    const entry = own.flatMap((pack) => pack.entries).find((e) => e.entryId === window.editableId);
    if (entry) add(await adjacent(index.catalog, entry, read));
  }
  const entries = new Map<string, BuildInput["entries"][number]>();
  for (const pack of await packsFor(index, ids, read)) {
    for (const row of pack.entries) if (ids.has(row.entryId)) entries.set(row.entryId, row);
    Object.assign(input.media, pack.media);
    Object.assign(input.authors!, pack.authors);
    for (const comment of pack.comments ?? []) if (ids.has(comment.entryId)) input.comments!.push(comment);
  }
  input.entries = [...ids].flatMap((id) => entries.get(id) ?? []);
  return { input, facts, videos };
}
