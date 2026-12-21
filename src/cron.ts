// The Cron Trigger, every 5 minutes: publishes due schedules, re-sends publish jobs a lost message or
// crash left behind, and deletes what the design keeps only for a while.

import { DAY_MS, KEEP, MINUTE_MS, PUBLISH } from "./config";
import { isoBefore, nowIso } from "./lib/time";
import { outboxCleanupStatement, redispatchStuckMail } from "./mail/outbox";
import { purgeExpiredTrash, removeOrphanFiles } from "./media/cleanup";
import { dispatchPublishing } from "./publisher/dispatch";

const MAIL_REDISPATCH_AFTER_MS = 10 * MINUTE_MS;
/** The daily jobs run on the first tick after 03:00 UTC. */
const DAILY_HOUR_UTC = 3;
const CRON_INTERVAL_MS = 5 * MINUTE_MS;

export async function runCron(env: Env, scheduledTime: number = Date.now()): Promise<void> {
  const { DB } = env;
  const now = nowIso();
  const sinceDailyHour = scheduledTime - Date.UTC(new Date(scheduledTime).getUTCFullYear(), new Date(scheduledTime).getUTCMonth(), new Date(scheduledTime).getUTCDate(), DAILY_HOUR_UTC);
  const daily = sinceDailyHour >= 0 && sinceDailyHour < CRON_INTERVAL_MS;
  await dispatchPublishing(env, daily);
  await DB.batch([
    DB.prepare("DELETE FROM sign_in_codes WHERE (used_at IS NOT NULL OR expires_at < ?) AND created_at < ?").bind(now, isoBefore(KEEP.usedCodesDays * DAY_MS)),
    DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ? OR used_at IS NOT NULL").bind(now),
    DB.prepare("DELETE FROM sessions WHERE (ended_at IS NOT NULL AND ended_at < ?) OR expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS), isoBefore(KEEP.endedSessionsDays * DAY_MS)),
    DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS)),
    DB.prepare("DELETE FROM audit_log WHERE at < ?").bind(isoBefore(KEEP.auditDays * DAY_MS)),
    outboxCleanupStatement(DB),
  ]);
  await redispatchStuckMail(env, MAIL_REDISPATCH_AFTER_MS, PUBLISH.cronBatch);
  await purgeExpiredTrash(env);
  if (daily) await removeOrphanFiles(env, scheduledTime);
}
