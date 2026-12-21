// The Cron Trigger, every 5 minutes: publishes due schedules, re-sends publish jobs a lost message or
// crash left behind, re-checks comments and messages no spam check could answer, emails owners about
// waiting comments, and deletes what the design keeps only for a while.

import { DAY_MS, FORMS, KEEP, MINUTE_MS, PUBLISH } from "./config";
import { readSettings } from "./db/settings";
import { checkComment, checkMessage, checksOnFor, NO_SENDER, notifyWaitingComments } from "./forms/checks";
import { livePointer } from "./publisher/pointer";
import { isoBefore, nowIso } from "./lib/time";
import { outboxCleanupStatement, redispatchStuckMail } from "./mail/outbox";
import { purgeExpiredTrash, removeOrphanFiles } from "./media/cleanup";
import { dispatchPublishing } from "./publisher/dispatch";
import { maintenanceOn } from "./publisher/maintenance";

const MAIL_REDISPATCH_AFTER_MS = 10 * MINUTE_MS;
/** The daily jobs run on the first tick after 03:00 UTC. */
const DAILY_HOUR_UTC = 3;
const CRON_INTERVAL_MS = 5 * MINUTE_MS;

export async function runCron(env: Env, scheduledTime: number = Date.now()): Promise<void> {
  const { DB } = env;
  const now = nowIso();
  const sinceDailyHour = scheduledTime - Date.UTC(new Date(scheduledTime).getUTCFullYear(), new Date(scheduledTime).getUTCMonth(), new Date(scheduledTime).getUTCDate(), DAILY_HOUR_UTC);
  const daily = sinceDailyHour >= 0 && sinceDailyHour < CRON_INTERVAL_MS;
  if (await maintenanceOn(env)) return console.log(JSON.stringify({ event: "cron_skipped", reason: "maintenance" }));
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
  await recheckUnchecked(env);
  // A mail failure must not stop the clean-up below; the next run tries again.
  await notifyWaitingComments(env, (await livePointer(env)).adminPath).catch((error: unknown) => console.error(JSON.stringify({ event: "comments_notify_failed", error: error instanceof Error ? error.message : "unknown" })));
  await purgeExpiredTrash(env);
  if (daily) await removeOrphanFiles(env, scheduledTime);
}

/**
 * Items stored while a check provider could not answer keep a null spam score and wait. They are
 * tried again once they are ten minutes old (the visitor's own request had its chance), a batch at a
 * time, for a week; after that they are left to a person. Translation is not retried here.
 */
async function recheckUnchecked(env: Env): Promise<void> {
  const integrations = await readSettings(env.DB, "integrations");
  const window = [isoBefore(FORMS.recheckAfterMs), isoBefore(FORMS.recheckWithinMs)];
  if (checksOnFor(integrations, "comment")) {
    const { results } = await env.DB.prepare("SELECT id FROM comments WHERE status = 'waiting' AND spam_score IS NULL AND user_id IS NULL AND created_at < ? AND created_at > ? ORDER BY created_at LIMIT ?").bind(...window, FORMS.recheckBatch).all<{ id: string }>();
    for (const row of results) await checkComment(env, row.id, NO_SENDER);
  }
  if (checksOnFor(integrations, "message")) {
    const { results } = await env.DB.prepare("SELECT id FROM messages WHERE status = 'new' AND spam_score IS NULL AND created_at < ? AND created_at > ? ORDER BY created_at LIMIT ?").bind(...window, FORMS.recheckBatch).all<{ id: string }>();
    for (const row of results) await checkMessage(env, row.id, NO_SENDER, false);
  }
}
