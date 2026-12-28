// "Confirm it's you" with an emailed code, for someone who is already signed in. The code is sent to
// the session's own address and checked inside the dialog, so the page and anything typed on it stay
// where they are. A correct code re-stamps the sign-in time and moves the session to a new token, so a cookie
// copied earlier gains nothing from it. Refusals here never answer 401: the admin reads that as a
// session that has ended and leaves the page.

import { type ApiContext, auditFor, requireSession } from "./context";
import { CODES_PAUSED, recordCapped, WAIT_FOR_CODES } from "./auth";
import { hasLiveConfirmCode, issueSignInCode, redeemWithinLimit } from "../auth/codes";
import { codeStillAllowed, endSessionStatement, markReauthenticatedStatement, rotateSessionStatement, sessionCookie, sessionLive } from "../auth/sessions";
import { rateLimit, underLimit } from "../limiter";
import { badRequest, codesPaused, conflict, json, readJson, tooMany } from "../http/respond";
import { asBody, text } from "../http/validate";
import type { Router } from "../http/router";

const WRONG_CODE = "That code is not right. Check the email and try again.";
const NO_LIVE_CODE = "That code is not right, or it has expired. Ask for a new one.";
const NOT_CONFIRMED = "Your sign-in changed while the code was checked. Reload the page and try again.";
const CODES_OFF = "Emailed codes are off for your account. Use your passkey.";

/**
 * Sends a code to the signed-in person's own address. No bot check: the request carries a live
 * session, and the same per-address and per-network limits as the sign-in page apply.
 */
async function sendReauthCode(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const address = session.user.email;
  // With the tries of the address or the network used up a code would be refused, so none is sent and none is waited for.
  if (!(await underLimit(context.env, "codeFailure", { email: address })) || !(await underLimit(context.env, "signInAttempt", { ip: context.ip }))) {
    await recordCapped(context, "reauth_code", "rate_limited", { userId: session.user.id, suffix: "" });
    throw tooMany();
  }
  if (!(await rateLimit(context.env, "codeRequest", [{ ip: context.ip }])) || !(await rateLimit(context.env, "codeRequest", [{ email: address }]))) {
    await recordCapped(context, "reauth_code", "rate_limited", { userId: session.user.id, suffix: "" });
    // Codes may have been turned off since the last one was sent, and it is refused then.
    const codesOn = codeStillAllowed(session.user.id, address);
    if (!(await context.env.DB.prepare(`SELECT 1 WHERE ${codesOn.sql}`).bind(...codesOn.bindings).first())) throw conflict(CODES_OFF);
    // Sign-in codes use up the same limit but never confirm a session, so without a code of its own the dialog has none to take.
    if (!(await hasLiveConfirmCode(context.env, address, session.tokenHash))) throw tooMany(WAIT_FOR_CODES);
    // Its own error: the code already sent still works, so the dialog goes on to take it.
    throw codesPaused(CODES_PAUSED);
  }
  const mailed = await issueSignInCode(context.env, address, (work) => context.ctx.waitUntil(work), session.tokenHash);
  await auditFor(context, { userId: session.user.id, action: "reauth_code", target: "", outcome: mailed ? "done" : "refused" }).run();
  if (!mailed) throw conflict(CODES_OFF);
  return json({ ok: true, sentTo: maskedAddress(address) });
}

async function verifyReauthCode(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const address = session.user.email;
  const code = text(asBody(await readJson(context.request, 2_000)), "code", { max: 12 }).replace(/\s/g, "");
  const redeemed = (await rateLimit(context.env, "signInAttempt", [{ ip: context.ip }])) ? await redeemWithinLimit(context.env, (work) => context.ctx.waitUntil(work), address, code, session.tokenHash) : null;
  if (!redeemed) {
    await recordCapped(context, "reauth", "code:rate_limited", { userId: session.user.id, suffix: "" });
    throw tooMany();
  }
  const { userId, triesLeft } = redeemed;
  if (userId !== session.user.id) {
    await auditFor(context, { userId: session.user.id, action: "reauth", target: "code", outcome: "refused" }).run();
    throw badRequest(triesLeft > 0 ? WRONG_CODE : NO_LIVE_CODE, { field: "code" });
  }
  const { DB } = context.env;
  // Checked again as the session is stored: codes may have been turned off since the code was read.
  const codesOn = codeStillAllowed(session.user.id, address);
  const rotated = await rotateSessionStatement(DB, session.tokenHash, codesOn);
  const moved = sessionLive(rotated.tokenHash);
  const [stored] = await DB.batch([
    rotated.statement,
    markReauthenticatedStatement(DB, rotated.tokenHash, "code"),
    endSessionStatement(DB, session.tokenHash, moved),
    auditFor(context, { userId: session.user.id, action: "reauth", target: "code", outcome: "done" }, moved),
  ]);
  if (!stored?.meta.changes) {
    // The history explains "not_allowed" as codes being off, which a session that ran out meanwhile is not.
    const stillOn = await DB.prepare(`SELECT 1 WHERE ${codesOn.sql}`).bind(...codesOn.bindings).first();
    await auditFor(context, { userId: session.user.id, action: "reauth", target: stillOn ? "code:session_ended" : "code:not_allowed", outcome: "refused" }).run();
    throw conflict(NOT_CONFIRMED);
  }
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(rotated.token, session.endsAt) });
}

/** "a••••@example.com": enough to recognise the inbox without spelling out the address on screen. */
export function maskedAddress(address: string): string {
  const at = address.lastIndexOf("@");
  return at < 1 ? address : `${address[0]}••••${address.slice(at)}`;
}

/** Open during maintenance: turning it off needs a recent sign-in, which an owner without a passkey gets here. */
export const REAUTH_PATHS = ["/me/reauth/code", "/me/reauth/code/verify"] as const;

export function reauthRoutes(router: Router<ApiContext>): void {
  router.post(REAUTH_PATHS[0], sendReauthCode).post(REAUTH_PATHS[1], verifyReauthCode);
}
