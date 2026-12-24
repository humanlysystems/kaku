// Sign-in, sign-out and invite routes under <admin>/api/auth. Answers never say whether an address
// is invited, and every failure is written to the audit log.

import { type ApiContext, auditFor, requestMeta } from "./context";
import { issueSignInCode, redeemSignInCode } from "../auth/codes";
import { acceptInvite } from "../auth/invites";
import { finishSignIn, type SignInAssertion, signInOptions } from "../auth/passkeys";
import { clearedSessionCookie, createSession, endSessionStatement, readCookie, sessionCookie, type SignInProof } from "../auth/sessions";
import { isTurnstileUnavailable, verifyTurnstile } from "../auth/turnstile";
import { WebAuthnError } from "../auth/webauthn";
import { MINUTE_MS, RATE_LIMITS, SESSION } from "../config";
import { emailHash } from "../forms/common";
import { readSettings } from "../db/settings";
import { rateLimit, underLimit } from "../limiter";
import { randomToken, sha256Hex } from "../lib/crypto";
import { queueMail } from "../mail/outbox";
import { badRequest, codesPaused, json, readJson, tooMany, unauthorized } from "../http/respond";
import { approximatePlace } from "../http/request";
import { asBody, email, text } from "../http/validate";
import type { Router } from "../http/router";

const FLOW_COOKIE = "__Host-hp_flow";
const SAME_ANSWER = { ok: true, message: "If that address can sign in by email, a code is on its way. It works for 10 minutes." };
const CODES_PAUSED = `Too many sign-in codes were asked for. Wait ${RATE_LIMITS.codeRequest.windowMs / MINUTE_MS} minutes before asking for another. The last one works for 10 minutes after it was sent.`;
const WRONG_CODE = "That code is not right, or it has expired. Ask for a new one.";
const PASSKEY_REFUSED = "That passkey did not sign you in. Try again. If it was removed from your account, use an emailed code.";

/** The method, with the passkey's id so the sign-in history can name the passkey used. */
const doneTarget = (proof: SignInProof): string => (proof.method === "passkey" ? `passkey:${proof.passkeyId}` : proof.method);

async function startSession(context: ApiContext, userId: string, proof: SignInProof): Promise<Response> {
  try {
    await notifyNewDevice(context, userId);
  } catch (error) {
    // The notice is a courtesy; a mail problem must not undo a sign-in whose code or invite is spent.
    console.error(JSON.stringify({ event: "new_device_notice_failed", message: error instanceof Error ? error.message : String(error) }));
  }
  const token = await createSession(context.env.DB, userId, proof, requestMeta(context));
  if (!token) {
    // The code itself was right here, so its target says so: the history calls a plain "code" a wrong one.
    await auditFor(context, { userId, action: "sign_in", target: proof.method === "code" ? "code:not_allowed" : proof.method, outcome: "refused" }).run();
    throw unauthorized(proof.method === "passkey" ? PASSKEY_REFUSED : WRONG_CODE);
  }
  const old = readCookie(context.request, SESSION.cookieName);
  if (old) await endSessionStatement(context.env.DB, await sha256Hex(old)).run();
  await auditFor(context, { userId, action: "sign_in", target: doneTarget(proof), outcome: "done" }).run();
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token) });
}

/** Emails an owner when their account signs in from a browser it has not used before. */
async function notifyNewDevice(context: ApiContext, userId: string): Promise<void> {
  const { DB } = context.env;
  const user = await DB.prepare("SELECT email, role FROM users WHERE id = ?").bind(userId).first<{ email: string; role: string }>();
  if (user?.role !== "owner" || !(await readSettings(DB, "security")).newDeviceEmail) return;
  const meta = requestMeta(context);
  const seen = await DB.prepare("SELECT 1 FROM sessions WHERE user_id = ? AND user_agent = ? LIMIT 1").bind(userId, meta.userAgent).first();
  const firstEver = !(await DB.prepare("SELECT 1 FROM sessions WHERE user_id = ? LIMIT 1").bind(userId).first());
  if (seen || firstEver) return;
  const when = new Date().toUTCString();
  await queueMail(context.env, {
    kind: "new_device",
    to: user.email,
    subject: "New sign-in to your site",
    text: `Your account signed in on a browser it has not used before.\n\nWhen: ${when}\nPlace: ${approximatePlace(context.request) || "unknown"}\nNetwork: ${meta.ipPrefix || "unknown"}\nBrowser: ${meta.userAgent || "unknown"}\n\nIf this was not you, sign in and use Sign out everywhere else under Your account, then check your passkeys.\n`,
  });
}

