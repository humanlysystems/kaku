// Media clean-up run by the cron: files trashed for 30 days and still unused are deleted, and once a
// day R2 files under media/ that are older than a day and have no row are removed. Those come from
// an upload whose row failed after the file was written.

import { DAY_MS, KEEP, MEDIA_LIMITS } from "../config";
import { isoBefore } from "../lib/time";
import { originalKey, purgeMedia, variantKey } from "./store";

const PURGE_BATCH = 50;
const LIST_PAGE = 1000;
const MAX_PAGES_PER_RUN = 10;

export async function purgeExpiredTrash(env: Env): Promise<void> {
  const cutoff = isoBefore(KEEP.trashDays * DAY_MS);
  const { results } = await env.DB.prepare(
    "SELECT id, r2_key, variants_json FROM media WHERE trashed_at < ? AND NOT EXISTS (SELECT 1 FROM media_refs WHERE media_id = media.id) LIMIT ?",
  )
    .bind(cutoff, PURGE_BATCH)
    .all<{ id: string; r2_key: string; variants_json: string }>();
  for (const row of results) {
    // A failed object delete puts its row back (purgeMedia); the rest of the batch and of the cron run go on.
    await purgeMedia(env, row, cutoff).catch((error: unknown) => console.error(JSON.stringify({ event: "media_purge_failed", media: row.id, error: error instanceof Error ? error.message : "unknown" })));
  }
}

/** The original key a stored object belongs to, so a sized copy is matched with its row. */
const stemOf = (key: string): string => key.replace(/-(\d+)\.webp$/, "").replace(/\.[a-z0-9]+$/, "");

/**
 * Where the last sweep stopped. Each run reads at most MAX_PAGES_PER_RUN pages, so a large bucket is
 * swept over several runs, and every object is reached in turn rather than only the first pages.
 */
const SWEEP_POSITION_KEY = "sweep/media-position";

export async function removeOrphanFiles(env: Env, now: number = Date.now()): Promise<number> {
  const saved = await env.MEDIA.get(SWEEP_POSITION_KEY);
  const startAfter = saved ? (await saved.text()) || undefined : undefined;
  let cursor: string | undefined;
  let removed = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const listing = await env.MEDIA.list({ prefix: "media/", limit: LIST_PAGE, ...(cursor ? { cursor } : { startAfter }) });
    const old = listing.objects.filter((object) => object.uploaded.getTime() < now - DAY_MS);
    if (old.length > 0) {
      // A sized copy (`photo-x-600.webp`) sorts before its original (`photo-x.png`), so both ends of
      // the range are taken from stems: the page's rows then include the original of every listed
      // copy, even when the page ends on a copy and the original sits on the next page.
      const low = stemOf(old[0]!.key);
      const high = `${stemOf(old[old.length - 1]!.key)}\uffff`;
      const { results } = await env.DB.prepare("SELECT r2_key FROM media WHERE r2_key >= ? AND r2_key <= ?").bind(low, high).all<{ r2_key: string }>();
      const known = new Set(results.flatMap((row) => [row.r2_key, originalKey(row.r2_key), ...MEDIA_LIMITS.variantWidths.map((width) => variantKey(row.r2_key, width))]));
      const orphans = old.map((object) => object.key).filter((key) => !known.has(key));
      if (orphans.length > 0) await env.MEDIA.delete(orphans);
      removed += orphans.length;
    }
    // Saved after every page, so a run that fails part-way resumes after the last page it finished.
    // The end of the bucket starts the next run from the top again.
    const lastKey = listing.objects.at(-1)?.key;
    await env.MEDIA.put(SWEEP_POSITION_KEY, listing.truncated && lastKey ? lastKey : "");
    if (!listing.truncated) break;
    cursor = listing.cursor;
  }
  return removed;
}
