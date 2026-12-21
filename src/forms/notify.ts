// The owner emails about the public forms: "comments waiting" and "new message", each at most once
// an hour and only when something arrived since the last one. The watermark lives in site_state
// rather than in mail_outbox, whose rows are deleted after a day, so a comment that waits for weeks
// is announced once, not again every day. Taking the hourly slot changes that row, so of two runs at
// the same moment (the checks queue and the cron) only one sends.

import { FORMS } from "../config";
import { readSettings } from "../db/settings";
import { claimSiteState, notifiedKey, readSiteState } from "../db/site-state";
import { type MailKind, queueMail } from "../mail/outbox";
import { nowIso } from "../lib/time";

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
 * Takes this hour's slot for a kind of notification when items arrived after the last one.
 * `countSince` counts the items newer than the watermark (all of them before the first email).
 * True when this caller should send. A send that fails after the claim is not retried: the next
 * email covers what arrived since, and the admin's Messages count shows everything waiting.
 */
async function claimNotification(db: D1Database, kind: MailKind, countSince: (watermark: string) => Promise<number>): Promise<boolean> {
  const key = notifiedKey(kind);
  const last = await readSiteState(db, key);
  if (last !== null && Date.parse(last) > Date.now() - FORMS.notifyEveryMs) return false;
  if ((await countSince(last ?? "")) === 0) return false;
  return claimSiteState(db, key, last, nowIso());
}

const countWhere = async (db: D1Database, sql: string, watermark: string): Promise<number> => (await db.prepare(sql).bind(watermark).first<{ n: number }>())?.n ?? 0;

/**
 * Tells the person who gets messages that one arrived. The email holds no part of the message: it
 * is visitor-written text, and the admin is where it is read. Messages already moved to Spam do not count.
 */
export async function notifyNewMessages(env: Env, adminPath: string): Promise<void> {
  const db = env.DB;
  if (!(await claimNotification(db, "contact_message", (watermark) => countWhere(db, "SELECT COUNT(*) AS n FROM messages WHERE status = 'new' AND created_at > ?", watermark)))) return;
  const title = (await readSettings(db, "general")).title;
  for (const to of await messageRecipients(db)) {
    await queueMail(env, { kind: "contact_message", to, subject: `New message on ${title}`, text: `Someone wrote to you through the contact form on ${title}.\n\nRead it in Messages: ${env.SITE_ORIGIN}${adminPath}/messages\n` });
  }
}

/** Tells every owner that comments are waiting, when Reading has the notice on. */
export async function notifyWaitingComments(env: Env, adminPath: string): Promise<void> {
  const db = env.DB;
  if (!(await readSettings(db, "reading")).comments.notifyOwners) return;
  if (!(await claimNotification(db, "comments_waiting", (watermark) => countWhere(db, "SELECT COUNT(*) AS n FROM comments WHERE status = 'waiting' AND created_at > ?", watermark)))) return;
  const waiting = (await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'waiting'").first<{ n: number }>())?.n ?? 0;
  const title = (await readSettings(db, "general")).title;
  const noun = waiting === 1 ? "1 comment is" : `${waiting} comments are`;
  for (const to of await ownerAddresses(db)) {
    await queueMail(env, { kind: "comments_waiting", to, subject: `Comments waiting on ${title}`, text: `${noun} waiting for approval on ${title}.\n\nReview them in Messages › Comments: ${env.SITE_ORIGIN}${adminPath}/messages\n` });
  }
}
