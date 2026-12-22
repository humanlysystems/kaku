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
import { sessionLive } from "./sessions";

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
 * meanwhile (Log out everywhere): what ended it cancelled the changes it could see, not this one. An
 * address that another account or an open invite holds gets a short notice instead of a link, and the
 * caller answers exactly as for a free address, so the form never tells a signed-in person which
 * addresses have accounts. `record` gives the audit row, stored in the same batch as the request.
 */
export async function requestEmailChange(env: Env, request: EmailChangeRequest, record: (id: string, onlyIf: SqlCondition) => D1PreparedStatement): Promise<string | null> {
  const taken = await addressTaken(env.DB, request.newEmail);
  const token = randomToken();
  const id = randomId();
  const asking = sessionLive(request.sessionTokenHash);
  const newMail = outboxInsert(env.DB, newAddressMail(env, request, taken, token, id), asking);
  // The old address hears about every request, taken or not, so its inbox does not reveal the difference either.
  const notice: OutgoingMail = {
    kind: "email_change_notice",
    to: request.oldEmail,
    subject: `Your sign-in email for ${request.siteName} may change`,
    text: `At ${new Date().toUTCString()} your account on ${request.siteName} asked to sign in with ${request.newEmail} from now on.\n\nNothing changes until someone opens the link sent to that address. If this was not you, sign in, check your passkeys and use Sign out everywhere else under Your account, then ask an owner for help.\n`,
    relatedId: id,
  };
  const noticeMail = outboxInsert(env.DB, notice, asking);
  const store = taken
    ? []
    : [
        env.DB.prepare(`INSERT INTO email_changes (id, user_id, old_email, new_email, token_hash, expires_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${asking.sql}`).bind(
          id,
          request.userId,
          request.oldEmail,
          request.newEmail,
          await sha256Hex(token),
          isoAfter(EMAIL_CHANGE_TTL_MS),
          nowIso(),
          ...asking.bindings,
        ),
      ];
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE email_changes SET used_at = ? WHERE user_id = ? AND used_at IS NULL").bind(nowIso(), request.userId),
    ...store,
    record(id, asking),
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

export interface ConfirmedEmailChange {
  userId: string;
  oldEmail: string;
  newEmail: string;
}

export type EmailChangeOutcome = ({ ok: true } & ConfirmedEmailChange) | { ok: false; reason: "invalid" | "stale" | "taken" };

/**
 * Changes the address and spends the token in one batch, together with what `alongside` adds (ending
 * sessions, the notice, the audit row). `alongside` gets the condition its statements must carry: true
 * only when this confirmation changed the address. So Log out everywhere either cancels the link before
 * the batch or ends what comes after it, two confirmations cannot both pass, and no failure leaves the
 * address moved with the old sessions open. The change is refused when the account is gone or disabled,
 * when its address changed since the request (an older link must not undo a newer change), or when
 * another account or an open invite took the new address meanwhile. A refused link is spent too.
 */
export async function confirmEmailChange(db: D1Database, token: string, alongside: (change: ConfirmedEmailChange, applied: SqlCondition) => Promise<D1PreparedStatement[]>): Promise<EmailChangeOutcome> {
  if (!EMAIL_CHANGE_TOKEN.test(token)) return { ok: false, reason: "invalid" };
  const tokenHash = await sha256Hex(token);
  const now = nowIso();
  const row = await db
    .prepare("SELECT user_id, old_email, new_email FROM email_changes WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
    .bind(tokenHash, now)
    .first<{ user_id: string; old_email: string; new_email: string }>();
  if (!row) return { ok: false, reason: "invalid" };
  const change: ConfirmedEmailChange = { userId: row.user_id, oldEmail: row.old_email, newEmail: row.new_email };
  const spend = db.prepare("UPDATE email_changes SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(now, tokenHash);
  const refuse = async (reason: "stale" | "taken"): Promise<EmailChangeOutcome> => {
    await spend.run();
    return { ok: false, reason };
  };
  if (await addressTaken(db, change.newEmail)) return refuse("taken");
  // The token is spent last, so "still unspent" marks the batch that moved the address from any later one.
  const unspent = "EXISTS (SELECT 1 FROM email_changes WHERE token_hash = ? AND used_at IS NULL)";
  const applied: SqlCondition = { sql: `${unspent} AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)`, bindings: [tokenHash, change.userId, change.newEmail] };
  const move = db
    .prepare(
      `UPDATE users SET email = ? WHERE id = ? AND email = ? AND disabled_at IS NULL AND ${unspent}
         AND NOT EXISTS (SELECT 1 FROM users other WHERE lower(other.email) = lower(?) AND other.id != ?)`,
    )
    .bind(change.newEmail, change.userId, change.oldEmail, tokenHash, change.newEmail, change.userId);
  try {
    const [moved] = await db.batch([move, ...(await alongside(change, applied)), spend]);
    return moved?.meta.changes ? { ok: true, ...change } : { ok: false, reason: "stale" };
  } catch (error) {
    // The unique index on lower(email) is the last guard against a race with an invite being accepted.
    if (error instanceof Error && /UNIQUE/i.test(error.message)) return refuse("taken");
    throw error;
  }
}
