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
}

/**
 * Takes out the items an earlier import added and names them. An entry in the trash or deleted for
 * good does not count as here, so deleting it is how an owner imports it again. Items imported before
 * identities were stored are recognised by title and original date.
 */
export async function withoutEarlierImports(db: D1Database, parsed: ParsedExport): Promise<NewItems> {
  const refs = await Promise.all(parsed.items.map((item) => sourceRef(parsed, item)));
  const wanted = JSON.stringify(parsed.items.map((item, index) => ({ index, ref: refs[index], kind: item.kind, title: item.title || "(untitled)", date: item.date })));
  const { results } = await db
    .prepare(
      `WITH wanted AS (SELECT value ->> 'index' AS at, value ->> 'ref' AS ref, value ->> 'kind' AS kind, value ->> 'title' AS title, value ->> 'date' AS date FROM json_each(?))
       SELECT w.at, e.public_path AS path FROM wanted w JOIN import_items i ON i.source_ref = w.ref JOIN entries e ON e.id = i.entry_id WHERE i.added = 1 AND e.deleted_at IS NULL
       UNION
       SELECT w.at, e.public_path AS path FROM wanted w JOIN import_items i ON i.kind = w.kind AND i.title = w.title JOIN entries e ON e.id = i.entry_id
       WHERE i.source_ref IS NULL AND i.added = 1 AND e.deleted_at IS NULL AND e.published_at = w.date`,
    )
    .bind(wanted)
    .all<{ at: number; path: string }>();
  const here = new Map(results.map((row) => [Number(row.at), row.path]));
  if (here.size === 0) return { parsed, refs, alreadyHere: [] };
  const items = parsed.items.filter((_, index) => !here.has(index));
  const menu = parsed.menu?.map((link) => relinked(link, parsed.items, items, here));
  return { parsed: { ...parsed, items, ...(menu ? { menu } : {}) }, refs: refs.filter((_, index) => !here.has(index)), alreadyHere: parsed.items.filter((_, index) => here.has(index)).map((item) => item.title) };
}
