// The optional checks after a comment or contact message is stored (the AI spam check, Akismet and
// translation, from src/checks/run.ts), what their verdict does to the item, and the owner emails.
// These run in waitUntil after the visitor has their answer, and again from the cron for items no
// check could answer, so nothing here may throw into a request.

import { FORMS } from "../config";
import { readSettings, type SettingsGroups } from "../db/settings";
import { runChecks, translateMessage } from "../checks/run";
import type { CheckedKind, CheckInput } from "../checks/types";
import { randomId } from "../lib/crypto";
import { isoBefore } from "../lib/time";
import { type MailKind, queueMail } from "../mail/outbox";
import { recordOp, sendJob } from "../publisher/ops";
import { CONTACT_PAGE_PATH } from "../render/comments";

/** Who the check provider is told sent the item. Empty when the cron re-checks: the IP is never stored. */
export interface SenderMeta {
  ip: string;
  userAgent: string;
}

export const NO_SENDER: SenderMeta = { ip: "", userAgent: "" };

/** Whether any optional check is switched on for this kind of item. */
export function checksOnFor(integrations: SettingsGroups["integrations"], kind: CheckedKind): boolean {
  const key = kind === "comment" ? "comments" : "messages";
  return integrations.aiSpam[key] || integrations.akismet[key];
}

/** The site operation that rebuilds a post's page after one of its comments changed. */
export const commentsChange = (db: D1Database, entryId: string, userId: string | null) => recordOp(db, { kind: "comments", entryId }, `comments:${randomId()}`, userId);

/** True when this address already has an approved comment other than this one. */
export async function isKnownCommenter(db: D1Database, emailHash: string | null, exceptId: string): Promise<boolean> {
  if (!emailHash) return false;
  return (await db.prepare("SELECT 1 FROM comments WHERE email_hash = ? AND status = 'approved' AND id != ? LIMIT 1").bind(emailHash, exceptId).first()) !== null;
}

/**
 * Whether a comment that passed every check goes straight up: always with Hold first comments set
 * to None, and with Always only once this person has an approved comment.
 */
export async function mayPublishWithoutReview(db: D1Database, holdFirst: SettingsGroups["reading"]["comments"]["holdFirst"], emailHash: string | null, commentId: string): Promise<boolean> {
  return holdFirst === "none" || (await isKnownCommenter(db, emailHash, commentId));
}

/** Approves a waiting comment and records the rebuild of its post, in one batch. */
export async function approveWaitingComment(env: Env, commentId: string, entryId: string, spamScore: number | null): Promise<void> {
  const db = env.DB;
  const change = commentsChange(db, entryId, null);
  const [updated] = await db.batch([
    db.prepare("UPDATE comments SET status = 'approved', spam_score = ? WHERE id = ? AND status = 'waiting'").bind(spamScore, commentId),
    ...change.statements,
  ]);
  if ((updated?.meta.changes ?? 0) === 1) await sendJob(env, change.jobId);
}

interface CommentForCheck {
  id: string;
  entry_id: string;
  name: string;
  email: string | null;
  email_hash: string | null;
  body: string;
  status: string;
  path: string | null;
}

/** Runs the optional checks on a waiting comment and moves it by their verdict. */
export async function checkComment(env: Env, commentId: string, sender: SenderMeta): Promise<void> {
  try {
    const db = env.DB;
    const comment = await db
      .prepare("SELECT c.id, c.entry_id, c.name, c.email, c.email_hash, c.body, c.status, (SELECT json_extract(p.data_json, '$.path') FROM entry_publications p WHERE p.id = (SELECT json_extract(value_json, '$') FROM published_state WHERE key = 'entry:' || c.entry_id)) AS path FROM comments c WHERE c.id = ?")
      .bind(commentId)
      .first<CommentForCheck>();
    if (!comment || comment.status !== "waiting") return;
    const input: CheckInput = { kind: "comment", id: comment.id, name: comment.name, email: comment.email, body: comment.body, ip: sender.ip, userAgent: sender.userAgent, permalink: `${env.SITE_ORIGIN}${comment.path ?? "/"}` };
    const verdict = await runChecks(env, input);
    if (verdict.label === "spam") {
      await db.prepare("UPDATE comments SET status = 'spam', spam_score = ? WHERE id = ? AND status = 'waiting'").bind(verdict.score ?? 1, comment.id).run();
      return;
    }
    const holdFirst = (await readSettings(db, "reading")).comments.holdFirst;
    if (verdict.label === "clean" && (await mayPublishWithoutReview(db, holdFirst, comment.email_hash, comment.id))) {
      await approveWaitingComment(env, comment.id, comment.entry_id, verdict.score);
      return;
    }
    // Unsure, held as a first comment, or unchecked: it waits for a person. Unchecked keeps a null
    // score, which is how the cron finds it to try again.
    if (verdict.score !== null) await db.prepare("UPDATE comments SET spam_score = ? WHERE id = ? AND status = 'waiting'").bind(verdict.score, comment.id).run();
  } catch (error) {
    console.error(JSON.stringify({ event: "comment_check_failed", id: commentId, error: error instanceof Error ? error.message : "unknown" }));
  }
}

