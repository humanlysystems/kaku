// Holds on the Publisher. An import publishes many entries, its new sections and its redirects as
// separate operations, but the progress screen promises they go live together. Before it records the
// first of them the import places a hold at the next operation number; the Publisher applies nothing
// numbered from there on until the hold is released, which the import does in the same statement
// batch that marks it finished. Operations are applied strictly in order, so anyone else's change
// recorded meanwhile waits for the import too; the publish step takes minutes, not hours.
//
// A hold counts only while its import is still running or stopping, so an import that ended without
// releasing it, for whatever reason, never stops the site from publishing.

import { nowIso } from "../lib/time";

/** SQL for the first operation number the Publisher may not apply yet, or a number past every operation. */
export const HELD_FROM_SQL = `COALESCE((SELECT MIN(h.from_seq) FROM publish_holds h JOIN imports i ON i.id = h.import_id WHERE i.status IN ('running', 'stopping')), 9007199254740991)`;

/** Places the import's hold at the next operation number. A second call keeps the first hold. */
export const holdPublishingStatement = (db: D1Database, importId: string): D1PreparedStatement =>
  db.prepare("INSERT INTO publish_holds (import_id, from_seq, created_at) SELECT ?, COALESCE(MAX(seq), 0) + 1, ? FROM site_ops WHERE true ON CONFLICT (import_id) DO NOTHING").bind(importId, nowIso());
