// Outgoing mail. A request writes an outbox row and nudges the mail queue, so no answer ever waits
// on delivery and the time taken does not depend on whether an address is known. The row is the
// record; the queue message carries only its id. Bodies can hold sign-in codes and invite links, so
// a body is blanked as soon as it is sent, and the Cron Trigger deletes rows after a day.

import type { SqlCondition } from "../db/audit";
import { KEEP, DAY_MS } from "../config";
import { readSettings } from "../db/settings";
import { randomId } from "../lib/crypto";
import { monthKey } from "../lib/month";
import { isoBefore, nowIso } from "../lib/time";

export type MailKind = "sign_in_code" | "invite" | "new_device" | "comments_waiting" | "contact_message" | "email_change" | "email_change_notice";

export interface OutgoingMail {
  kind: MailKind;
  to: string;
  subject: string;
  text: string;
  relatedId?: string;
}

export interface MailQueueMessage {
  outboxId: string;
}

/** With `onlyIf`, the row is written only while the condition holds; delivery skips a mail that has no row. */
export function outboxInsert(db: D1Database, mail: OutgoingMail, onlyIf: SqlCondition = { sql: "1", bindings: [] }): { id: string; statement: D1PreparedStatement } {
  const id = randomId();
  const statement = db
    .prepare(`INSERT INTO mail_outbox (id, kind, to_address, subject, body_text, related_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${onlyIf.sql}`)
    .bind(id, mail.kind, mail.to, mail.subject, mail.text, mail.relatedId ?? null, nowIso(), ...onlyIf.bindings);
  return { id, statement };
}

export async function queueMail(env: Env, mail: OutgoingMail): Promise<string> {
  const { id, statement } = outboxInsert(env.DB, mail);
  await statement.run();
  await env.MAIL_QUEUE.send({ outboxId: id } satisfies MailQueueMessage);
  return id;
}

/**
 * Tells the mail queue about rows a request has already stored. A failure here is only logged: the
 * request's work is done, and the cron sends every row that is still queued.
 */
export async function nudgeMailQueue(env: Env, outboxIds: string[]): Promise<void> {
  try {
    await env.MAIL_QUEUE.sendBatch(outboxIds.map((outboxId) => ({ body: { outboxId } })));
  } catch (error) {
    console.error(JSON.stringify({ event: "mail_queue_send_failed", message: error instanceof Error ? error.message : String(error) }));
  }
}

interface OutboxRow {
  id: string;
  kind: MailKind;
  to_address: string;
  subject: string;
  body_text: string;
  status: string;
  related_id: string | null;
}

/**
 * The address every mail comes from: noreply@ the site's own domain, without "www.". It follows from
 * the site's address, so nobody has to choose it and it cannot disagree with the site. The installer
 * turns Email Sending on for the same domain. MAIL_DOMAIN applies only while the site is on its
 * workers.dev address, because Cloudflare cannot send from workers.dev; once the owner connects a
 * domain, mail follows it even if MAIL_DOMAIN was left set.
 */
export const senderAddress = (siteHost: string, mailDomain = ""): string =>
  `noreply@${(siteHost.endsWith(".workers.dev") && mailDomain.trim()) || siteHost.replace(/^www\./, "")}`;

/**
 * Blanks what a finished mail said. A sign-in code is in its subject too, so phones show it in the
 * notification, and codes are otherwise stored only as hashes.
 */
const BLANK_CONTENT = "body_text = '', subject = CASE WHEN kind = 'sign_in_code' THEN 'Your sign-in code' ELSE subject END";

/** Sends one queued mail. Throws on a delivery failure so the queue retries it. */
export async function deliverOutboxMail(env: Env, outboxId: string): Promise<void> {
  // The lease expires if the consumer stops. It also guards the completion
  // update, so an old attempt cannot clear a newer consumer's claim.
  const until = new Date(Date.now() + 120_000).toISOString();
  const row = await env.DB.prepare(`UPDATE mail_outbox SET sending_until = ?
    WHERE id = ? AND status = 'queued' AND (sending_until IS NULL OR sending_until < ?)
    RETURNING id, kind, to_address, subject, body_text, status, related_id`).bind(until, outboxId, nowIso()).first<OutboxRow>();
  if (!row || row.status !== "queued") return;
  try {
    await env.EMAIL.send({ from: { email: senderAddress(env.SITE_HOST, env.MAIL_DOMAIN), name: "Kaku" }, to: row.to_address, subject: row.subject, text: row.body_text });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "Send failed";
    await env.DB.prepare("UPDATE mail_outbox SET attempts = attempts + 1, error = ?, sending_until = NULL WHERE id = ? AND sending_until = ?").bind(message, row.id, until).run();
    throw error;
  }
  const statements = [env.DB.prepare(`UPDATE mail_outbox SET status = 'sent', sent_at = ?, ${BLANK_CONTENT}, error = NULL, sending_until = NULL WHERE id = ? AND sending_until = ?`).bind(nowIso(), row.id, until)];
  if (row.kind === "invite" && row.related_id) statements.push(env.DB.prepare("UPDATE invites SET delivery_status = 'sent' WHERE id = ? AND EXISTS (SELECT 1 FROM mail_outbox WHERE id = ? AND status = 'sent')").bind(row.related_id, row.id));
  const [sent] = await env.DB.batch(statements);
  if (sent?.meta.changes) await countSentMail(env, row.kind);
}