interface MessageForCheck {
  id: string;
  name: string;
  email: string;
  body: string;
  status: string;
  body_translated: string | null;
}

/**
 * Runs the optional checks and translation on a new contact message. Returns true when the message
 * stays in the inbox (not spam), so the caller can tell the person who gets messages.
 */
export async function checkMessage(env: Env, messageId: string, sender: SenderMeta, translate: boolean): Promise<boolean> {
  try {
    const db = env.DB;
    const message = await db.prepare("SELECT id, name, email, body, status, body_translated FROM messages WHERE id = ?").bind(messageId).first<MessageForCheck>();
    if (!message || message.status !== "new") return false;
    const input: CheckInput = { kind: "message", id: message.id, name: message.name, email: message.email, body: message.body, ip: sender.ip, userAgent: sender.userAgent, permalink: `${env.SITE_ORIGIN}${CONTACT_PAGE_PATH}` };
    const verdict = await runChecks(env, input);
    if (verdict.label === "spam") {
      await db.prepare("UPDATE messages SET status = 'spam', spam_score = ? WHERE id = ? AND status = 'new'").bind(verdict.score ?? 1, message.id).run();
      return false;
    }
    if (verdict.score !== null) await db.prepare("UPDATE messages SET spam_score = ? WHERE id = ?").bind(verdict.score, message.id).run();
    if (translate && message.body_translated === null) {
      const translation = await translateMessage(env, message.body);
      if (translation) await db.prepare("UPDATE messages SET body_translated = ?, language = ? WHERE id = ?").bind(translation.text, translation.language, message.id).run();
    }
    return true;
  } catch (error) {
    console.error(JSON.stringify({ event: "message_check_failed", id: messageId, error: error instanceof Error ? error.message : "unknown" }));
    return false;
  }
}

/** True when a mail of this kind went out within the notify window, so another would be one too many. */
async function notifiedRecently(db: D1Database, kind: MailKind): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM mail_outbox WHERE kind = ? AND created_at > ? LIMIT 1").bind(kind, isoBefore(FORMS.notifyEveryMs)).first()) !== null;
}

async function ownerAddresses(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare("SELECT email FROM users WHERE role = 'owner' AND disabled_at IS NULL").all<{ email: string }>();
  return results.map((row) => row.email);
}

/** The person Email and forms names for new messages, or every owner when none is named or they can no longer sign in. */
async function messageRecipients(db: D1Database): Promise<string[]> {
  const notifyUserId = (await readSettings(db, "email")).notifyUserId;
  if (notifyUserId) {
    const person = await db.prepare("SELECT email FROM users WHERE id = ? AND role IN ('owner', 'editor') AND disabled_at IS NULL").bind(notifyUserId).first<{ email: string }>();
    if (person) return [person.email];
  }
  return ownerAddresses(db);
}

/**
 * Tells the person who gets messages that one arrived, at most once an hour. The email holds no part
 * of the message: it is visitor-written text, and the admin is where it is read.
 */
export async function notifyNewMessage(env: Env, adminPath: string): Promise<void> {
  if (await notifiedRecently(env.DB, "contact_message")) return;
  const title = (await readSettings(env.DB, "general")).title;
  for (const to of await messageRecipients(env.DB)) {
    await queueMail(env, { kind: "contact_message", to, subject: `New message on ${title}`, text: `Someone wrote to you through the contact form on ${title}.\n\nRead it in Messages: ${env.SITE_ORIGIN}${adminPath}/messages\n` });
  }
}

/** Tells every owner that comments are waiting, at most once an hour and only for comments newer than the last email. */
export async function notifyWaitingComments(env: Env, adminPath: string): Promise<void> {
  const db = env.DB;
  if (!(await readSettings(db, "reading")).comments.notifyOwners) return;
  if (await notifiedRecently(db, "comments_waiting")) return;
  const last = await db.prepare("SELECT MAX(created_at) AS at FROM mail_outbox WHERE kind = 'comments_waiting'").first<{ at: string | null }>();
  const fresh = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'waiting' AND created_at > ?").bind(last?.at ?? "").first<{ n: number }>();
  if (!fresh?.n) return;
  const waiting = (await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'waiting'").first<{ n: number }>())?.n ?? 0;
  const title = (await readSettings(db, "general")).title;
  const noun = waiting === 1 ? "1 comment is" : `${waiting} comments are`;
  for (const to of await ownerAddresses(db)) {
    await queueMail(env, { kind: "comments_waiting", to, subject: `Comments waiting on ${title}`, text: `${noun} waiting for approval on ${title}.\n\nReview them in Messages › Comments: ${env.SITE_ORIGIN}${adminPath}/messages\n` });
  }
}