async function requestCode(context: ApiContext): Promise<Response> {
  const body = asBody(await readJson(context.request, 8_000));
  const address = email(body, "email");
  // Each try can hold a request to Cloudflare open for up to 10 seconds, so it counts before the check
  // is asked: many tries sent at once cannot all get in ahead of the count.
  if (!(await underLimit(context.env, "botCheckFailure", { ip: context.ip })) || !(await rateLimit(context.env, "botCheckTry", [{ ip: context.ip }]))) {
    await recordCapped(context, "sign_in_code", "rate_limited");
    throw tooMany();
  }
  try {
    await verifyTurnstile(context.env, text(body, "turnstileToken", { max: 2048 }), "sign_in_code", context.ip);
  } catch (error) {
    // An outage is not a failed try.
    if (isTurnstileUnavailable(error)) throw error;
    await rateLimit(context.env, "botCheckFailure", [{ ip: context.ip }]);
    await recordCapped(context, "sign_in_code", "bot_check");
    throw error;
  }
  const account = await accountFor(context, address);
  // The network counts first, so a paused one cannot use up an address's three codes. Both refusals
  // read the same, and every address is counted, so neither says which limit it was or who is invited.
  if (!(await rateLimit(context.env, "codeRequest", [{ ip: context.ip }])) || !(await rateLimit(context.env, "codeRequest", [{ email: address }]))) {
    await recordCapped(context, "sign_in_code", "rate_limited", account);
    throw codesPaused(CODES_PAUSED);
  }
  const mailed = await issueSignInCode(context.env, address, (work) => context.ctx.waitUntil(work));
  await auditFor(context, { userId: account.userId, action: "sign_in_code", target: account.suffix, outcome: mailed ? "done" : "refused" }).run();
  return json(SAME_ANSWER);
}

/** Who an audit row about an address is about: the account, or the address's keyed hash when it has none. */
interface AuditAccount {
  userId: string | null;
  suffix: string;
}

/** Both the lookup and the hash happen for every address, so neither answer takes longer. */
async function accountFor(context: ApiContext, address: string): Promise<AuditAccount> {
  const [user, hash] = await Promise.all([context.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(address).first<{ id: string }>(), emailHash(context.env, address)]);
  return { userId: user?.id ?? null, suffix: user ? "" : hash };
}

/** Records tries over a limit, a few an hour per network, so a flood of them cannot fill the audit log. */
export async function recordCapped(context: ApiContext, action: string, reason: string, account: AuditAccount = { userId: null, suffix: "" }): Promise<void> {
  if (!(await rateLimit(context.env, "refusalRecord", [{ ip: context.ip }]))) return;
  await auditFor(context, { userId: account.userId, action, target: [reason, account.suffix].filter(Boolean).join(":"), outcome: "refused" }).run();
}

async function verifyCode(context: ApiContext): Promise<Response> {
  const body = asBody(await readJson(context.request, 8_000));
  const address = email(body, "email");
  const code = text(body, "code", { max: 12 }).replace(/\s/g, "");
  const account = await accountFor(context, address);
  // Per address, only wrong guesses at a live code count. Counting every try would let anyone lock a
  // known address out by posting codes nobody asked for; with no live code there is nothing to guess.
  const allowed = (await rateLimit(context.env, "signInAttempt", [{ ip: context.ip }])) && (await underLimit(context.env, "codeFailure", { email: address }));
  if (!allowed) {
    await recordCapped(context, "sign_in", "code:rate_limited", account);
    throw tooMany();
  }
  const { userId, guessed } = await redeemSignInCode(context.env, address, code);
  if (!userId) {
    if (guessed) await rateLimit(context.env, "codeFailure", [{ email: address }]);
    await auditFor(context, { userId: account.userId, action: "sign_in", target: account.suffix ? `code:${account.suffix}` : "code", outcome: "refused" }).run();
    throw unauthorized(WRONG_CODE);
  }
  return startSession(context, userId, { method: "code", email: address });
}

