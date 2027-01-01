// Large history roots retain their frozen copies by sequence in D1. The R2
// archive contains settings and theme assets, never a second post catalogue.
import { settleEntries } from "./state";
import type { BuildInput } from "../render/input";

// The legacy static archive is only useful for small installations. Bound
// both the number of routes and bytes, including unusually large articles.
export async function needsIndex(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT count(*) n, sum(length(CAST(p.data_json AS BLOB))) bytes,
    (EXISTS(SELECT 1 FROM comments LIMIT 1 OFFSET 128) OR
     EXISTS(SELECT 1 FROM media LIMIT 1 OFFSET 256) OR
     EXISTS(SELECT 1 FROM users LIMIT 1 OFFSET 128) OR
     EXISTS(SELECT 1 FROM terms LIMIT 1 OFFSET 512)) large FROM
    (SELECT value_json FROM published_state WHERE key >= 'entry:' AND key < 'entry;' LIMIT 65) s
    JOIN entry_publications p ON p.id=json_extract(s.value_json,'$')`,
    )
    .first<{ n: number; bytes: number; large: number }>();
  return !!row && (row.large === 1 || row.n > 64 || row.bytes > 512 * 1024);
}

export async function bulkRemainder(db: D1Database, sequence: number) {
  const resume = await db.prepare("SELECT 1 FROM reader_stage WHERE id=1 AND seq=?").bind(sequence).first();
  if (!resume) await settleEntries(db);
  if (!(await needsIndex(db))) return;
  return [];
}

export interface History {
  root: string;
  seq: number;
}
export const historyRows = `SELECT i.entry_id,i.publication_id FROM publication_intervals i
  JOIN entries e ON e.id=i.entry_id AND e.deleted_at IS NULL
  WHERE i.root_id=? AND i.from_seq<=? AND (i.until_seq IS NULL OR i.until_seq>?)`;
export const historyBinds = ({ root, seq }: History) => [root, seq, seq];

// Keep the original path guards, scheduled versions and drafts. Only the
// published pointer moves. An erased or trashed entry is excluded in SQL.
export function restoreHistory(db: D1Database, history: History, guard: { sql: string; binds: readonly unknown[] }) {
  return [
    db
      .prepare(
        `UPDATE entries SET status='published',published_publication_id=b.publication_id,
      published_at=coalesce(json_extract(p.data_json,'$.published_at'),entries.published_at)
      FROM (${historyRows}) b JOIN entry_publications p ON p.id=b.publication_id
      WHERE entries.id=b.entry_id AND entries.published_publication_id IS NOT b.publication_id AND ${guard.sql}`,
      )
      .bind(...historyBinds(history), ...guard.binds),
    db
      .prepare(
        `UPDATE entries SET status=CASE WHEN scheduled_publication_id IS NULL THEN 'draft' ELSE 'scheduled' END,
      published_publication_id=NULL WHERE published_publication_id IS NOT NULL AND id NOT IN
      (SELECT entry_id FROM (${historyRows})) AND ${guard.sql}`,
      )
      .bind(...historyBinds(history), ...guard.binds),
  ];
}

export async function compareHistory(db: D1Database, live: BuildInput | null, target: BuildInput) {
  const source = (input: BuildInput | null) =>
    input?.history
      ? { sql: historyRows, binds: historyBinds(input.history) }
      : {
          sql: "SELECT json_extract(value,'$[0]') entry_id,json_extract(value,'$[1]') publication_id FROM json_each(?)",
          binds: [JSON.stringify(input?.entries.map((e) => [e.entryId, e.publicationId]) ?? [])],
        };
  const before = source(live),
    after = source(target);
  // Two outer joins can scan an unindexed materialised table for each entry.
  // Fold each side into one pair per entry and load only changed copies.
  const rows = await db
    .prepare(
      `WITH prior AS (${before.sql}), goal AS (${after.sql}),
    copies AS (SELECT entry_id,publication_id prior_id,NULL goal_id FROM prior
      UNION ALL SELECT entry_id,NULL,publication_id FROM goal),
    delta AS (SELECT entry_id,coalesce(max(goal_id),max(prior_id)) publication_id,
      CASE WHEN max(prior_id) IS NULL THEN 'comes' WHEN max(goal_id) IS NULL THEN 'goes' ELSE 'text' END change
      FROM copies GROUP BY entry_id HAVING max(prior_id) IS NOT max(goal_id))
    SELECT d.entry_id entryId,d.change,json_extract(p.data_json,'$.path') path,
      CASE WHEN d.change='text' THEN json_extract(p.data_json,'$.updated_at') END textFrom,
      COUNT(*) OVER() total FROM delta d JOIN entry_publications p ON p.id=d.publication_id ORDER BY d.entry_id LIMIT 100`,
    )
    .bind(...before.binds, ...after.binds)
    .all<{ entryId: string; change: "comes" | "text" | "goes"; path: string; textFrom: string | null; total: number }>();
  const paths = (kind: string) => rows.results.filter((r) => r.change === kind).map((r) => r.path);
  return { entries: rows.results, added: paths("comes"), changed: paths("text"), removed: paths("goes"), total: rows.results[0]?.total ?? 0 };
}
