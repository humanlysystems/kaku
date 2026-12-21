// Kaku Worker entry point: the request handler, the queue consumers, the Cron Trigger and the
// Durable Object classes.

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
      return await handleRequest(request, env, ctx);
    } catch (error) {
      return withHeaders(errorResponse(error), { ...PUBLIC_HEADERS, "Cache-Control": "no-store" });
    }
  },

  async queue(batch, env): Promise<void> {
    if (batch.queue === "kaku-mail") return handleMailBatch(batch as MessageBatch<MailQueueMessage>, env);
    if (batch.queue === "kaku-publish") return handlePublishBatch(batch as MessageBatch<PublishMessage>, env);
    if (batch.queue === "kaku-checks") return handleChecksBatch(batch as MessageBatch<ChecksQueueMessage>, env);
    console.error(JSON.stringify({ message: "message from an unknown queue", queue: batch.queue }));
    batch.ackAll();
  },

  async scheduled(controller, env): Promise<void> {
    await runCron(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
