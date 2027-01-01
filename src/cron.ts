// The Cron Trigger, every 5 minutes: publishes due schedules, re-sends publish jobs a lost message or
// crash left behind, queues again imports whose queue message was lost, re-checks comments and messages no spam check could answer, emails owners about
// waiting comments and new messages, deletes what the design keeps only for a while, and once a day
// records the month's SEO score for the dashboard to compare with.

import { endLapsedSessionsStatement } from "./auth/session-limits";
import { DAY_MS, FORMS, KEEP, MINUTE_MS, PUBLISH, THEME_UPLOAD_LIMITS } from "./config";
import { readSettings } from "./db/settings";
import { checkComment, checkMessage, NO_SENDER } from "./forms/checks";
import { eraseDiscarded } from "./forms/cleanup";
import { notifyNewMessages, notifyWaitingComments } from "./forms/notify";
import { livePointer } from "./publisher/pointer";
import { expiredDraftsStatement } from "./db/appearance-drafts";
import { isoBefore, nowIso } from "./lib/time";
import { outboxCleanupStatement, redispatchStuckMail } from "./mail/outbox";
import { deleteUnusedDrafts } from "./content/entries";
import { purgeExpiredEntries } from "./content/trash";
import { purgeExpiredTrash, removeOrphanFiles } from "./media/cleanup";
import { redispatchStalledImports } from "./import/run";
import { removeOrphanThemeFiles, removeStaleCheckedVersions } from "./theme-upload/store";
import { dispatchPublishing } from "./publisher/dispatch";
import { maintenanceOn } from "./publisher/maintenance";
import { recordMonthlySeoScore } from "./api/dashboard";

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
  // Erasing comes before the Publisher is woken, so the site versions it rules out go in the same run.
  // A failure must not stop publishing; the next day's run erases what this one missed.
  if (daily) await eraseDiscarded(env).catch((error: unknown) => console.error(JSON.stringify({ event: "erase_discarded_failed", error: error instanceof Error ? error.message : "unknown" })));
  // The daily clean-up runs once a day, so a failure in this tick's other work must not skip it; the
  // error still ends the run after it, and the next tick tries that work again.
  try {
    await dispatchPublishing(env, daily);
    await redispatchStalledImports(env).catch((error: unknown) => console.error(JSON.stringify({ event: "import_redispatch_failed", error: error instanceof Error ? error.message : "unknown" })));
    await DB.batch([
      DB.prepare("DELETE FROM sign_in_codes WHERE (used_at IS NOT NULL OR expires_at < ?) AND created_at < ?").bind(now, isoBefore(KEEP.usedCodesDays * DAY_MS)),
      DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ? OR used_at IS NOT NULL").bind(now),
      // A session that ran out is marked ended here, so it is kept as long after its end as any other.
      endLapsedSessionsStatement(DB),
      DB.prepare("DELETE FROM sessions WHERE (ended_at IS NOT NULL AND ended_at < ?) OR expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS), isoBefore(KEEP.endedSessionsDays * DAY_MS)),
      DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS)),
      DB.prepare("DELETE FROM email_changes WHERE expires_at < ?").bind(isoBefore(KEEP.endedSessionsDays * DAY_MS)),
      DB.prepare("DELETE FROM audit_log WHERE at < ?").bind(isoBefore(KEEP.auditDays * DAY_MS)),
      outboxCleanupStatement(DB),
      expiredDraftsStatement(DB),
    ]);
    await redispatchStuckMail(env, MAIL_REDISPATCH_AFTER_MS, PUBLISH.cronBatch);
    await recheckUnchecked(env);
    // A mail failure must not stop the clean-up below; the next run tries again. New messages are
    // also announced from the checks queue; this covers a queue send that failed.
    const { adminPath } = await livePointer(env);
    await notifyWaitingComments(env, adminPath).catch((error: unknown) => console.error(JSON.stringify({ event: "comments_notify_failed", error: error instanceof Error ? error.message : "unknown" })));
    await notifyNewMessages(env, adminPath).catch((error: unknown) => console.error(JSON.stringify({ event: "message_notify_failed", error: error instanceof Error ? error.message : "unknown" })));
    // Entries first: a picture only they used is free to go once its own time is over.
    await purgeExpiredEntries(env.DB);
    await deleteUnusedDrafts(env.DB);
    await purgeExpiredTrash(env);
  } finally {
    if (daily) await runDailyCleanup(env, scheduledTime);
  }
}

