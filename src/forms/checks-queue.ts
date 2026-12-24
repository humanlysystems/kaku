// The kaku-checks queue: the work after a comment or contact message is stored. A contact message can
// need six provider calls of up to 15 seconds each (two AI spam tries, Akismet, language detection and
// two translation tries), more than waitUntil allows after the response, so the form handler only
// queues it. The owner email is its own message, so a slow or failing provider never holds it up.
//
// The queue is a nudge, not the record. A send that fails leaves the item with a null spam score,
// which the cron re-checks (src/cron.ts), and the cron sends any notification still owed.

import { maintenanceOn } from "../publisher/maintenance";
import { livePointer } from "../publisher/pointer";
import { runImportTask } from "../import/run";
import { checkComment, checkMessage, type SenderMeta } from "./checks";
import { notifyNewMessages } from "./notify";

const MAINTENANCE_RETRY_SECONDS = 600;

export type ChecksQueueMessage =
  | { task: "check_comment"; id: string; sender: SenderMeta }
  | { task: "check_message"; id: string; sender: SenderMeta; translate: boolean }
  | { task: "notify_messages" }
  // One unit of an import's background run (src/import/run.ts), which queues the next itself.
  | { task: "import"; importId: string };

/** Queues the tasks for one stored item. Never throws: the cron covers a failed send. */
export async function queueChecks(env: Env, tasks: ChecksQueueMessage[]): Promise<void> {
  if (tasks.length === 0) return;
  try {
    await env.CHECKS_QUEUE.sendBatch(tasks.map((body) => ({ body })));
  } catch (error) {
    console.error(JSON.stringify({ event: "checks_queue_send_failed", tasks: tasks.map((task) => task.task), error: error instanceof Error ? error.message : "unknown" }));
  }
}

async function runTask(env: Env, task: ChecksQueueMessage): Promise<void> {
  if (task.task === "check_comment") return checkComment(env, task.id, task.sender);
  if (task.task === "check_message") {
    await checkMessage(env, task.id, task.sender, task.translate);
    return;
  }
  if (task.task === "import") return runImportTask(env, task.importId);
  await notifyNewMessages(env, (await livePointer(env)).adminPath);
}

/**
 * Each message is acknowledged on its own, so one task that throws (a D1 error; the checks
 * themselves never throw) is retried without running the others again.
 */
export async function handleChecksBatch(batch: MessageBatch<ChecksQueueMessage>, env: Env): Promise<void> {
  // Nothing writes into D1 while a restore may be overwriting it. The messages come back after a delay;
  // past their last retry they are dropped and the cron, which resumes with maintenance off, covers them.
  if (await maintenanceOn(env)) return batch.retryAll({ delaySeconds: MAINTENANCE_RETRY_SECONDS });
  for (const message of batch.messages) {
    try {
      await runTask(env, message.body);
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "checks_task_failed", task: message.body.task, attempt: message.attempts, error: error instanceof Error ? error.message : "unknown" }));
      message.retry({ delaySeconds: 30 * message.attempts });
    }
  }
}
