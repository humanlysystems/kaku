// Emailed six-digit sign-in codes. Known and unknown addresses get the same answer and the same
// work: a lookup and a stored code. Only a code for an account allowed to use codes is mailed.

import { OWNER_PASSKEY_GRACE_MS, SIGN_IN_CODE } from "../config";
import { readSettings } from "../db/settings";
import { keyedHash, randomDigits, randomId, constantTimeEqual } from "../lib/crypto";
import { isoAfter, nowIso } from "../lib/time";
import { outboxInsert } from "../mail/outbox";

interface CodeUser {
  id: string;
  role: string;
  first_sign_in_at: string | null;
  passkeys: number;
}

const findUserForCode = (db: D1Database, email: string) =>
  db
    .prepare("SELECT u.id, u.role, u.first_sign_in_at, (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys FROM users u WHERE u.email = ? AND u.disabled_at IS NULL")
    .bind(email)
    .first<CodeUser>();

/**
 * Owners sign in with passkeys. An owner may use codes until they add their first passkey, for at
 * most 7 days after their first sign-in, and after that only if an owner turned codes back on.
 */
export async function mayUseCodes(db: D1Database, user: CodeUser, now: number = Date.now()): Promise<boolean> {
  if (user.role !== "owner") return true;
  if ((await readSettings(db, "security")).ownerEmailCodes) return true;
  if (user.passkeys > 0) return false;
  return user.first_sign_in_at === null || Date.parse(user.first_sign_in_at) > now - OWNER_PASSKEY_GRACE_MS;
}

const codeHash = (env: Env, emailHash: string, code: string) => keyedHash(env.HASH_SECRET, `${emailHash}:${code}`);

/** Stores a fresh code for the address, cancelling older ones, and mails it if the account may use codes. */
export async function issueSignInCode(env: Env, email: string): Promise<void> {
  const db = env.DB;
  const emailHash = await keyedHash(env.HASH_SECRET, email);
  const code = randomDigits(SIGN_IN_CODE.digits);
  const user = await findUserForCode(db, email);
  const now = nowIso();
  const statements = [
    db.prepare("UPDATE sign_in_codes SET used_at = ? WHERE email_hash = ? AND used_at IS NULL").bind(now, emailHash),
    db.prepare("INSERT INTO sign_in_codes (id, email_hash, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)").bind(randomId(), emailHash, await codeHash(env, emailHash, code), isoAfter(SIGN_IN_CODE.ttlMs), now),
  ];
  let outboxId: string | null = null;
  if (user && (await mayUseCodes(db, user))) {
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
  if (outboxId) await env.MAIL_QUEUE.send({ outboxId });
}

/**
 * Checks a code and returns the user id it signs in, or null. The attempt is counted in the same
 * statement that reads the code, so parallel guesses cannot get past the limit, and the code is
 * marked used with a guard so two correct submissions cannot both succeed.
 */
export async function redeemSignInCode(env: Env, email: string, code: string): Promise<string | null> {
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
  if (!row || !constantTimeEqual(row.code_hash, expected)) return null;
  const used = await db.prepare("UPDATE sign_in_codes SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id").bind(nowIso(), row.id).first();
  if (!used) return null;
  const user = await findUserForCode(db, email);
  return user && (await mayUseCodes(db, user)) ? user.id : null;
}
