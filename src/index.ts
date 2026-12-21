// Kaku Worker entry point: the request handler, the queue consumers, the Cron Trigger and the
// Durable Object classes.

import { handleRequest } from "./app";
import { runCron } from "./cron";
import { PUBLIC_HEADERS, withHeaders } from "./http/headers";
import { errorResponse } from "./http/respond";
import { handleMailBatch, type MailQueueMessage } from "./mail/outbox";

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
    // Deferred: the kaku-publish consumer hands jobs to the Publisher in the publishing milestone.
    // Until then messages are retried, and publish_jobs rows remain the record either way.
    batch.retryAll();
  },

  async scheduled(controller, env): Promise<void> {
    await runCron(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
