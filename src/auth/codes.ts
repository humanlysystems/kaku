// Emailed six-digit sign-in codes. Known and unknown addresses get the same answer and the same
// work: a lookup and a stored code. Only a code for an account allowed to use codes is mailed.

import { refundLimit, reserveLimit } from "../limiter";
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

/**
 * The pool a code belongs to: the address's hash, and for a code that confirms it's you also the session
 * that asked for it. Such a code works only in that session and never signs anyone in; a sign-in code
 * never confirms one.
 */
const poolOf = async (env: Env, email: string, confirmsSession: string | undefined): Promise<string> => {
  const hash = await keyedHash(env.HASH_SECRET, email);
  return confirmsSession ? `${hash}:${confirmsSession}` : hash;
};

/** Deletes every code of an address, of both kinds, by the address's hash. */
export const deleteCodesStatement = (db: D1Database, emailHash: string): D1PreparedStatement => db.prepare("DELETE FROM sign_in_codes WHERE email_hash = ?1 OR substr(email_hash, 1, length(?1) + 1) = ?1 || ':'").bind(emailHash);

const SIGN_IN_MAIL = (code: string) => ({
  subject: `Your sign-in code is ${code}`,
  text: `Your sign-in code is ${code}.\n\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this email.\n`,
});
const CONFIRM_MAIL = (code: string) => ({
  subject: `Your code to confirm it’s you is ${code}`,
  text: `Your code to confirm it’s you is ${code}.\n\nIt allows changes to important settings from the browser that asked for it. It works once, for 10 minutes. Never give it to anyone. If you did not ask for it, someone may be using your account: sign in and use Sign out everywhere else under Your account.\n`,
});

const codeHash = (env: Env, pool: string, code: string) => keyedHash(env.HASH_SECRET, `${pool}:${code}`);

/**
 * Stores a fresh code for the address, cancelling older ones, and mails it if the account may use
 * codes. The settings read happens for every address, and the queue send is handed to `defer`, so
 * the response does not take longer for an address that has an account. Returns whether a code was
 * mailed, for the audit log only: the answer to the person never says. `confirmsSession` is the token
 * hash of a session whose person confirms it's them.
 */
export async function issueSignInCode(env: Env, email: string, defer: (work: Promise<unknown>) => void, confirmsSession?: string): Promise<boolean> {
  const db = env.DB;
  const pool = await poolOf(env, email, confirmsSession);
  const code = randomDigits(SIGN_IN_CODE.digits);
  const [user, security] = await Promise.all([findUserForCode(db, email), readSettings(db, "security")]);
  // The person is signed in, so nothing is given away here, and a code nobody was sent would pass for one that can be entered.
  if (confirmsSession && !(user && mayUseCodes(user, security))) return false;
  const now = nowIso();
  const statements = [
    db.prepare("UPDATE sign_in_codes SET used_at = ? WHERE email_hash = ? AND used_at IS NULL").bind(now, pool),
    db.prepare("INSERT INTO sign_in_codes (id, email_hash, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)").bind(randomId(), pool, await codeHash(env, pool, code), isoAfter(SIGN_IN_CODE.ttlMs), now),
  ];
  let outboxId: string | null = null;
  if (user && mayUseCodes(user, security)) {
    const mail = outboxInsert(db, {
      kind: "sign_in_code",
      to: email,
      ...(confirmsSession ? CONFIRM_MAIL(code) : SIGN_IN_MAIL(code)),
    });
    statements.push(mail.statement);
    outboxId = mail.id;
  }
  await db.batch(statements);
  // A failed send leaves the row queued; the cron sends it again after a few minutes.
  if (outboxId) defer(env.MAIL_QUEUE.send({ outboxId }).catch((error: unknown) => console.error(JSON.stringify({ event: "mail_queue_send_failed", message: error instanceof Error ? error.message : String(error) }))));
  return outboxId !== null;
}

