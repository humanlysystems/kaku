// Try again on the done screen copies images that failed the first time. An imported entry may have
// been edited, unpublished or published since, so the retry changes only image addresses: the working
// copy is saved with them (unpublished edits stay unpublished), and the published copy, where the
// entry is still published, becomes a new publication that differs from the live one in its images
// alone. publishNow is not used, since it publishes the working copy with whatever edits it holds.

import { type EntryRow } from "../content/entries";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { type Guard, recordOp } from "../publisher/ops";
import type { PublicationData } from "../render/input";
import { settleImages } from "./images";

/**
 * Publishes the entry's live copy again with its images settled against `copies`. Returns the job to
 * send, or null when the entry is not published or its live copy has no image to change. The entry's
 * version is left alone, so an editor open on it can still save.
 */
export async function republishImages(db: D1Database, entry: EntryRow, copies: ReadonlyMap<string, string>, userId: string): Promise<{ changed: boolean; jobId: string | null }> {
  const live = entry.published_publication_id;
  if (!live) return { changed: false, jobId: null };
  const row = await db.prepare("SELECT data_json FROM entry_publications WHERE id = ?").bind(live).first<{ data_json: string }>();
  const data = row ? (JSON.parse(row.data_json) as PublicationData) : null;
  const body = data ? settleImages(data.body_json, copies) : null;
  if (!data || body === null) return { changed: false, jobId: null };
  const publicationId = randomId();
  const now = nowIso();
  // Every statement after the first runs only where the entry now points at the new publication, so
  // an entry unpublished or published again since it was read is left as it is.
  const guard: Guard = { sql: "EXISTS (SELECT 1 FROM entries WHERE id = ? AND published_publication_id = ?)", binds: [entry.id, publicationId] };
  const recorded = recordOp(db, { kind: "publish", entryId: entry.id, publicationId }, `import-images:${publicationId}`, userId, guard);
  await db.batch([
    db.prepare("UPDATE entries SET published_publication_id = ? WHERE id = ? AND published_publication_id = ? AND deleted_at IS NULL").bind(publicationId, entry.id, live),
    db.prepare(`INSERT INTO entry_publications (id, entry_id, data_json, published_by, published_at) SELECT ?, ?, ?, ?, ? WHERE ${guard.sql}`).bind(publicationId, entry.id, JSON.stringify({ ...data, body_json: body }), userId, now, ...guard.binds),
    db.prepare(`INSERT INTO path_holds (path, holder_kind, holder_id) SELECT ?, 'publication', ? WHERE ${guard.sql} ON CONFLICT DO NOTHING`).bind(data.path, publicationId, ...guard.binds),
    // The live copy's pictures, plus the working copy's, which now include the images just copied.
    db
      .prepare(`INSERT INTO media_refs (media_id, ref_kind, ref_id) SELECT media_id, 'publication', ? FROM media_refs WHERE ((ref_kind = 'publication' AND ref_id = ?) OR (ref_kind = 'working' AND ref_id = ?)) AND ${guard.sql} ON CONFLICT DO NOTHING`)
      .bind(publicationId, live, entry.id, ...guard.binds),
    ...recorded.statements,
  ]);
  const moved = await db.prepare("SELECT 1 FROM entries WHERE id = ? AND published_publication_id = ?").bind(entry.id, publicationId).first();
  return { changed: moved !== null, jobId: moved ? recorded.jobId : null };
}
