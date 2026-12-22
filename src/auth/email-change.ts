// Changing a person's sign-in email. The request (from a recent sign-in) stores a random token as a
// hash, mails a one-time link to the NEW address and a notice to the OLD one. Opening the link and
// confirming proves the new mailbox is theirs; only then does the address change, and every other
// session of the account ends. Stored the way invites are (src/auth/invites.ts): the link works once,
// within 24 hours, and anything unexpected at confirm time refuses the change rather than guessing.

import { EMAIL_CHANGE_TTL_MS } from "../config";
import type { SqlCondition } from "../db/audit";
import { randomId, randomToken, sha256Hex } from "../lib/crypto";
import { isoAfter, nowIso } from "../lib/time";
import { type OutgoingMail, outboxInsert } from "../mail/outbox";

/** The token in the confirm link: the same alphabet and length bounds as an invite token. */
export const EMAIL_CHANGE_TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

/** The link travels in the fragment, which browsers never send to the server or in Referer headers. */
export const emailChangeLink = (env: Env, adminPath: string, token: string): string => `${env.SITE_ORIGIN}${adminPath}/confirm-email#${token}`;

export interface EmailChangeRequest {
  userId: string;
  /** The session asking. */
  sessionTokenHash: string;
  oldEmail: string;
  newEmail: string;
  adminPath: string;
  siteName: string;
}

/**
 * True when the address belongs to another account or to an invite that can still be accepted. An
 * open invite counts because accepting it creates an account with that address.
 */
const addressTaken = async (db: D1Database, email: string): Promise<boolean> =>
  Boolean(
    await db
      .prepare("SELECT 1 FROM users WHERE lower(email) = lower(?) UNION ALL SELECT 1 FROM invites WHERE lower(email) = lower(?) AND used_at IS NULL AND expires_at > ? LIMIT 1")
      .bind(email, email, nowIso())
      .first(),
  );

/** The mail to the new address: a confirm link, or a notice that nothing changed when the address is taken. */
function newAddressMail(env: Env, request: EmailChangeRequest, taken: boolean, token: string, id: string): OutgoingMail {
  if (taken) {
    return {
      kind: "email_change_notice",
      to: request.newEmail,
      subject: `Someone tried to use this address on ${request.siteName}`,
      text: `Someone tried to use this address for a Kaku account on ${request.siteName}. Nothing changed.\n\nIf you were not expecting this, you can ignore it.\n`,
      relatedId: id,
    };
  }
  return {
    kind: "email_change",
    to: request.newEmail,
    subject: `Confirm your new email for ${request.siteName}`,
    text: `Someone signed in to ${request.siteName} asked to use this address to sign in.\n\nOpen this link within 24 hours to confirm it:\n${emailChangeLink(env, request.adminPath, token)}\n\nThe link works once. Until it is opened, the account keeps its current address. If you were not expecting this, you can ignore it.\n`,
    relatedId: id,
  };
}

/**
 * Queues the mails and, when the address is free, stores the change; any earlier unused request of
 * the same person is replaced either way. Returns the request id, or null when the session ended
 * meanwhile (Log out everywhere): what ended it cancelled the changes it could see, not this one. An address that another account or
 * an open invite holds gets a short notice instead of a link, and the caller answers exactly as for a
 * free address, so the form never tells a signed-in person which addresses have accounts.
 */
export async function requestEmailChange(env: Env, request: EmailChangeRequest): Promise<string | null> {
  const taken = await addressTaken(env.DB, request.newEmail);
  const token = randomToken();
  const id = randomId();
  const sessionLive: SqlCondition = { sql: "EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND ended_at IS NULL)", bindings: [request.sessionTokenHash] };
  const newMail = outboxInsert(env.DB, newAddressMail(env, request, taken, token, id), sessionLive);
  // The old address hears about every request, taken or not, so its inbox does not reveal the difference either.
  const notice: OutgoingMail = {
    kind: "email_change_notice",
    to: request.oldEmail,
    subject: `Your sign-in email for ${request.siteName} may change`,
    text: `At ${new Date().toUTCString()} your account on ${request.siteName} asked to sign in with ${request.newEmail} from now on.\n\nNothing changes until someone opens the link sent to that address. If this was not you, sign in, check your passkeys and use Log out everywhere, then ask an owner for help.\n`,
    relatedId: id,
  };
  const noticeMail = outboxInsert(env.DB, notice, sessionLive);
  const store = taken
    ? []
    : [
        env.DB.prepare(`INSERT INTO email_changes (id, user_id, old_email, new_email, token_hash, expires_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${sessionLive.sql}`).bind(
          id,
          request.userId,
          request.oldEmail,
          request.newEmail,
          await sha256Hex(token),
          isoAfter(EMAIL_CHANGE_TTL_MS),
          nowIso(),
          ...sessionLive.bindings,
        ),
      ];
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE email_changes SET used_at = ? WHERE user_id = ? AND used_at IS NULL").bind(nowIso(), request.userId),
    ...store,
    newMail.statement,
    noticeMail.statement,
  ]);
  if (!results.at(-1)?.meta.changes) return null;
  await env.MAIL_QUEUE.sendBatch([{ body: { outboxId: newMail.id } }, { body: { outboxId: noticeMail.id } }]);
  return id;
}

/** The notice to the address a confirmed change replaced. */
export const emailChangedNotice = (siteName: string, oldEmail: string, newEmail: string): OutgoingMail => ({
  kind: "email_change_notice",
  to: oldEmail,
  subject: `Your sign-in email for ${siteName} changed`,
  text: `At ${new Date().toUTCString()} your account on ${siteName} changed its sign-in email to ${newEmail}. Every other session of the account was signed out.\n\nIf this was not you, ask an owner for help at once.\n`,
});

export type EmailChangeOutcome = { ok: true; userId: string; oldEmail: string; newEmail: string } | { ok: false; reason: "invalid" | "stale" | "taken" };

/**
 * Spends the token and changes the address. The token is marked used in the statement that reads it,
 * so two confirmations cannot both pass. The change is then refused when the account is gone or
 * disabled, when its address changed since the request (an older link must not undo a newer change),
 * or when another account or an open invite took the new address meanwhile; the update itself repeats those checks, so
 * nothing between the read and the write can slip past them.
 */
export async function confirmEmailChange(db: D1Database, token: string): Promise<EmailChangeOutcome> {
  if (!EMAIL_CHANGE_TOKEN.test(token)) return { ok: false, reason: "invalid" };
  const now = nowIso();
  const change = await db
    .prepare("UPDATE email_changes SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id, old_email, new_email")
    .bind(now, await sha256Hex(token), now)
    .first<{ user_id: string; old_email: string; new_email: string }>();
  if (!change) return { ok: false, reason: "invalid" };
  if (await addressTaken(db, change.new_email)) return { ok: false, reason: "taken" };
  try {
    const updated = await db
      .prepare(
        `UPDATE users SET email = ? WHERE id = ? AND email = ? AND disabled_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM users other WHERE lower(other.email) = lower(?) AND other.id != ?)
         RETURNING id`,
      )
      .bind(change.new_email, change.user_id, change.old_email, change.new_email, change.user_id)
      .first<{ id: string }>();
    if (!updated) return { ok: false, reason: "stale" };
  } catch (error) {
    // The unique index on lower(email) is the last guard against a race with an invite being accepted.
    if (error instanceof Error && /UNIQUE/i.test(error.message)) return { ok: false, reason: "taken" };
    throw error;
  }
  return { ok: true, userId: change.user_id, oldEmail: change.old_email, newEmail: change.new_email };
}
