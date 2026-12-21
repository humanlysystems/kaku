// The Cron Trigger, every 5 minutes: deletes what the design keeps only for a while. Publishing
// dispatch joins it in the publishing milestone.

import { DAY_MS, KEEP, MINUTE_MS, PUBLISH } from "./config";

const MAIL_REDISPATCH_AFTER_MS = 10 * MINUTE_MS;
import { isoBefore, nowIso } from "./lib/time";
import { outboxCleanupStatement, redispatchStuckMail } from "./mail/outbox";

export async function runCron(env: Env): Promise<void> {
  const { DB } = env;
  const now = nowIso();
  await DB.batch([
    DB.prepare("DELETE FROM sign_in_codes WHERE (used_at IS NOT NULL OR expires_at < ?) AND created_at < ?").bind(now, isoBefore(KEEP.usedCodesDays * DAY_MS)),
    DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ? OR used_at IS NOT NULL").bind(now),
    DB.prepare("DELETE FROM sessions WHERE (ended_at IS NOT NULL AND ended_at < ?) OR expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS), isoBefore(KEEP.endedSessionsDays * DAY_MS)),
    DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS)),
    DB.prepare("DELETE FROM audit_log WHERE at < ?").bind(isoBefore(KEEP.auditDays * DAY_MS)),
    outboxCleanupStatement(DB),
  ]);
  await redispatchStuckMail(env, MAIL_REDISPATCH_AFTER_MS, PUBLISH.cronBatch);
}
