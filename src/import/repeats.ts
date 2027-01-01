// Importing the same export twice, or a newer one from the same site: what an earlier import added is left
// out, as WordPress's importer does, so nothing is on the site twice and edits made here since are kept.

import { sha256Hex } from "../lib/crypto";
import type { ImportedItem, ImportedMenuLink, ParsedExport } from "./model";

/** An item's identity across export files: the service, the old site's host and the id the service gave it. */
const sourceRef = ({ source, oldOrigin }: ParsedExport, item: ImportedItem): Promise<string> =>
  // The host without its scheme, as a site that moved to https is still the same site.
  sha256Hex(JSON.stringify([source, oldOrigin ? new URL(oldOrigin).host : null, item.kind, item.key]));

/** The old menu names items by their place in the list: a link to one that is here already opens its address here. */
function relinked(link: ImportedMenuLink, before: ImportedItem[], after: ImportedItem[], here: ReadonlyMap<number, string>): ImportedMenuLink {
  const children = link.children.map((child) => relinked(child, before, after, here));
  if (link.itemSeq === null) return { ...link, children };
  const path = here.get(link.itemSeq);
  return path === undefined ? { ...link, itemSeq: after.indexOf(before[link.itemSeq]!), children } : { ...link, itemSeq: null, url: path, children };
}

export interface NewItems {
  parsed: ParsedExport;
  /** The identity of each item left in `parsed`, in the same order. */
  refs: string[];
  /** Titles of the items left out. */
  alreadyHere: string[];
  /** Items left in `parsed` that may be here all the same: the owner decides about each (ImportPreview). */
  mayBeHere: MayBeHere[];
}

/** An item with the title of something an earlier import added, before items kept their identity. */
export interface MayBeHere {
  /** The item's place in `parsed`. */
  seq: number;
  kind: "post" | "page";
  title: string;
  status: "published" | "draft";
  date: string;
  comments: number;
  /** What is on the site, as it is called now. */
  here: { entryId: string; title: string; isDraft: boolean; importedAt: string };
}

/**
 * Finds the items a title is the only sign for, such as an old draft, which kept no date from its file. Two
 * different posts can share a title, so none is left out here. What an earlier import added under an identity is
 * told apart by that, and `recognised` entries are other items of this file.
 */
async function sameTitles(db: D1Database, items: readonly ImportedItem[], recognised: readonly string[]): Promise<MayBeHere[]> {
  const wanted = JSON.stringify(items.flatMap((item, seq) => (item.title ? [{ seq, kind: item.kind, title: item.title }] : [])));
  const { results } = await db
    .prepare(
      `WITH wanted AS (SELECT value ->> 'seq' AS seq, value ->> 'kind' AS kind, value ->> 'title' AS title FROM json_each(?))
       SELECT w.seq, e.id, e.title, e.published_publication_id IS NULL AS is_draft, m.created_at
       FROM wanted w JOIN import_items i ON i.kind = w.kind AND i.title = w.title JOIN entries e ON e.id = i.entry_id JOIN imports m ON m.id = i.import_id
       WHERE i.source_ref IS NULL AND i.added = 1 AND e.deleted_at IS NULL AND e.id NOT IN (SELECT value FROM json_each(?))
       ORDER BY is_draft, m.created_at`,
    )
    .bind(wanted, JSON.stringify(recognised))
    .all<{ seq: number; id: string; title: string; is_draft: number; created_at: string }>();
  // One entry stands for all with the title: a draft before a published one, then the latest.
  const last = new Map(results.map((row) => [Number(row.seq), row]));
  return items.flatMap((item, seq) => {
    const row = last.get(seq);
    if (!row) return [];
    const { kind, title, status, date } = item;
    return [
      {
        seq,
        kind,
        title,
        status,
        date,
        comments: kind === "post" ? item.comments.length : 0,
        here: { entryId: row.id, title: row.title, isDraft: row.is_draft === 1, importedAt: row.created_at },
      },
    ];
  });
}

/**
 * Takes out the items an earlier import added and names them. An entry in the trash or deleted for
 * good does not count as here, so deleting it is how an owner imports it again. Items imported before
 * identities were stored are recognised by title and original date.
 */
export async function withoutEarlierImports(db: D1Database, parsed: ParsedExport): Promise<NewItems> {
  const refs: string[] = [];
  for (let i = 0; i < parsed.items.length; i += 32) {
    refs.push(...(await Promise.all(parsed.items.slice(i, i + 32).map((item) => sourceRef(parsed, item)))));
  }
  const results: { at: number; id: string; path: string }[] = [];
  for (let start = 0; start < parsed.items.length; start += 64) {
    const wanted = JSON.stringify(
      parsed.items
        .slice(start, start + 64)
        .map((item, index) => ({ index: start + index, ref: refs[start + index], kind: item.kind, title: item.title || "(untitled)", date: item.date })),
    );
    const batch = await db
      .prepare(
        `WITH wanted AS (SELECT value ->> 'index' AS at, value ->> 'ref' AS ref, value ->> 'kind' AS kind, value ->> 'title' AS title, value ->> 'date' AS date FROM json_each(?))
       SELECT w.at, e.id, e.public_path AS path FROM wanted w JOIN import_items i ON i.source_ref = w.ref JOIN entries e ON e.id = i.entry_id WHERE i.added = 1 AND e.deleted_at IS NULL
       UNION
       SELECT w.at, e.id, e.public_path AS path FROM wanted w JOIN import_items i ON i.kind = w.kind AND i.title = w.title JOIN entries e ON e.id = i.entry_id
       WHERE i.source_ref IS NULL AND i.added = 1 AND e.deleted_at IS NULL AND e.published_at = w.date`,
      )
      .bind(wanted)
      .all<{ at: number; id: string; path: string }>();
    results.push(...batch.results);
  }
  const here = new Map(results.map((row) => [Number(row.at), row.path]));
  if (here.size === 0) return { parsed, refs, alreadyHere: [], mayBeHere: await sameTitles(db, parsed.items, []) };
  const items = parsed.items.filter((_, index) => !here.has(index));
  const menu = parsed.menu?.map((link) => relinked(link, parsed.items, items, here));
  return {
    parsed: { ...parsed, items, ...(menu ? { menu } : {}) },
    refs: refs.filter((_, index) => !here.has(index)),
    alreadyHere: parsed.items.filter((_, index) => here.has(index)).map((item) => item.title),
    mayBeHere: await sameTitles(
      db,
      items,
      results.map((row) => row.id),
    ),
  };
}
