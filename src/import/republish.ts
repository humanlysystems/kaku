// Try again on the done screen copies images that failed the first time. An imported entry may have
// been edited, unpublished or published since, so the retry changes only image addresses: the working
// copy is saved with them (unpublished edits stay unpublished), and the published copy, where the
// entry is still published, becomes a new publication that differs from the live one in its images
// alone. A copy that waits for its scheduled time is replaced the same way, or the pictures would go
// from the site again once it is live. publishNow is not used, since it publishes the working copy with whatever edits it holds.

import { type EntryRow, getEntry, mediaRefInsertStatements } from "../content/entries";
import { randomId } from "../lib/crypto";
import { type Guard, recordOp } from "../publisher/ops";
import type { PublicationData } from "../render/input";
import { type SettleOptions, settleImages } from "./images";

/** A frozen copy with its images settled, who published or scheduled it, and when its words were frozen. */
interface SettledCopy {
  data: PublicationData;
  frozenBy: string;
  frozenAt: string;
}

/** The publication with its images settled against `copies`, or null when it has no image to change. */
async function settledCopy(db: D1Database, publicationId: string, copies: ReadonlyMap<string, string>, options: SettleOptions): Promise<SettledCopy | null> {
  const row = await db.prepare("SELECT data_json, published_by, published_at FROM entry_publications WHERE id = ?").bind(publicationId).first<{ data_json: string; published_by: string; published_at: string }>();
  const data = row ? (JSON.parse(row.data_json) as PublicationData) : null;
  const body = data ? settleImages(data.body_json, copies, options) : null;
  // The words are those of the copy it replaces, so edits saved after that one still count as not published.
  return row && data && body !== null ? { data: { ...data, body_json: body }, frozenBy: row.published_by, frozenAt: row.published_at } : null;
}

/** The new publication, its hold on the address and its media references, all behind the guard. */
function copyStatements(db: D1Database, entryId: string, publicationId: string, { data, frozenBy, frozenAt }: SettledCopy, guard: Guard): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO entry_publications (id, entry_id, data_json, published_by, published_at) SELECT ?, ?, ?, ?, ? WHERE ${guard.sql}`).bind(publicationId, entryId, JSON.stringify(data), frozenBy, frozenAt, ...guard.binds),
    db.prepare(`INSERT INTO path_holds (path, holder_kind, holder_id) SELECT ?, 'publication', ? WHERE ${guard.sql} ON CONFLICT DO NOTHING`).bind(data.path, publicationId, ...guard.binds),
    // The references come from the publication being written, not from the copy it replaces or the working
    // copy: unpublished edits may have dropped the very image this retry just copied in.
    ...mediaRefInsertStatements(db, { kind: "publication", id: publicationId }, data, guard),
  ];
}

/**
 * Replaces the copy that waits for its scheduled time by one with its images settled, for the same time. The revision
 * rises, as with any change to a schedule, so the older copy can never go live.
 */
async function settleScheduledCopy(db: D1Database, entry: EntryRow, copies: ReadonlyMap<string, string>, userId: string, options: SettleOptions): Promise<void> {
  const waiting = entry.scheduled_publication_id;
  if (!waiting || !entry.scheduled_for) return;
  const copy = await settledCopy(db, waiting, copies, options);
  if (!copy) return;
  const publicationId = randomId();
  const revision = entry.schedule_revision + 1;
  // Nothing after the first statement runs when the schedule was cancelled, moved or came due since it was read.
  const guard: Guard = { sql: "EXISTS (SELECT 1 FROM entries WHERE id = ? AND scheduled_publication_id = ?)", binds: [entry.id, publicationId] };
  const recorded = recordOp(db, { kind: "schedule", entryId: entry.id, publicationId, revision, dueAt: entry.scheduled_for }, `import-images:${publicationId}`, userId, guard);
  await db.batch([
    db
      .prepare("UPDATE entries SET scheduled_publication_id = ?, schedule_revision = ? WHERE id = ? AND scheduled_publication_id = ? AND schedule_revision = ? AND scheduled_for = ? AND deleted_at IS NULL")
      .bind(publicationId, revision, entry.id, waiting, entry.schedule_revision, entry.scheduled_for),
    ...copyStatements(db, entry.id, publicationId, copy, guard),
    ...recorded.statements,
  ]);
}

/**
 * Settles the images of an entry's frozen copies against `copies`: the one that waits for its scheduled time, and the
 * live one, which is published again. Returns the job to send, or null when the entry is not published or its live copy
 * has no image to change. The entry's version is left alone, so an editor open on it can still save.
 */
export async function republishImages(db: D1Database, found: EntryRow, copies: ReadonlyMap<string, string>, userId: string, options: SettleOptions = {}): Promise<{ changed: boolean; jobId: string | null }> {
  await settleScheduledCopy(db, found, copies, userId, options);
  // Read again: a schedule that came due before it could be settled is the live copy now.
  const entry = await getEntry(db, found.id);
  const live = entry?.published_publication_id;
  const copy = live ? await settledCopy(db, live, copies, options) : null;
  if (!entry || !live || !copy) return { changed: false, jobId: null };
  const publicationId = randomId();
  // Every statement after the first runs only where the entry now points at the new publication, so
  // an entry unpublished or published again since it was read is left as it is.
  const guard: Guard = { sql: "EXISTS (SELECT 1 FROM entries WHERE id = ? AND published_publication_id = ?)", binds: [entry.id, publicationId] };
  const recorded = recordOp(db, { kind: "publish", entryId: entry.id, publicationId, keepsSchedule: true }, `import-images:${publicationId}`, userId, guard);
  await db.batch([
    db.prepare("UPDATE entries SET published_publication_id = ? WHERE id = ? AND published_publication_id = ? AND deleted_at IS NULL").bind(publicationId, entry.id, live),
    ...copyStatements(db, entry.id, publicationId, copy, guard),
    ...recorded.statements,
  ]);
  const moved = await db.prepare("SELECT 1 FROM entries WHERE id = ? AND published_publication_id = ?").bind(entry.id, publicationId).first();
  return { changed: moved !== null, jobId: moved ? recorded.jobId : null };
}
