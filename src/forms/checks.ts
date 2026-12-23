// The optional checks after a comment or contact message is stored (the AI spam check, Akismet and
// translation, from src/checks/run.ts), what their verdict does to the item, and the owner emails.
// These run from the checks queue after the visitor has their answer (src/forms/checks-queue.ts), and
// again from the cron for items no check could answer, so nothing here throws.

import { auditStatement } from "../db/audit";
import { readSettings, type SettingsGroups } from "../db/settings";
import { runChecks, translateMessage } from "../checks/run";
import type { CheckedKind, CheckInput } from "../checks/types";
import { randomId } from "../lib/crypto";
import { recordOp, sendJob } from "../publisher/ops";
import { CONTACT_PAGE_PATH } from "../render/comments";

/**
 * Who the check provider is told sent the item. It travels in the checks queue message only; the
 * IP is never stored, so the cron re-checks with NO_SENDER and Akismet sits that run out.
 */
export interface SenderMeta {
  ip: string;
  userAgent: string;
}

export const NO_SENDER: SenderMeta = { ip: "", userAgent: "" };

/** The visitor's address and browser, only when Akismet checks this kind of item: nothing else uses them. */
export const senderFor = (integrations: SettingsGroups["integrations"], kind: CheckedKind, sender: SenderMeta): SenderMeta => (integrations.akismet[kind === "comment" ? "comments" : "messages"] ? sender : NO_SENDER);

/** Whether any optional check is switched on for this kind of item. */
export function checksOnFor(integrations: SettingsGroups["integrations"], kind: CheckedKind): boolean {
  const key = kind === "comment" ? "comments" : "messages";
  return integrations.aiSpam[key] || integrations.akismet[key];
}

/** The site operation that rebuilds a post's page after one of its comments changed. */
export const commentsChange = (db: D1Database, entryId: string, userId: string | null) => recordOp(db, { kind: "comments", entryId }, `comments:${randomId()}`, userId);

/**
 * True when this person already has an approved comment other than this one. As in WordPress, a
 * person is the name and the address together, so someone who knows a regular's address still
 * waits under another name. Comments stored before names were hashed have no name hash and match
 * nobody, so their authors have one comment held again.
 */
export async function isKnownCommenter(db: D1Database, emailHash: string | null, nameHash: string | null, exceptId: string): Promise<boolean> {
  if (!emailHash || !nameHash) return false;
  return (await db.prepare("SELECT 1 FROM comments WHERE email_hash = ? AND name_hash = ? AND status = 'approved' AND id != ? LIMIT 1").bind(emailHash, nameHash, exceptId).first()) !== null;
}

/**
 * Whether a comment that passed every check goes straight up: always with Hold first comments set
 * to None, and with Always only once this person has an approved comment.
 */
export async function mayPublishWithoutReview(db: D1Database, holdFirst: SettingsGroups["reading"]["comments"]["holdFirst"], emailHash: string | null, nameHash: string | null, commentId: string): Promise<boolean> {
  return holdFirst === "none" || (await isKnownCommenter(db, emailHash, nameHash, commentId));
}

/**
 * The audit row for what the checks decided on their own: no person, and `:check` after the id. It is
 * written only while the item still has the status the change beside it needs.
 */
const checkVerdict = (db: D1Database, table: "comments" | "messages", action: string, id: string, status: string): D1PreparedStatement =>
  auditStatement(db, { userId: null, action, target: `${id}:check`, outcome: "done" }, { sql: `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND status = ?)`, bindings: [id, status] });

/** Approves a waiting comment and records the rebuild of its post, in one batch. */
export async function approveWaitingComment(env: Env, commentId: string, entryId: string, spamScore: number | null): Promise<void> {
  const db = env.DB;
  const change = commentsChange(db, entryId, null);
  const [, updated] = await db.batch([
    checkVerdict(db, "comments", "comment_approved", commentId, "waiting"),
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
  name_hash: string | null;
  body: string;
  status: string;
  path: string | null;
}

/** Runs the optional checks on a waiting comment and moves it by their verdict. */
export async function checkComment(env: Env, commentId: string, sender: SenderMeta): Promise<void> {
  try {
    const db = env.DB;
    const comment = await db
      .prepare("SELECT c.id, c.entry_id, c.name, c.email, c.email_hash, c.name_hash, c.body, c.status, (SELECT json_extract(p.data_json, '$.path') FROM entry_publications p WHERE p.id = (SELECT json_extract(value_json, '$') FROM published_state WHERE key = 'entry:' || c.entry_id)) AS path FROM comments c WHERE c.id = ?")
      .bind(commentId)
      .first<CommentForCheck>();
    if (!comment || comment.status !== "waiting") return;
    const input: CheckInput = { kind: "comment", id: comment.id, name: comment.name, email: comment.email, body: comment.body, ip: sender.ip, userAgent: sender.userAgent, permalink: `${env.SITE_ORIGIN}${comment.path ?? "/"}` };
    const verdict = await runChecks(env, input);
    if (verdict.label === "spam") {
      await db.batch([
        checkVerdict(db, "comments", "comment_marked_spam", comment.id, "waiting"),
        db.prepare("UPDATE comments SET status = 'spam', spam_score = ? WHERE id = ? AND status = 'waiting'").bind(verdict.score ?? 1, comment.id),
      ]);
      return;
    }
    const holdFirst = (await readSettings(db, "reading")).comments.holdFirst;
    if (verdict.label === "clean" && (await mayPublishWithoutReview(db, holdFirst, comment.email_hash, comment.name_hash, comment.id))) {
      await approveWaitingComment(env, comment.id, comment.entry_id, verdict.score);
      return;
    }
    // Unsure, held as a first comment, or unchecked: it waits for a person. Unchecked always has a
    // null score (src/checks/run.ts), which is how the cron finds it to try again.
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
      await db.batch([
        checkVerdict(db, "messages", "message_marked_spam", message.id, "new"),
        db.prepare("UPDATE messages SET status = 'spam', spam_score = ? WHERE id = ? AND status = 'new'").bind(verdict.score ?? 1, message.id),
      ]);
      return false;
    }
    if (verdict.score !== null) await db.prepare("UPDATE messages SET spam_score = ? WHERE id = ?").bind(verdict.score, message.id).run();
    if (translate && message.body_translated === null) {
      const translation = await translateMessage(env, message.body);
      if (translation) await db.prepare("UPDATE messages SET body_translated = ?, language = ?, translated_by = ? WHERE id = ?").bind(translation.text, translation.language, translation.provider, message.id).run();
    }
    return true;
  } catch (error) {
    console.error(JSON.stringify({ event: "message_check_failed", id: messageId, error: error instanceof Error ? error.message : "unknown" }));
    return false;
  }
}
