// Passkey ceremonies: issuing challenges and storing and checking credentials. A challenge is tied
// to its purpose and to the session or sign-in flow it was issued for, lasts 5 minutes and works once.

import { CHALLENGE_TTL_MS } from "../config";
import { PASSKEY_ALGORITHMS } from "./cose";
import { type AssertionResponse, type RegistrationResponse, type RelyingParty, verifyAssertion, verifyRegistration, WebAuthnError } from "./webauthn";
import type { SqlCondition } from "../db/audit";
import { sessionOpen } from "./session-limits";
import type { MovedSession } from "./sessions";
import { base64UrlDecode, base64UrlEncode, randomBytes, randomId } from "../lib/crypto";
import { isoAfter, nowIso } from "../lib/time";

export const relyingParty = (env: Env): RelyingParty => ({ id: env.SITE_HOST, origin: env.SITE_ORIGIN });

const TIMEOUT_MS = CHALLENGE_TTL_MS;
const TRANSPORTS = new Set(["usb", "nfc", "ble", "smart-card", "hybrid", "internal"]);

async function storeChallenge(db: D1Database, purpose: "register" | "sign_in", bindingId: string, userId: string | null): Promise<string> {
  const challenge = base64UrlEncode(randomBytes(32));
  await db
    .prepare("INSERT INTO auth_challenges (id, purpose, session_id, user_id, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(randomId(), purpose, bindingId, userId, challenge, isoAfter(CHALLENGE_TTL_MS))
    .run();
  return challenge;
}

/** Marks the challenge used and returns it, or null if it is unknown, expired, used or bound elsewhere. */
async function takeChallenge(db: D1Database, purpose: "register" | "sign_in", bindingId: string, challenge: string): Promise<{ user_id: string | null } | null> {
  return db
    .prepare("UPDATE auth_challenges SET used_at = ? WHERE challenge = ? AND purpose = ? AND session_id = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id")
    .bind(nowIso(), challenge, purpose, bindingId, nowIso())
    .first<{ user_id: string | null }>();
}

/** The challenge the browser signed, read from its client data so it can be looked up. */
function challengeFromClientData(clientDataJSON: unknown): string {
  if (typeof clientDataJSON !== "string" || clientDataJSON.length > 4096) throw new WebAuthnError("Bad client data");
  let parsed: { challenge?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder().decode(base64UrlDecode(clientDataJSON))) as { challenge?: unknown };
  } catch {
    throw new WebAuthnError("Bad client data");
  }
  if (typeof parsed.challenge !== "string") throw new WebAuthnError("Client data has no challenge");
  return parsed.challenge;
}

export async function registrationOptions(env: Env, sessionTokenHash: string, user: { id: string; email: string; name: string }, siteName: string) {
  const { results } = await env.DB.prepare("SELECT credential_id, transports FROM passkeys WHERE user_id = ?").bind(user.id).all<{ credential_id: string; transports: string }>();
  const challenge = await storeChallenge(env.DB, "register", sessionTokenHash, user.id);
  return {
    challenge,
    rp: { id: env.SITE_HOST, name: siteName },
    user: { id: base64UrlEncode(new TextEncoder().encode(user.id)), name: user.email, displayName: user.name || user.email },
    pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ type: "public-key", alg })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none",
    excludeCredentials: results.map((row) => ({ type: "public-key", id: row.credential_id, transports: JSON.parse(row.transports) as string[] })),
    timeout: TIMEOUT_MS,
  };
}

/**
 * Stores a new passkey, with the statements of `alongside` in the same batch. With `movedTo`, the session goes
 * on under that new token and the passkey is stored only if the move was: a session that ran out
 * meanwhile gains no passkey, and the person is never handed a cookie for a session that is not there.
 */