/** The monthly_counts name under which sent mail of one kind is counted. */
export const sentMailCountName = (kind: MailKind): string => `mail_sent:${kind}`;
/**
 * All sent mail by UTC month, which is how Cloudflare bills Email Sending; the per-kind counts follow
 * the site's time zone, as Settings › Email shows them.
 */
export const SENT_MAIL_UTC_COUNT = "mail_sent_utc";

/**
 * Adds one to this month's count of sent mail of this kind (Settings › Email, "This month"), and to
 * the UTC month's total for the Cloudflare usage panel. It runs
 * after the row is marked sent and swallows its own failure: a lost count must never make the queue
 * send the same mail again.
 */
async function countSentMail(env: Env, kind: MailKind): Promise<void> {
  try {
    const { timeZone } = await readSettings(env.DB, "general");
    const bump = "INSERT INTO monthly_counts (month, name, count) VALUES (?, ?, 1) ON CONFLICT (month, name) DO UPDATE SET count = count + 1";
    await env.DB.batch([env.DB.prepare(bump).bind(monthKey(timeZone), sentMailCountName(kind)), env.DB.prepare(bump).bind(monthKey("UTC"), SENT_MAIL_UTC_COUNT)]);
  } catch (error) {
    console.error(JSON.stringify({ event: "mail_count_failed", kind, message: error instanceof Error ? error.message : String(error) }));
  }
}

/** Marks a mail failed after the queue has given up on it, and shows it in Users for invites. */
export async function markOutboxFailed(env: Env, outboxId: string): Promise<void> {
  const row = await env.DB.prepare(`UPDATE mail_outbox SET status = 'failed', ${BLANK_CONTENT} WHERE id = ? AND status = 'queued' AND sending_until IS NULL RETURNING kind, related_id`).bind(outboxId).first<{ kind: MailKind; related_id: string | null }>();
  if (row?.kind === "invite" && row.related_id) await env.DB.prepare("UPDATE invites SET delivery_status = 'failed' WHERE id = ?").bind(row.related_id).run();
}

export async function handleMailBatch(batch: MessageBatch<MailQueueMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      await deliverOutboxMail(env, message.body.outboxId);
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "mail_send_failed", outboxId: message.body.outboxId, attempt: message.attempts, message: error instanceof Error ? error.message : String(error) }));
      if (message.attempts >= 3) {
        await markOutboxFailed(env, message.body.outboxId);
        message.ack();
      } else message.retry({ delaySeconds: 30 * message.attempts });
    }
  }
}

export const outboxCleanupStatement = (db: D1Database): D1PreparedStatement =>
  db.prepare("DELETE FROM mail_outbox WHERE created_at < ?").bind(isoBefore(KEEP.mailOutboxDays * DAY_MS));

/**
 * Re-sends queue messages for rows still queued a while after they were written, which covers a
 * queue send that failed after the row was stored. Delivery checks the row's status, so a message
 * that does arrive twice sends at most once more.
 */
export async function redispatchStuckMail(env: Env, olderThanMs: number, limit: number): Promise<void> {
  const { results } = await env.DB.prepare("SELECT id FROM mail_outbox WHERE status = 'queued' AND (sending_until IS NULL OR sending_until < ?) AND created_at < ? AND created_at > ? ORDER BY created_at LIMIT ?")
    .bind(nowIso(), isoBefore(olderThanMs), isoBefore(KEEP.mailOutboxDays * DAY_MS), limit)
    .all<{ id: string }>();
  if (results.length > 0) await env.MAIL_QUEUE.sendBatch(results.map((row) => ({ body: { outboxId: row.id } satisfies MailQueueMessage })));
}