/** Whether a code that confirms it's you, sent for this session, can still be entered. */
export async function hasLiveConfirmCode(env: Env, email: string, confirmsSession: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 FROM sign_in_codes WHERE email_hash = ? AND used_at IS NULL AND expires_at > ? AND attempts < ?").bind(await poolOf(env, email, confirmsSession), nowIso(), SIGN_IN_CODE.maxAttempts).first();
  return row !== null;
}

/**
 * Checks a code and returns the user id it signs in, or null. The attempt is counted in the same
 * statement that reads the code, so parallel guesses cannot get past the limit, and the code is
 * marked used with a guard so two correct submissions cannot both succeed. `guessed` is true when there
 * was a live code to get wrong; it says nothing about the account, since every address gets a code. `triesLeft`
 * is how often that code can still be entered.
 */
export async function redeemSignInCode(env: Env, email: string, code: string, confirmsSession?: string): Promise<{ userId: string | null; guessed: boolean; triesLeft: number }> {
  const db = env.DB;
  const pool = await poolOf(env, email, confirmsSession);
  const row = await db
    .prepare(
      `UPDATE sign_in_codes SET attempts = attempts + 1
       WHERE id = (SELECT id FROM sign_in_codes WHERE email_hash = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1)
         AND attempts < ?
       RETURNING id, code_hash, attempts`,
    )
    .bind(pool, nowIso(), SIGN_IN_CODE.maxAttempts)
    .first<{ id: string; code_hash: string; attempts: number }>();
  const submitted = /^\d{6}$/.test(code) ? code : "000000x";
  const expected = await codeHash(env, pool, submitted);
  if (!row || !constantTimeEqual(row.code_hash, expected)) return { userId: null, guessed: row !== null, triesLeft: row ? SIGN_IN_CODE.maxAttempts - row.attempts : 0 };
  const used = await db.prepare("UPDATE sign_in_codes SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id").bind(nowIso(), row.id).first();
  if (!used) return { userId: null, guessed: false, triesLeft: 0 };
  const [user, security] = await Promise.all([findUserForCode(db, email), readSettings(db, "security")]);
  return { userId: user && mayUseCodes(user, security) ? user.id : null, guessed: false, triesLeft: 0 };
}

/**
 * redeemSignInCode within the address's limit of wrong codes; null when that is used up. The try is counted before
 * the code is read, so guesses sent together cannot all pass at the last free place, and given back
 * unless it was a wrong guess at a live code. Counting every try would let anyone lock a known address
 * out by posting codes nobody asked for. `defer` keeps the check going when the connection is dropped halfway:
 * a try that is counted and never given back would do the same.
 */
export function redeemWithinLimit(env: Env, defer: (work: Promise<unknown>) => void, email: string, code: string, confirmsSession?: string): Promise<Redeemed | null> {
  const checking = holdAndRedeem(env, email, code, confirmsSession);
  // The caller answers for an error.
  defer(checking.catch(() => undefined));
  return checking;
}

type Redeemed = Awaited<ReturnType<typeof redeemSignInCode>>;

async function holdAndRedeem(env: Env, email: string, code: string, confirmsSession?: string): Promise<Redeemed | null> {
  const held = await reserveLimit(env, "codeFailure", { email }, 1);
  if (!held.allowed) return null;
  let guessed = false;
  try {
    const redeemed = await redeemSignInCode(env, email, code, confirmsSession);
    guessed = redeemed.guessed;
    return redeemed;
  } finally {
    // Also after an error: a database that did not answer is not a wrong guess. A refund that fails leaves the
    // try counted until it ages out, and never replaces the answer: a right code is spent by now.
    if (!guessed)
      await refundLimit(env, "codeFailure", { email }, 1, held.at).catch((error: unknown) =>
        console.error(JSON.stringify({ event: "code_refund_failed", error: error instanceof Error ? error.message : "unknown" })),
      );
  }
}
