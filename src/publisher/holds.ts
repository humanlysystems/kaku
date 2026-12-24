// Holds on the Publisher. An import publishes many entries, its new sections and its redirects as
// separate operations, but the progress screen promises they go live together. Before it records the
// first of them the import places a hold at the next operation number; the Publisher applies nothing
// numbered from there on until the hold is released, which the import does in the same statement
// batch that marks it finished. Operations are applied strictly in order, so anyone else's change
// recorded meanwhile waits for the import too; the publish step takes minutes, not hours.
//
// A hold counts only while its import is still running or stopping, so an import that ended without
// releasing it, for whatever reason, never stops the site from publishing. It also stops counting
// HOLD_LIMIT_MINUTES after it was placed, so an import stuck in the running state cannot hold back every
// publish and unpublish on the site for good.
//
// Once a hold is released the Publisher applies the import's operations in runs of a limited size;
// it builds only when a run reaches the end of what it may apply, or after enough runs in a row to
// cover the largest import (src/publisher/publisher.ts), so the import goes live in one build.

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
export const HELD_FROM_SQL = `COALESCE((SELECT MIN(h.from_seq) FROM publish_holds h JOIN imports i ON i.id = h.import_id WHERE i.status IN ('running', 'stopping') AND h.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${HOLD_LIMIT_MINUTES} minutes')), 9007199254740991)`;

/** Places the import's hold at the next operation number. A second call keeps the first hold. */
export const holdPublishingStatement = (db: D1Database, importId: string): D1PreparedStatement =>
  db.prepare("INSERT INTO publish_holds (import_id, from_seq, created_at) SELECT ?, COALESCE(MAX(seq), 0) + 1, ? FROM site_ops WHERE true ON CONFLICT (import_id) DO NOTHING").bind(importId, nowIso());
