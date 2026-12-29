// Getting work to the Publisher when the request that asked for it could not (sendJob in ops.ts). The
// publish queue only carries nudges; publish_jobs rows are the record, so the Cron Trigger re-sends what a lost message or a crashed run left behind.

import { PUBLISH } from "../config";
import { dispatchDueSchedules } from "../content/publish";
import { isoBefore, nowIso } from "../lib/time";
import { publisherStub, sendJob, type PublishMessage } from "./ops";

/**
 * Queue consumer: the messages are acknowledged once the Publisher has the work, which is when its
 * wake call returns. One wake covers the whole batch, since jobs waiting together build as one.
 */
export async function handlePublishBatch(batch: MessageBatch<PublishMessage>, env: Env): Promise<void> {
  try {
    // Messages are only nudges and the job rows are the record, so during maintenance they are
    // dropped; the cron sends what is still waiting once maintenance is off.
    if ((await publisherStub(env).maintenance()).on) return batch.ackAll();
    await publisherStub(env).wake();
    batch.ackAll();
  } catch (error) {
    console.error(JSON.stringify({ message: "publisher wake failed; the queue retries", error: String(error) }));
    batch.retryAll();
  }
}

/** Cron: due schedules become operations, and jobs left waiting or with a passed lease are sent again. */
export async function dispatchPublishing(env: Env, wakeForCleanUp: boolean): Promise<void> {
  const db = env.DB;
  const now = nowIso();
  for (const jobId of await dispatchDueSchedules(db, now, PUBLISH.cronBatch)) await sendJob(env, jobId);
  // A job that failed waits for the Publisher's own alarm, so it is overdue only once its pause has passed as well.
  const overdue = [0, ...PUBLISH.retryAfterMs].map((pause) => isoBefore(PUBLISH.resendAfterMs + pause));
  const { results } = await db
    .prepare(`SELECT id FROM publish_jobs WHERE (status = 'waiting' AND updated_at < CASE attempts ${overdue.map((_, attempts) => `WHEN ${attempts} THEN ?`).join(" ")} ELSE ? END) OR (status = 'building' AND lease_until < ?) ORDER BY created_at LIMIT ?`)
    .bind(...overdue, overdue.at(-1)!, now, PUBLISH.cronBatch)
    .all<{ id: string }>();
  if (results.length > 0) {
    await db.prepare(`UPDATE publish_jobs SET status = 'waiting', lease_until = NULL, updated_at = ? WHERE id IN (${results.map(() => "?").join(", ")})`).bind(now, ...results.map((row) => row.id)).run();
    await sendJob(env, results[0]?.id ?? null);
  }
  // Clean-up runs on the Publisher's own alarm; the daily tick makes sure it happens on a quiet site.
  if (wakeForCleanUp) await publisherStub(env).wake();
}
