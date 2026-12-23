// The queues can have any name, so the Worker goes by what a message carries.

import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { verifyTurnstile } from "../src/auth/turnstile";
import { outboxInsert } from "../src/mail/outbox";

const batchOf = (queue: string, body: unknown) => {
  const message = { id: "m1", timestamp: new Date(), attempts: 1, body, ack: vi.fn(), retry: vi.fn() };
  return { queue, messages: [message], ackAll: vi.fn(), retryAll: vi.fn() };
};
const deliver = (batch: ReturnType<typeof batchOf>) => worker.queue(batch as unknown as MessageBatch, env);

describe("renamed queues", () => {
  it("sends a mail that arrives on a queue of another name", async () => {
    const mail = outboxInsert(env.DB, { kind: "sign_in_code", to: "renamed@x.example", subject: "Your sign-in code is 123456", text: "123456" });
    await mail.statement.run();
    await deliver(batchOf("my-journal-mail", { outboxId: mail.id }));
    expect(await env.DB.prepare("SELECT status FROM mail_outbox WHERE id = ?").bind(mail.id).first("status")).toBe("sent");
  });

  it("drops a message it does not know, once", async () => {
    const batch = batchOf("kaku-mail", { something: "else" });
    await deliver(batch);
    expect(batch.ackAll).toHaveBeenCalledOnce();
  });
});

describe("Cloudflare's test secret", () => {
  it("is refused on a live site and works on a local one", async () => {
    // The generated types know only the local address, and an installed site has its own.
    const liveSite = { ...env, SITE_HOST: "example.com" as typeof env.SITE_HOST };
    await expect(verifyTurnstile(liveSite, "token", "comment", "192.0.2.1")).rejects.toMatchObject({ status: 503 });
    await expect(verifyTurnstile(env, "token", "comment", "192.0.2.1")).resolves.toBeUndefined();
  });
});
