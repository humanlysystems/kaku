// The trash of posts, notes, pages and projects. Moving an entry there takes it off the site in the same D1 batch;
// Restore brings it back as a draft, as in WordPress, and Undo puts back the copy visitors had. As with a save, the
// first statement stamps a new save id and every later one runs only where the entry carries it.

import { DAY_MS, KEEP } from "../config";
import { randomId } from "../lib/crypto";
import { isoBefore, nowIso } from "../lib/time";
import { recordOp, type Guard, type RecordedOp } from "../publisher/ops";
import { entryPath, type EntryRow, mediaRefInsertStatements } from "./entries";
import { checkSlug, releaseAllWorkingStatements } from "./paths";
import { auditStatement, savedGuard, type Actor } from "./publish";

export type TrashedStatus = EntryRow["status"];

/** An entry as it was when it was moved to the trash. */
interface TrashedFrom {
  published: string | null;
  scheduled: string | null;
  scheduledFor: string | null;
}

export interface TrashedEntry extends EntryRow {
  deleted_at: string;
  trashed_from: string | null;
}

export type TrashStep = { jobId: string | null; status: TrashedStatus } | null;

const parseFrom = (json: string | null): TrashedFrom => (json ? (JSON.parse(json) as TrashedFrom) : { published: null, scheduled: null, scheduledFor: null });

const statusFrom = ({ published, scheduled }: TrashedFrom): TrashedStatus => (published ? "published" : scheduled ? "scheduled" : "draft");

/** What an entry in the trash was. One deleted before the trash had a screen was a draft: only those could be deleted. */
export const trashedStatus = (trashedFrom: string | null): TrashedStatus => statusFrom(parseFrom(trashedFrom));

export const getTrashed = (db: D1Database, id: string): Promise<TrashedEntry | null> => db.prepare("SELECT * FROM entries WHERE id = ? AND deleted_at IS NOT NULL").bind(id).first<TrashedEntry>();

async function runStep(db: D1Database, entryId: string, saveId: string, statements: D1PreparedStatement[], ops: RecordedOp[], status: TrashedStatus): Promise<TrashStep> {
  await db.batch(statements);
  const won = await db.prepare("SELECT 1 FROM entries WHERE id = ? AND save_id = ?").bind(entryId, saveId).first();
  return won ? { jobId: ops.find((op) => op.jobId)?.jobId ?? null, status } : null;
}

/** Moves an entry to the trash and frees its address. Returns what it was, or null when it changed since `entry` was read. */
export async function moveToTrash(db: D1Database, entry: EntryRow, actor: Actor): Promise<TrashStep> {
  const now = nowIso();
  const saveId = randomId();
  const guard = savedGuard(entry.id, saveId);
  const from: TrashedFrom = { published: entry.published_publication_id, scheduled: entry.scheduled_publication_id, scheduledFor: entry.scheduled_for };
  const revision = entry.schedule_revision + (from.scheduled ? 1 : 0);
  // Unpublish ends a pending schedule as well.
  const ops = from.published
    ? [recordOp(db, { kind: "unpublish", entryId: entry.id }, `trash:${entry.id}:v${entry.version}`, actor.userId, guard)]
    : from.scheduled
      ? [recordOp(db, { kind: "cancel_schedule", entryId: entry.id, revision }, `cancel_schedule:${entry.id}:${revision}`, actor.userId, guard)]
      : [];
  return runStep(
    db,
    entry.id,
    saveId,
    [
      db
        .prepare(
          `UPDATE entries SET deleted_at = ?, trashed_from = ?, status = 'draft', published_publication_id = NULL, scheduled_publication_id = NULL, scheduled_for = NULL, schedule_revision = ?, version = version + 1, save_id = ?, updated_by = ?
           WHERE id = ? AND version = ? AND published_publication_id IS ? AND scheduled_publication_id IS ? AND deleted_at IS NULL`,
        )
        // The live copies too: a due publish and Make live leave the version alone.
        .bind(now, JSON.stringify(from), revision, saveId, actor.userId, entry.id, entry.version, from.published, from.scheduled),
      ...releaseAllWorkingStatements(db, entry.id, guard),
      db.prepare(`DELETE FROM media_refs WHERE ref_kind = 'working' AND ref_id = ? AND ${guard.sql}`).bind(entry.id, ...guard.binds),
      ...ops.flatMap((op) => op.statements),
      auditStatement(db, "entry_deleted", entry.id, actor, guard, now),
    ],
    ops,
    statusFrom(from),
  );
}

/** Which of the copies an entry had are still stored. The Publisher drops one once no kept site version needs it. */
async function storedCopies(db: D1Database, entry: TrashedEntry): Promise<TrashedFrom> {
  const from = parseFrom(entry.trashed_from);
  const { results } = await db.prepare("SELECT id FROM entry_publications WHERE entry_id = ? AND id IN (?, ?)").bind(entry.id, from.published, from.scheduled).all<{ id: string }>();
  const stored = new Set(results.map(({ id }) => id));
  const scheduled = from.scheduled && stored.has(from.scheduled) ? from.scheduled : null;
  return { published: from.published && stored.has(from.published) ? from.published : null, scheduled, scheduledFor: scheduled ? from.scheduledFor : null };
}