export async function finishRegistration(env: Env, sessionTokenHash: string, movedTo: MovedSession | null, userId: string, response: RegistrationResponse, label: string, alongside: (passkeyId: string, added: SqlCondition) => D1PreparedStatement[]): Promise<{ id: string; algorithm: number }> {
  const challenge = challengeFromClientData(response.clientDataJSON);
  const taken = await takeChallenge(env.DB, "register", sessionTokenHash, challenge);
  if (!taken || taken.user_id !== userId) throw new WebAuthnError("This passkey request has expired. Try again.");
  const verified = await verifyRegistration(response, challenge, relyingParty(env));
  const transports = (response.transports ?? []).filter((transport) => TRANSPORTS.has(transport));
  const id = randomId();
  const added: SqlCondition = { sql: "EXISTS (SELECT 1 FROM passkeys WHERE id = ?)", bindings: [id] };
  let stored: D1Result | undefined;
  try {
    const results = await env.DB.batch([
      ...(movedTo ? [movedTo.statement] : []),
      env.DB.prepare(
        `INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, sign_count, transports, label, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.token_hash = ? AND ${sessionOpen("s")})`,
      ).bind(
        id,
        userId,
        base64UrlEncode(verified.credentialId),
        base64UrlEncode(verified.key.encoded),
        verified.key.algorithm,
        verified.signCount,
        JSON.stringify(transports),
        label,
        nowIso(),
        movedTo?.tokenHash ?? sessionTokenHash,
      ),
      env.DB.prepare(`UPDATE users SET passkey_required = 1 WHERE id = ? AND ${added.sql}`).bind(userId, ...added.bindings),
      ...alongside(id, added),
    ]);
    stored = results[movedTo ? 1 : 0];
  } catch (error) {
    // credential_id is unique
    if (error instanceof Error && error.message.includes("UNIQUE")) throw new WebAuthnError("This passkey is already registered.");
    throw error;
  }
  if (!stored?.meta.changes) throw new WebAuthnError("You were signed out before the passkey was added. Sign in and try again.");
  return { id, algorithm: verified.key.algorithm };
}

/** Options for a discoverable-credential sign-in: no account is named, so nothing hints at who exists. */
export async function signInOptions(env: Env, flowId: string) {
  return { challenge: await storeChallenge(env.DB, "sign_in", flowId, null), rpId: env.SITE_HOST, userVerification: "required", timeout: TIMEOUT_MS, allowCredentials: [] };
}

interface PasskeyRow {
  id: string;
  user_id: string;
  public_key: string;
  sign_count: number;
}

export interface SignInAssertion extends AssertionResponse {
  id: string;
}

/** Checks a passkey sign-in and returns the passkey and the user it belongs to. */
export async function finishSignIn(env: Env, flowId: string, response: SignInAssertion): Promise<{ userId: string; passkeyId: string }> {
  const challenge = challengeFromClientData(response.clientDataJSON);
  if (!(await takeChallenge(env.DB, "sign_in", flowId, challenge))) throw new WebAuthnError("This sign-in request has expired. Try again.");
  const row = await env.DB.prepare("SELECT p.id, p.user_id, p.public_key, p.sign_count FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = ? AND u.disabled_at IS NULL")
    .bind(response.id)
    .first<PasskeyRow>();
  if (!row) throw new WebAuthnError("This passkey is not registered here.");
  if (response.userHandle && !/^[A-Za-z0-9_-]{1,200}$/.test(response.userHandle)) throw new WebAuthnError("Bad user handle");
  if (response.userHandle && new TextDecoder().decode(base64UrlDecode(response.userHandle)) !== row.user_id) throw new WebAuthnError("This passkey belongs to someone else.");
  const signCount = await verifyAssertion(response, challenge, relyingParty(env), { publicKey: base64UrlDecode(row.public_key), signCount: row.sign_count });
  // The counter only moves forward: a concurrent sign-in with an older counter changes nothing.
  await env.DB.prepare("UPDATE passkeys SET sign_count = MAX(sign_count, ?), last_used_at = ? WHERE id = ?").bind(signCount, nowIso(), row.id).run();
  return { userId: row.user_id, passkeyId: row.id };
}