async function passkeyOptions(context: ApiContext): Promise<Response> {
  if (!(await rateLimit(context.env, "passkeyAttempt", [{ ip: context.ip }]))) {
    await recordCapped(context, "sign_in", "passkey:rate_limited");
    throw tooMany();
  }
  const flow = randomToken();
  const options = await signInOptions(context.env, await sha256Hex(flow));
  return json(options, 200, { "Set-Cookie": `${FLOW_COOKIE}=${flow}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=300` });
}

async function passkeyVerify(context: ApiContext): Promise<Response> {
  if (!(await rateLimit(context.env, "passkeyAttempt", [{ ip: context.ip }]))) {
    await recordCapped(context, "sign_in", "passkey:rate_limited");
    throw tooMany();
  }
  const flow = readCookie(context.request, FLOW_COOKIE);
  const body = asBody(await readJson(context.request, 64_000));
  const credential = asBody(body.credential);
  const response = asBody(credential.response);
  const assertion: SignInAssertion = {
    id: text(credential, "id", { max: 1400 }),
    clientDataJSON: text(response, "clientDataJSON", { max: 4096 }),
    authenticatorData: text(response, "authenticatorData", { max: 4096 }),
    signature: text(response, "signature", { max: 8192 }),
    userHandle: text(response, "userHandle", { max: 200, optional: true }) || null,
  };
  try {
    if (!flow) throw new WebAuthnError("This sign-in request has expired. Try again.");
    const { userId, passkeyId } = await finishSignIn(context.env, await sha256Hex(flow), assertion);
    return startSession(context, userId, { method: "passkey", passkeyId });
  } catch (error) {
    if (!(error instanceof WebAuthnError)) throw error;
    // Named only in the log, when the passkey offered belongs to someone here.
    const holder = await context.env.DB.prepare("SELECT user_id FROM passkeys WHERE credential_id = ?").bind(assertion.id).first<{ user_id: string }>();
    await auditFor(context, { userId: holder?.user_id ?? null, action: "sign_in", target: "passkey", outcome: "refused" }).run();
    throw unauthorized(PASSKEY_REFUSED);
  }
}

async function acceptInviteRoute(context: ApiContext): Promise<Response> {
  if (!(await rateLimit(context.env, "signInAttempt", [{ ip: context.ip }]))) {
    await recordCapped(context, "accept_invite", "rate_limited");
    throw tooMany();
  }
  const body = asBody(await readJson(context.request, 8_000));
  const userId = await acceptInvite(context.env.DB, text(body, "token", { max: 100 }), text(body, "name", { max: 100, optional: true }));
  if (!userId) {
    await auditFor(context, { action: "accept_invite", outcome: "refused" }).run();
    throw badRequest("This invite link has expired or was already used. Ask an owner for a new one.");
  }
  return startSession(context, userId, { method: "invite" });
}

async function logout(context: ApiContext): Promise<Response> {
  if (context.session) {
    await context.env.DB.batch([endSessionStatement(context.env.DB, context.session.tokenHash), auditFor(context, { action: "log_out", outcome: "done" })]);
  }
  return json({ ok: true }, 200, { "Set-Cookie": clearedSessionCookie() });
}

export function authRoutes(router: Router<ApiContext>): void {
  router
    .post("/auth/code", requestCode)
    .post("/auth/code/verify", verifyCode)
    .post("/auth/passkey/options", passkeyOptions)
    .post("/auth/passkey/verify", passkeyVerify)
    .post("/auth/invite", acceptInviteRoute)
    .post("/auth/logout", logout);
}

/** Routes a signed-out visitor may call. Everything else under the API needs a session. */
export const PUBLIC_API_ROUTES = new Set(["/auth/code", "/auth/code/verify", "/auth/passkey/options", "/auth/passkey/verify", "/auth/invite", "/auth/logout", "/auth/config"]);
