// The audit log: who did what to which target, and whether it was done, refused or failed. Failed
// sign-ins are recorded too. Only the IP prefix and browser are kept, never the full address.

import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";

export type AuditOutcome = "done" | "refused" | "failed";

export interface AuditEvent {
  userId: string | null;
  action: string;
  target?: string;
  outcome: AuditOutcome;
  ipPrefix?: string;
  userAgent?: string;
}

export const auditStatement = (db: D1Database, event: AuditEvent): D1PreparedStatement =>
  db
    .prepare("INSERT INTO audit_log (id, user_id, action, target, outcome, ip_prefix, user_agent, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(randomId(), event.userId, event.action, event.target ?? "", event.outcome, event.ipPrefix ?? "", event.userAgent ?? "", nowIso());

export const audit = async (db: D1Database, event: AuditEvent): Promise<void> => {
  await auditStatement(db, event).run();
};
