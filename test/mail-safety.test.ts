import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { errorResponse } from "../src/http/respond";
import { deliverOutboxMail, handleMailBatch, outboxInsert, type MailQueueMessage } from "../src/mail/outbox";

const withSender = (send: (message: { subject: string; text: string }) => Promise<unknown>): Env =>
  new Proxy(env, { get: (target, key) => key === "EMAIL" ? { send } : Reflect.get(target, key) });

const notification = { kind: "contact_message", to: "writer@site.example", subject: "News from 東京", text: "Dear writer,\n\nHere is your update." } as const;

describe("private error details", () => {
  it("reports unexpected exceptions without exposing their name, stack, message or thrown string", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const marker = "private-fixture@site.example";
      for (const error of [Object.assign(new Error(marker), { name: marker, stack: marker }), marker]) {
        const response = errorResponse(error);
        expect(response.status).toBe(500);
        expect(await response.text()).not.toContain(marker);
      }
      expect(log).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(log.mock.calls)).toContain("unhandled_error");
      expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
    } finally {
      log.mockRestore();
    }
  });

  it("keeps queue and cron failures retryable without propagating database details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = { get DB() { throw new Error("private storage details"); } } as unknown as Env;
    try {
      await expect(worker.queue({} as MessageBatch, broken)).rejects.toThrow(/^queue_failed$/);
      await expect(worker.scheduled({} as ScheduledController, broken)).rejects.toThrow(/^cron_failed$/);
      expect(JSON.stringify(log.mock.calls)).not.toContain("private storage details");
    } finally {
      log.mockRestore();
    }
  });

  it("keeps provider text out of logs and retry records, and still delivers on retry", async () => {
    const row = outboxInsert(env.DB, notification);
    await row.statement.run();
    const read = () => env.DB.prepare("SELECT status, attempts, error FROM mail_outbox WHERE id = ?").bind(row.id).first();
    const marker = "private provider detail";
    const retry = vi.fn();
    const batch = { messages: [{ body: { outboxId: row.id }, attempts: 1, retry, ack: vi.fn() }] } as unknown as MessageBatch<MailQueueMessage>;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await handleMailBatch(batch, withSender(async () => { throw new Error(marker); }));
      expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
      expect(JSON.stringify(log.mock.calls)).toContain("mail_send_failed");
      expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
      expect(await read()).toEqual({ status: "queued", attempts: 1, error: "Send failed" });
    } finally {
      log.mockRestore();
    }
    const send = vi.fn(async () => ({}));
    await deliverOutboxMail(withSender(send), row.id);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ subject: notification.subject, text: notification.text }));
    expect(await read()).toEqual({ status: "sent", attempts: 1, error: null });
  });
});

it("keeps subjects on one line at insertion and delivery, including legacy mail, without changing body text", async () => {
  const subject = "News\r\nfrom\n東京\r2027\u0085on\u2028a\u2029Monday\u0000morning";
  const expected = "News from 東京 2027 on a Monday morning";
  const row = outboxInsert(env.DB, { ...notification, subject });
  await row.statement.run();
  expect(await env.DB.prepare("SELECT subject FROM mail_outbox WHERE id = ?").bind(row.id).first("subject")).toBe(expected);
  await env.DB.prepare("UPDATE mail_outbox SET subject = ? WHERE id = ?").bind(subject, row.id).run();
  const send = vi.fn(async () => ({}));
  await deliverOutboxMail(withSender(send), row.id);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ subject: expected, text: notification.text }));
});
