// Emailed six-digit sign-in codes. Known and unknown addresses get the same answer and the same
// work: a lookup and a stored code. Only a code for an account allowed to use codes is mailed.

import { SIGN_IN_CODE } from "../config";
import { readSettings, type SettingsGroups } from "../db/settings";
import { keyedHash, randomDigits, randomId, constantTimeEqual } from "../lib/crypto";
import { isoAfter, nowIso } from "../lib/time";
import { outboxInsert } from "../mail/outbox";

interface CodeUser {
  id: string;
  role: string;
  passkeys: number;
}

const findUserForCode = (db: D1Database, email: string) =>
  db
    .prepare("SELECT u.id, u.role, (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys FROM users u WHERE u.email = ? AND u.disabled_at IS NULL")
    .bind(email)
    .first<CodeUser>();

/**
 * Codes are for people without a passkey: once someone adds one, access to their mailbox alone no
 * longer signs anyone in. A person who loses their passkey asks an owner to remove it, and codes work
 * again until they add a new one. An owner may use codes beside their passkey while an owner has
 * turned codes for owners on.
 * A code never lets anyone put off a passkey they owe: an owner past their first 7 days, or anyone
 * where everyone must use one, reaches only the step that adds it (mustAddPasskey).
 */
export const mayUseCodes = (user: Pick<CodeUser, "role" | "passkeys">, security: Pick<SettingsGroups["security"], "ownerEmailCodes">): boolean => user.passkeys === 0 || (user.role === "owner" && security.ownerEmailCodes);

const codeHash = (env: Env, emailHash: string, code: string) => keyedHash(env.HASH_SECRET, `${emailHash}:${code}`);

/**
 * Stores a fresh code for the address, cancelling older ones, and mails it if the account may use
 * codes. The settings read happens for every address, and the queue send is handed to `defer`, so
 * the response does not take longer for an address that has an account. Returns whether a code was
 * mailed, for the audit log only: the answer to the person never says.
 */
export async function issueSignInCode(env: Env, email: string, defer: (work: Promise<unknown>) => void): Promise<boolean> {
  const db = env.DB;
  const emailHash = await keyedHash(env.HASH_SECRET, email);
  const code = randomDigits(SIGN_IN_CODE.digits);
  const [user, security] = await Promise.all([findUserForCode(db, email), readSettings(db, "security")]);
  const now = nowIso();
  const statements = [
    db.prepare("UPDATE sign_in_codes SET used_at = ? WHERE email_hash = ? AND used_at IS NULL").bind(now, emailHash),
    db.prepare("INSERT INTO sign_in_codes (id, email_hash, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)").bind(randomId(), emailHash, await codeHash(env, emailHash, code), isoAfter(SIGN_IN_CODE.ttlMs), now),
  ];
  let outboxId: string | null = null;
  if (user && mayUseCodes(user, security)) {
    const mail = outboxInsert(db, {
      kind: "sign_in_code",
      to: email,
      subject: `Your sign-in code is ${code}`,
      text: `Your sign-in code is ${code}.\n\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this email.\n`,
    });
    statements.push(mail.statement);
    outboxId = mail.id;
  }
  await db.batch(statements);
  // A failed send leaves the row queued; the cron sends it again after a few minutes.
  if (outboxId) defer(env.MAIL_QUEUE.send({ outboxId }).catch((error: unknown) => console.error(JSON.stringify({ event: "mail_queue_send_failed", message: error instanceof Error ? error.message : String(error) }))));
  return outboxId !== null;
}

/**
 * Checks a code and returns the user id it signs in, or null. The attempt is counted in the same
 * statement that reads the code, so parallel guesses cannot get past the limit, and the code is
 * marked used with a guard so two correct submissions cannot both succeed. `guessed` is true when there
 * was a live code to get wrong; it says nothing about the account, since every address gets a code.
 */
export async function redeemSignInCode(env: Env, email: string, code: string): Promise<{ userId: string | null; guessed: boolean }> {
  const db = env.DB;
  const emailHash = await keyedHash(env.HASH_SECRET, email);
  const row = await db
    .prepare(
      `UPDATE sign_in_codes SET attempts = attempts + 1
       WHERE id = (SELECT id FROM sign_in_codes WHERE email_hash = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1)
         AND attempts < ?
       RETURNING id, code_hash`,
    )
    .bind(emailHash, nowIso(), SIGN_IN_CODE.maxAttempts)
    .first<{ id: string; code_hash: string }>();
  const submitted = /^\d{6}$/.test(code) ? code : "000000x";
  const expected = await codeHash(env, emailHash, submitted);
  if (!row || !constantTimeEqual(row.code_hash, expected)) return { userId: null, guessed: row !== null };
  const used = await db.prepare("UPDATE sign_in_codes SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id").bind(nowIso(), row.id).first();
  if (!used) return { userId: null, guessed: false };
  const [user, security] = await Promise.all([findUserForCode(db, email), readSettings(db, "security")]);
  return { userId: user && mayUseCodes(user, security) ? user.id : null, guessed: false };
}
