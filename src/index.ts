// Kaku Worker entry point: the request handler, the queue consumers, the Cron Trigger and the
// Durable Object classes.

import { logFailure, taskFailure } from "./lib/log";
import { atKeptAddress } from "./address";
import { handleRequest } from "./app";
import { runCron } from "./cron";
import { PUBLIC_HEADERS, withHeaders } from "./http/headers";
import { errorResponse } from "./http/respond";
import { type ChecksQueueMessage, handleChecksBatch } from "./forms/checks-queue";
import { handleMailBatch, type MailQueueMessage } from "./mail/outbox";
import { handlePublishBatch } from "./publisher/dispatch";
import type { PublishMessage } from "./publisher/ops";

export { Limiter } from "./limiter";
export { Publisher } from "./publisher/publisher";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await handleRequest(request, env, {
        waitUntil: (work) => ctx.waitUntil(work.catch((error) => taskFailure("background_task_failed", error))),
      });
    } catch (error) {
      return withHeaders(errorResponse(error), { ...PUBLIC_HEADERS, "Cache-Control": "no-store" });
    }
  },

  async queue(batch, workerEnv): Promise<void> {
    try {
      const env = await atKeptAddress(workerEnv);
      // Whoever installs Kaku can rename the queues, so what a message carries says which queue it came
      // from. Each queue holds one kind of message, so the first speaks for the batch.
      const first = batch.messages[0]?.body;
      const carries = (field: string): boolean => typeof first === "object" && first !== null && field in first;
      if (carries("outboxId")) return await handleMailBatch(batch as MessageBatch<MailQueueMessage>, env);
      if (carries("jobId")) return await handlePublishBatch(batch as MessageBatch<PublishMessage>, env);
      if (carries("task")) return await handleChecksBatch(batch as MessageBatch<ChecksQueueMessage>, env);
      logFailure("unknown_queue_message");
      batch.ackAll();
    } catch (error) {
      taskFailure("queue_failed", error);
    }
  },

  async scheduled(controller, env): Promise<void> {
    try {
      await runCron(await atKeptAddress(env), controller.scheduledTime);
    } catch (error) {
      taskFailure("cron_failed", error);
    }
  },
} satisfies ExportedHandler<Env>;