/** Each clean-up step runs even when an earlier one fails; the next daily run tries a failed one again. */
async function runDailyCleanup(env: Env, scheduledTime: number): Promise<void> {
  const logged = (event: string) => (error: unknown) => console.error(JSON.stringify({ event, error: error instanceof Error ? error.message : "unknown" }));
  await removeOrphanFiles(env, scheduledTime).catch(logged("orphan_sweep_failed"));
  await removeStaleCheckedVersions(env, new Date(scheduledTime - THEME_UPLOAD_LIMITS.pendingKeepMs).toISOString()).catch(logged("checked_versions_cleanup_failed"));
  await env.DB.prepare("DELETE FROM export_directory WHERE created < ?").bind(Math.floor((scheduledTime - DAY_MS)/1000)).run().catch(logged("export_directory_cleanup_failed"));
  await removeOrphanThemeFiles(env, scheduledTime - DAY_MS).catch(logged("theme_files_cleanup_failed"));
  await recordMonthlySeoScore(env, scheduledTime).catch(logged("seo_score_record_failed"));
}

/**
 * Items stored while a check provider could not answer keep a null spam score and wait. They are
 * tried again once they are ten minutes old (the checks queue had its chance), a batch at a time,
 * for a week; after that they are left to a person. Translation is not retried here.
 *
 * The cron has no sender IP, so Akismet sits these runs out (src/checks/run.ts) and only the AI
 * check can answer: with it off for a kind, there is nothing to retry. Each run claims its rows
 * (checking_until) so a run that overlaps the next leaves them alone, and stops taking new rows
 * after FORMS.recheckBudgetMs, well inside the cron's time.
 */
export async function recheckUnchecked(env: Env, clock: () => number = Date.now): Promise<void> {
  const integrations = await readSettings(env.DB, "integrations");
  const budget = { deadline: clock() + FORMS.recheckBudgetMs, clock };
  if (integrations.aiSpam.comments) await recheckTable(env, "comments", "status = 'waiting' AND user_id IS NULL", budget, (id) => checkComment(env, id, NO_SENDER));
  if (integrations.aiSpam.messages) await recheckTable(env, "messages", "status = 'new'", budget, (id) => checkMessage(env, id, NO_SENDER, false).then(() => undefined));
}

/** The time a run may spend; the clock is a parameter so a test can spend it without waiting. */
interface RecheckBudget {
  deadline: number;
  clock: () => number;
}

async function recheckTable(env: Env, table: "comments" | "messages", waitingSql: string, budget: RecheckBudget, check: (id: string) => Promise<void>): Promise<void> {
  const db = env.DB;
  const now = nowIso();
  const { results: claimed } = await db
    .prepare(
      `UPDATE ${table} SET checking_until = ? WHERE id IN (SELECT id FROM ${table} WHERE ${waitingSql} AND spam_score IS NULL AND created_at < ? AND created_at > ? AND (checking_until IS NULL OR checking_until < ?) ORDER BY created_at LIMIT ?) RETURNING id`,
    )
    .bind(new Date(Date.now() + FORMS.recheckClaimMs).toISOString(), isoBefore(FORMS.recheckAfterMs), isoBefore(FORMS.recheckWithinMs), now, FORMS.recheckBatch)
    .all<{ id: string }>();
  const ids = claimed.map((row) => row.id);
  let done = 0;
  for (const id of ids) {
    if (budget.clock() > budget.deadline) break;
    await check(id);
    done++;
  }
  // Released whether checked or not: a row still unchecked is tried again by the next run.
  if (ids.length > 0) await db.prepare(`UPDATE ${table} SET checking_until = NULL WHERE id IN (${ids.map(() => "?").join(", ")})`).bind(...ids).run();
  if (done < ids.length) console.log(JSON.stringify({ event: "recheck_budget_spent", table, checked: done, left: ids.length - done }));
}
