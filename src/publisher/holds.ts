// Holds on the Publisher. An import publishes many entries, its new sections and its redirects as
// separate operations, but the progress screen promises they go live together. Before it records the
// first of them the import places a hold at the next operation number; the Publisher applies nothing
// numbered from there on until the hold is released, which the import does in the same statement
// batch that marks it finished. Operations are applied strictly in order, so anyone else's change
// recorded meanwhile waits for the import too. A withdrawal hides the public copy immediately.
// The publisher still records it in sequence when the hold ends.
//
// A hold counts only while its import is still running or stopping, so an import that ended without
// releasing it, for whatever reason, never stops the site from publishing. It also stops counting
// HOLD_LIMIT_MINUTES after the last progress update, so an import stuck in the running state cannot hold back every
// publication on the site for good.
//
// Once a hold is released the Publisher applies the import's operations in runs of a limited size;
// the released row keeps the group's last operation number, and the Publisher builds nothing while the
// group is applied only in part (src/publisher/publisher.ts), so the import goes live in one build.

import { nowIso } from "../lib/time";

/**
 * How long a hold counts. An import's publish step records its operations in a few minutes (the
 * largest import, IMPORT_LIMITS.items, is a few hundred queue tasks), so an hour leaves ample room
 * while an import whose run is stuck stops blocking the site's publishing within the hour. A hold
 * that runs out only means the rest of that import goes live in pieces rather than together.
 */
export const HOLD_LIMIT_MINUTES = 60;

/**
 * SQL for the first operation number the Publisher may not apply yet, or a number past every operation.
 * created_at is an ISO time from nowIso(), compared with SQLite's clock written in the same form.
 */
// A long-running import renews its hold on each checkpoint. A process that
// stops advancing still has the original idle timeout.
const HOLD_COUNTS_SQL = `EXISTS (SELECT 1 FROM imports i WHERE i.id = h.import_id AND i.status IN ('running', 'stopping')
  AND MAX(h.created_at, COALESCE(i.updated_at, h.created_at)) > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${HOLD_LIMIT_MINUTES} minutes'))`;

export const HELD_FROM_SQL = `COALESCE((SELECT MIN(h.from_seq) FROM publish_holds h WHERE ${HOLD_COUNTS_SQL}), 9007199254740991)`;

/**
 * Releases a finished import's hold, binding (importId, importId): the row stays with the import's last
 * operation number, so the Publisher keeps the group in one build however many runs applying it takes,
 * and other operations recorded meanwhile with it.
 */
export const RELEASE_HOLD_SQL = `UPDATE publish_holds SET released_through = (SELECT COALESCE(MAX(seq), 0) FROM site_ops) WHERE import_id = ? AND EXISTS (SELECT 1 FROM imports WHERE id = ? AND step = 'finished')`;

/**
 * True (one row) while a group is applied only in part, binding (applied, applied): a released group
 * not yet applied to its end, or a hold a Try again run placed again on a group already partly applied.
 */
export const GROUP_IN_PROGRESS_SQL = `SELECT 1 FROM publish_holds h WHERE h.from_seq <= ? AND (h.released_through > ? OR (h.released_through IS NULL AND ${HOLD_COUNTS_SQL})) LIMIT 1`;

/** Drops released holds whose whole group is applied: binds (applied). */
export const APPLIED_GROUPS_SQL = "DELETE FROM publish_holds WHERE released_through IS NOT NULL AND released_through <= ?";

/**
 * Places the import's hold at the next operation number. A second call during the same run keeps the
 * first hold. A Try again run may find the row its earlier run released and the Publisher has not yet
 * cleared: it holds again from that row's from_seq, so the earlier group and the new operations stay
 * one group, with a fresh time limit and no released_through until this run ends.
 */
export const holdPublishingStatement = (db: D1Database, importId: string): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO publish_holds (import_id, from_seq, created_at) SELECT ?, COALESCE(MAX(seq), 0) + 1, ? FROM site_ops WHERE true
       ON CONFLICT (import_id) DO UPDATE SET created_at = CASE WHEN publish_holds.released_through IS NULL THEN publish_holds.created_at ELSE excluded.created_at END, released_through = NULL`,
    )
    .bind(importId, nowIso());
