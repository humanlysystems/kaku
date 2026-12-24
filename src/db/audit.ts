// The audit log: who did what to which target, and whether it was done, refused or failed. Failed
// sign-ins are recorded too. Only the IP prefix and browser are kept, never the full address, and for
// a sign-in the approximate city and country.

import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";

export type AuditOutcome = "done" | "refused" | "failed";

export interface AuditEvent {
  /** Set by a caller whose other statements depend on this row; see auditRowWritten. */
  id?: string;
  userId: string | null;
  action: string;
  target?: string;
  outcome: AuditOutcome;
  ipPrefix?: string;
  userAgent?: string;
  /** "City, CC" for a sign-in; other actions leave it empty. */
  place?: string;
}

/** A condition for a statement: SQL that is true or false, and its values. */
export interface SqlCondition {
  sql: string;
  bindings: readonly unknown[];
}

/**
 * Writes one audit row. With `onlyIf`, the row is written only while the condition holds: put it in
 * the batch before a guarded change, with the same guard, so a change that did not happen leaves no row.
 */
export const auditStatement = (db: D1Database, event: AuditEvent, onlyIf: SqlCondition = { sql: "1", bindings: [] }): D1PreparedStatement =>
  db
    .prepare(`INSERT INTO audit_log (id, user_id, action, target, outcome, ip_prefix, user_agent, place, at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${onlyIf.sql}`)
    .bind(event.id ?? randomId(), event.userId, event.action, event.target ?? "", event.outcome, event.ipPrefix ?? "", event.userAgent ?? "", event.place ?? "", nowIso(), ...onlyIf.bindings);

/**
 * True once the audit row with this id is stored. A batch that writes its guarded audit row first can
 * hang every other change on it, so they all happen for this request or none do.
 */
export const auditRowWritten = (id: string): SqlCondition => ({ sql: "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)", bindings: [id] });

export const audit = async (db: D1Database, event: AuditEvent): Promise<void> => {
  await auditStatement(db, event).run();
};
