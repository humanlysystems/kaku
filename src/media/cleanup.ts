// Media clean-up run by the cron: files trashed for 30 days and still unused are deleted, and once a
// day R2 files under media/ that are older than a day and have no row are removed. Those come from
// an upload whose row failed after the file was written.

import { DAY_MS, KEEP, MEDIA_LIMITS } from "../config";
import { isoBefore } from "../lib/time";
import { purgeMedia, variantKey } from "./store";

const PURGE_BATCH = 50;
const LIST_PAGE = 1000;
const MAX_PAGES_PER_RUN = 10;

export async function purgeExpiredTrash(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id, r2_key, variants_json FROM media WHERE trashed_at < ? AND NOT EXISTS (SELECT 1 FROM media_refs WHERE media_id = media.id) LIMIT ?",
  )
    .bind(isoBefore(KEEP.trashDays * DAY_MS), PURGE_BATCH)
    .all<{ id: string; r2_key: string; variants_json: string }>();
  for (const row of results) await purgeMedia(env, row);
}

/** The original key a stored object belongs to, so a sized copy is matched with its row. */
const stemOf = (key: string): string => key.replace(/-(\d+)\.webp$/, "").replace(/\.[a-z0-9]+$/, "");

export async function removeOrphanFiles(env: Env, now: number = Date.now()): Promise<number> {
  let cursor: string | undefined;
  let removed = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const listing = await env.MEDIA.list({ prefix: "media/", limit: LIST_PAGE, cursor });
    const old = listing.objects.filter((object) => object.uploaded.getTime() < now - DAY_MS);
    if (old.length > 0) {
      // Sized copies sort right after their original, so the rows for this page fall in one key range.
      const low = stemOf(old[0]!.key);
      const high = `${old[old.length - 1]!.key}\uffff`;
      const { results } = await env.DB.prepare("SELECT r2_key FROM media WHERE r2_key >= ? AND r2_key <= ?").bind(low, high).all<{ r2_key: string }>();
      const known = new Set(results.flatMap((row) => [row.r2_key, ...MEDIA_LIMITS.variantWidths.map((width) => variantKey(row.r2_key, width))]));
      const orphans = old.map((object) => object.key).filter((key) => !known.has(key));
      if (orphans.length > 0) await env.MEDIA.delete(orphans);
      removed += orphans.length;
    }
    if (!listing.truncated) break;
    cursor = listing.cursor;
  }
  return removed;
}
