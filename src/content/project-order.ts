// The order of the projects, stored whole. It belongs to the list and to no project's copy: storing it raises no
// version, so an open editor still saves, and visitors get it without anyone's unfinished changes.

import type { SqlCondition } from "../db/audit";
import { randomId } from "../lib/crypto";
import { recordOp } from "../publisher/ops";
import { neverSavedSql } from "./entries";

/** The order the Projects screen lists them in (listEntries in src/api/entries.ts), as a JSON list of ids. */
const CURRENT_ORDER_SQL = `(SELECT COALESCE(json_group_array(id), '[]') FROM (SELECT id FROM entries WHERE type = 'project' AND deleted_at IS NULL AND NOT ${neverSavedSql()} ORDER BY menu_order, title))`;

export type OrderOutcome = { ok: true; jobId: string | null } | { ok: false };

/** Stores `ids` as the order if the projects are still in the order `was`; otherwise nothing changes. `audit` records it. */
export async function reorderProjects(db: D1Database, ids: readonly string[], was: readonly string[], userId: string, audit: (onlyIf: SqlCondition) => D1PreparedStatement): Promise<OrderOutcome> {
  const key = `order:${randomId()}`;
  const positions = Object.fromEntries(ids.map((id, index) => [id, index]));
  const recorded = recordOp(db, { kind: "order", positions }, key, userId, { sql: `${CURRENT_ORDER_SQL} = ?`, binds: [JSON.stringify(was)] });
  const wasRecorded: SqlCondition = { sql: "EXISTS (SELECT 1 FROM site_ops WHERE idempotency_key = ?)", bindings: [key] };
  // The operation is recorded first: moving the rows makes its own condition false.
  const [asked] = await db.batch([
    ...recorded.statements,
    db.prepare(`UPDATE entries SET menu_order = place.value FROM json_each(?) place WHERE entries.id = place.key AND ${wasRecorded.sql}`).bind(JSON.stringify(positions), ...wasRecorded.bindings),
    audit(wasRecorded),
  ]);
  return asked?.meta.changes ? { ok: true, jobId: recorded.jobId } : { ok: false };
}