/** The address an entry comes back to: its own, or the next free one when another entry took it. Null when none is free. */
async function freeSlug(db: D1Database, entry: TrashedEntry, adminPath: string): Promise<string | null> {
  // A note's address is its own random id, which no other note is given.
  if (entry.type === "note") return entry.slug;
  const check = await checkSlug(db, entry.slug, entry.id, adminPath);
  return check.ok ? entry.slug : check.suggestion || null;
}

/**
 * Takes an entry out of the trash, as a draft. With `undo` it goes back to what it was: the same published copy and
 * the same schedule, so edits that were not published stay that way. Returns null when it changed meanwhile.
 */
export async function takeFromTrash(db: D1Database, entry: TrashedEntry, actor: Actor, adminPath: string, undo: boolean): Promise<TrashStep> {
  const slug = await freeSlug(db, entry, adminPath);
  if (!slug) return null;
  const to: TrashedFrom = undo ? await storedCopies(db, entry) : { published: null, scheduled: null, scheduledFor: null };
  const now = nowIso();
  const saveId = randomId();
  const guard = savedGuard(entry.id, saveId);
  const path = entryPath(entry.type, slug);
  const revision = entry.schedule_revision + (to.scheduled ? 1 : 0);
  const ops: RecordedOp[] = [];
  if (to.published) ops.push(recordOp(db, { kind: "publish", entryId: entry.id, publicationId: to.published }, `untrash:${entry.id}:v${entry.version}`, actor.userId, guard));
  if (to.scheduled && to.scheduledFor) ops.push(recordOp(db, { kind: "schedule", entryId: entry.id, publicationId: to.scheduled, revision, dueAt: to.scheduledFor }, `schedule:${entry.id}:${revision}`, actor.userId, guard));
  const kept = [to.published, to.scheduled].filter((id): id is string => id !== null);
  const step = await runStep(
    db,
    entry.id,
    saveId,
    [
      db.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'entry', ?) ON CONFLICT (path) DO NOTHING").bind(path, entry.id),
      db
        .prepare(
          `UPDATE entries SET deleted_at = NULL, trashed_from = NULL, slug = ?, public_path = ?, status = ?, published_publication_id = ?, scheduled_publication_id = ?, scheduled_for = ?, schedule_revision = ?, version = version + 1, save_id = ?, updated_at = ?, updated_by = ?
           WHERE id = ? AND version = ? AND deleted_at IS NOT NULL AND EXISTS (SELECT 1 FROM path_owners WHERE path = ? AND owner_kind = 'entry' AND owner_id = ?)${kept.map(() => " AND EXISTS (SELECT 1 FROM entry_publications WHERE id = ?)").join("")}`,
        )
        // An undone move leaves no trace, so the entry keeps its place in the list. A restored draft goes to the top.
        .bind(slug, path, statusFrom(to), to.published, to.scheduled, to.scheduledFor, revision, saveId, undo ? entry.updated_at : now, actor.userId, entry.id, entry.version, path, entry.id, ...kept),
      db.prepare(`INSERT INTO path_holds (path, holder_kind, holder_id) SELECT ?, 'working', ? WHERE ${guard.sql} ON CONFLICT DO NOTHING`).bind(path, entry.id, ...guard.binds),
      ...mediaRefInsertStatements(db, { kind: "working", id: entry.id }, entry, guard),
      ...ops.flatMap((op) => op.statements),
      auditStatement(db, "entry_untrashed", entry.id, actor, guard, now),
      // The claim above ran before the guarded update: it goes when the entry did not end up there.
      db.prepare("DELETE FROM path_owners WHERE path = ? AND owner_kind = 'entry' AND owner_id = ? AND NOT EXISTS (SELECT 1 FROM path_holds WHERE path = ?)").bind(path, entry.id, path),
    ],
    ops,
    statusFrom(to),
  );
  return step;
}

/**
 * Deletes the entries in the trash that `which` selects, with their history, labels and comments, and returns how
 * many. Frozen copies stay while a kept site version needs them; the Publisher drops those with the version.
 */
export async function deleteForGood(db: D1Database, which: Guard): Promise<number> {
  const chosen = `SELECT id FROM entries WHERE deleted_at IS NOT NULL AND ${which.sql}`;
  const results = await db.batch([
    ...["entry_revisions", "entry_terms", "comments"].map((table) => db.prepare(`DELETE FROM ${table} WHERE entry_id IN (${chosen})`).bind(...which.binds)),
    db.prepare(`DELETE FROM entries WHERE deleted_at IS NOT NULL AND ${which.sql}`).bind(...which.binds),
  ]);
  return results.at(-1)?.meta.changes ?? 0;
}

/** Deletes entries that have been in the trash for KEEP.trashDays, from the cron. */
export const purgeExpiredEntries = (db: D1Database): Promise<number> => deleteForGood(db, { sql: "deleted_at < ?", binds: [isoBefore(KEEP.trashDays * DAY_MS)] });
