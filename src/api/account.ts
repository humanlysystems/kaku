// Your account (every role) and Users (owners): name, admin theme, passkeys, sessions, invites,
// roles and log out everywhere.

import { type ApiContext, auditFor, requireCapability, requireRecentSignIn, requireSession } from "./context";
import { OWNER_PASSKEY_GRACE_MS, ROLES, type Role } from "../config";
import { recordCapped } from "./auth";
import { mayUseCodes } from "../auth/codes";
import { createInvite } from "../auth/invites";
import { confirmEmailChange, emailChangedNotice, requestEmailChange } from "../auth/email-change";
import { finishRegistration, registrationOptions } from "../auth/passkeys";
import { endAllSessionsStatements, endOtherSessionsStatements, mustAddPasskey, rotateSessionStatement, sessionCookie } from "../auth/sessions";
import { WebAuthnError } from "../auth/webauthn";
import { readSettings, type SettingsGroups } from "../db/settings";
import { clearLimit, rateLimit, underLimit } from "../limiter";
import { nowIso } from "../lib/time";
import { outboxInsert, queueMail } from "../mail/outbox";
import { badRequest, conflict, json, notFound, readJson, tooMany } from "../http/respond";
import { asBody, bool, email, oneOf, text } from "../http/validate";
import type { Router } from "../http/router";

async function me(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  return json({ user: session.user, method: session.method, authenticatedAt: session.authenticatedAt, mustAddPasskey: mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS), passkeysForAll: session.passkeysForAll });
}

async function updateMe(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const body = asBody(await readJson(context.request, 8_000));
  const name = text(body, "name", { max: 100 });
  const adminTheme = oneOf(body, "adminTheme", ["light", "dark", "auto"] as const);
  const changed = [...(name !== session.user.name ? ["name"] : []), ...(adminTheme !== session.user.adminTheme ? ["adminTheme"] : [])];
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE users SET name = ?, admin_theme = ? WHERE id = ?").bind(name, adminTheme, session.user.id),
    ...(changed.length ? [auditFor(context, { action: "profile_updated", target: changed.join(","), outcome: "done" })] : []),
  ]);
  return json({ ok: true });
}

async function listPasskeys(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const { results } = await context.env.DB.prepare("SELECT id, label, algorithm, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at").bind(session.user.id).all();
  return json({ passkeys: results });
}

/** Adding a passkey needs a sign-in within the last 10 minutes, which an invite or code sign-in just gave. */
const requirePasskeyChange = (context: ApiContext) => requireRecentSignIn(context);

async function passkeyRegistrationOptions(context: ApiContext): Promise<Response> {
  const session = requirePasskeyChange(context);
  const siteName = (await readSettings(context.env.DB, "general")).title;
  return json(await registrationOptions(context.env, session.tokenHash, session.user, siteName));
}

async function addPasskey(context: ApiContext): Promise<Response> {
  const session = requirePasskeyChange(context);
  const body = asBody(await readJson(context.request, 64_000));
  const credential = asBody(body.credential);
  const response = asBody(credential.response);
  const transports = Array.isArray(response.transports) ? response.transports.filter((item): item is string => typeof item === "string").slice(0, 8) : [];
  try {
    // The first passkey ends emailed codes, so sessions a code opened elsewhere end with it: someone
    // who had only read the mailbox is signed out too. This session stays.
    const isFirst = session.user.passkeys === 0;
    const added = await finishRegistration(
      context.env,
      session.tokenHash,
      session.user.id,
      { clientDataJSON: text(response, "clientDataJSON", { max: 4096 }), attestationObject: text(response, "attestationObject", { max: 16_384 }), transports },
      text(body, "label", { max: 60, optional: true }) || "Passkey",
      (id) => [...(isFirst ? endOtherSessionsStatements(context.env.DB, session.user.id, session.tokenHash) : []), auditFor(context, { action: "passkey_added", target: id, outcome: "done" })],
    );
    await noticePasskeyChange(context, "added");
    return json({ ok: true, ...added });
  } catch (error) {
    if (!(error instanceof WebAuthnError)) throw error;
    await auditFor(context, { action: "passkey_added", outcome: "refused" }).run();
    throw badRequest(error.message);
  }
}

/** Tells the account holder by email whenever a passkey is added or removed. */
async function noticePasskeyChange(context: ApiContext, change: "added" | "removed", to: string = requireSession(context).user.email): Promise<void> {
  try {
    await queueMail(context.env, {
      kind: "new_device",
      to,
      subject: `A passkey was ${change}`,
      // Emailed codes stop with the first passkey, so someone whose mailbox was used to add one may be locked out.
      text: `A passkey was ${change} on your account at ${new Date().toUTCString()}.\n\nIf this was not you, sign in, remove passkeys you do not recognise and use Log out everywhere. If you cannot sign in, ask an owner of the site to do it for you.\n`,
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "passkey_notice_failed", message: error instanceof Error ? error.message : String(error) }));
  }
}

async function removePasskey(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireRecentSignIn(context);
  const security = await readSettings(context.env.DB, "security");
  // An owner whose emailed codes are off would lock themself out by removing their last passkey. The
  // count is checked inside the DELETE so two removals at once cannot both pass.
  const keepOne = session.user.role === "owner" && !security.ownerEmailCodes ? 1 : 0;
  const removed = await context.env.DB.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ? AND (? = 0 OR (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1) RETURNING id")
    .bind(params.id, session.user.id, keepOne, session.user.id)
    .first();
  if (!removed) {
    const exists = await context.env.DB.prepare("SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?").bind(params.id, session.user.id).first();
    throw exists ? conflict("Add another passkey before removing your last one.") : notFound();
  }
  await auditFor(context, { action: "passkey_removed", target: params.id, outcome: "done" }).run();
  await noticePasskeyChange(context, "removed");
  return json({ ok: true });
}

async function listMySessions(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const { results } = await context.env.DB.prepare("SELECT token_hash, created_at, last_seen_at, user_agent, ip_prefix, method FROM sessions WHERE user_id = ? AND ended_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 50")
    .bind(session.user.id, new Date().toISOString())
    .all<{ token_hash: string; created_at: string; last_seen_at: string; user_agent: string; ip_prefix: string; method: string }>();
  // The hash identifies a session to end it; it is not the cookie and cannot sign anyone in.
  return json({
    sessions: results.map(({ token_hash: tokenHash, ...row }) => ({ ...row, id: tokenHash.slice(0, 16), current: tokenHash === session.tokenHash })),
  });
}

async function endMySession(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireSession(context);
  if (!/^[0-9a-f]{16}$/.test(params.id ?? "")) throw notFound();
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE sessions SET ended_at = ? WHERE user_id = ? AND substr(token_hash, 1, 16) = ? AND ended_at IS NULL").bind(new Date().toISOString(), session.user.id, params.id),
    auditFor(context, { action: "session_ended", target: params.id ?? "", outcome: "done" }),
  ]);
  return json({ ok: true });
}

// Changing the sign-in email (src/auth/email-change.ts)

/** Mails a confirm link to the new address and a notice to the current one; nothing changes yet. */
async function requestEmailChangeRoute(context: ApiContext): Promise<Response> {
  const session = requireRecentSignIn(context);
  const address = email(asBody(await readJson(context.request, 8_000)), "email");
  if (address === session.user.email.toLowerCase()) throw badRequest("That is already your sign-in email.", { field: "email" });
  if (!(await rateLimit(context.env, "emailChange", [{ user: session.user.id }]))) throw tooMany("Too many email changes in the last hour. Wait a while and try again.");
  const siteName = (await readSettings(context.env.DB, "general")).title;
  const id = await requestEmailChange(context.env, { userId: session.user.id, oldEmail: session.user.email, newEmail: address, adminPath: context.adminPath, siteName });
  await auditFor(context, { action: "email_change_requested", target: id, outcome: "done" }).run();
  return json({ ok: true });
}

const EMAIL_CHANGE_REFUSALS = {
  invalid: "This link has expired or was already used. Ask for a new one from Your account.",
  stale: "This link is for an address change that no longer applies. Ask for a new one from Your account.",
  taken: "Another account already uses that email address.",
} as const;

/**
 * Opened from the link in the new mailbox, signed in or not: the token alone proves the mailbox, and
 * the request behind it needed a recent sign-in. Ends every session of the account except the one
 * confirming, when that one belongs to the same person; that one continues under a new token, so a
 * cookie copied before the change stops working. The old address hears that the change is done.
 */
async function confirmEmailChangeRoute(context: ApiContext): Promise<Response> {
  if (!(await rateLimit(context.env, "signInAttempt", [{ ip: context.ip }]))) {
    await recordCapped(context, "email_changed", "rate_limited");
    throw tooMany();
  }
  const outcome = await confirmEmailChange(context.env.DB, text(asBody(await readJson(context.request, 8_000)), "token", { max: 100 }));
  if (!outcome.ok) {
    await auditFor(context, { action: "email_changed", target: outcome.reason, outcome: "refused" }).run();
    throw badRequest(EMAIL_CHANGE_REFUSALS[outcome.reason]);
  }
  const { DB } = context.env;
  const keptHash = context.session?.user.id === outcome.userId ? context.session.tokenHash : null;
  const rotated = keptHash ? await rotateSessionStatement(DB, keptHash) : null;
  const keep = rotated?.tokenHash ?? "";
  const siteName = (await readSettings(DB, "general")).title;
  const notice = outboxInsert(DB, emailChangedNotice(siteName, outcome.oldEmail, outcome.newEmail));
  await DB.batch([
    ...(rotated ? [rotated.statement] : []),
    DB.prepare("UPDATE sessions SET ended_at = ? WHERE user_id = ? AND ended_at IS NULL AND token_hash != ?").bind(nowIso(), outcome.userId, keep),
    notice.statement,
    auditFor(context, { userId: outcome.userId, action: "email_changed", target: outcome.userId, outcome: "done" }),
  ]);
  await context.env.MAIL_QUEUE.send({ outboxId: notice.id });
  const body = { ok: true, email: outcome.newEmail, signedIn: rotated !== null };
  return rotated ? json(body, 200, { "Set-Cookie": sessionCookie(rotated.token) }) : json(body);
}

// Users (owners only)

interface CodePerson {
  email: string;
  role: Role;
  passkeys: number;
  first_sign_in_at: string | null;
  disabled_at: string | null;
}

/** Whether too many wrong codes have stopped codes for someone who would otherwise sign in with them. */
async function codesBlocked(context: ApiContext, person: CodePerson, security: SettingsGroups["security"]): Promise<boolean> {
  if (person.disabled_at || !mayUseCodes(person, security)) return false;
  return !(await underLimit(context.env, "codeFailure", { email: person.email }));
}

async function listUsers(context: ApiContext): Promise<Response> {
  requireCapability(context, "users");
  const { DB } = context.env;
  const users = await DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.created_at, u.disabled_at, u.first_sign_in_at,
            (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
            (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
     FROM users u ORDER BY u.created_at`,
  ).all<CodePerson>();
  const invites = await DB.prepare("SELECT id, email, role, delivery_status, expires_at, created_at FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC").bind(new Date().toISOString()).all();
  const security = await readSettings(DB, "security");
  const people = await Promise.all(users.results.map(async (person) => ({ ...person, codesBlocked: await codesBlocked(context, person, security) })));
  return json({ users: people, invites: invites.results });
}

async function inviteUser(context: ApiContext): Promise<Response> {
  requireCapability(context, "users");
  const session = requireRecentSignIn(context);
  const body = asBody(await readJson(context.request, 8_000));
  const address = email(body, "email");
  const role = oneOf(body, "role", ROLES);
  const siteName = (await readSettings(context.env.DB, "general")).title;
  const id = await createInvite(context.env, { email: address, role, invitedBy: session.user.id, adminPath: context.adminPath, siteName });
  await auditFor(context, { action: "invite", target: `${role}:${id}`, outcome: "done" }).run();
  return json({ ok: true, id });
}

async function resendInvite(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const session = requireRecentSignIn(context);
  const invite = await context.env.DB.prepare("SELECT email, role FROM invites WHERE id = ? AND used_at IS NULL").bind(params.id).first<{ email: string; role: Role }>();
  if (!invite) throw notFound();
  const siteName = (await readSettings(context.env.DB, "general")).title;
  const id = await createInvite(context.env, { email: invite.email, role: invite.role, invitedBy: session.user.id, adminPath: context.adminPath, siteName });
  await auditFor(context, { action: "invite_resent", target: id, outcome: "done" }).run();
  return json({ ok: true, id });
}

async function cancelInvite(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(new Date().toISOString(), params.id),
    auditFor(context, { action: "invite_cancelled", target: params.id ?? "", outcome: "done" }),
  ]);
  return json({ ok: true });
}

/**
 * Changes a person's role or disables them. The last active owner cannot lose that role. Someone made
 * an owner needs a passkey first while emailed codes for owners are off: the change ends their
 * sessions, and without one they could not sign in again.
 */
async function updateUser(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  requireRecentSignIn(context);
  const { DB } = context.env;
  const body = asBody(await readJson(context.request, 8_000));
  const target = await DB.prepare("SELECT id, name, email, role, disabled_at FROM users WHERE id = ?").bind(params.id).first<{ id: string; name: string; email: string; role: Role; disabled_at: string | null }>();
  if (!target) throw notFound();
  const role = oneOf(body, "role", ROLES, target.role);
  const disabled = bool(body, "disabled", target.disabled_at !== null);
  const losesOwner = target.role === "owner" && (role !== "owner" || disabled);
  const needsPasskey = role === "owner" && target.role !== "owner" && !(await readSettings(DB, "security")).ownerEmailCodes;
  // The guards sit in the statement itself, so two owners demoting each other at once cannot both succeed.
  const updated = await DB.prepare(
    `UPDATE users SET role = ?, disabled_at = ? WHERE id = ?
       AND (? = 0 OR (SELECT COUNT(*) FROM users WHERE role = 'owner' AND disabled_at IS NULL AND id != ?) > 0)
       AND (? = 0 OR EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?))
     RETURNING id`,
  )
    .bind(role, disabled ? (target.disabled_at ?? new Date().toISOString()) : null, target.id, losesOwner ? 1 : 0, target.id, needsPasskey ? 1 : 0, target.id)
    .first();
  if (!updated && needsPasskey) throw conflict(`${target.name || target.email} needs a passkey to be an owner. Ask them to add one under Your account first.`);
  if (!updated) throw conflict(`${target.name || target.email} is the only owner, so this can’t change. Invite another owner first.`);
  const changed = role !== target.role || disabled !== (target.disabled_at !== null);
  await DB.batch([
    ...(changed ? endAllSessionsStatements(DB, target.id) : []),
    auditFor(context, { action: "user_updated", target: `${target.id}:${role}${disabled ? ":disabled" : ""}`, outcome: "done" }),
  ]);
  return json({ ok: true });
}

/** One person for Manage a user: their details, passkeys and how many sessions are open. */
async function readUser(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const { DB } = context.env;
  const user = await DB.prepare("SELECT id, email, name, role, created_at, disabled_at, first_sign_in_at FROM users WHERE id = ?").bind(params.id).first<Omit<CodePerson, "passkeys">>();
  if (!user) throw notFound();
  const [passkeys, sessions] = await DB.batch<Record<string, unknown>>([
    DB.prepare("SELECT id, label, algorithm, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at").bind(params.id),
    DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND ended_at IS NULL AND expires_at > ?").bind(params.id, new Date().toISOString()),
  ]);
  const blocked = await codesBlocked(context, { ...user, passkeys: passkeys?.results.length ?? 0 }, await readSettings(DB, "security"));
  return json({ user, codesBlocked: blocked, passkeys: passkeys?.results ?? [], sessions: Number(sessions?.results[0]?.n ?? 0) });
}

/**
 * An owner removes someone else's passkey, for a lost device. An owner who cannot use emailed codes
 * keeps their last one, checked inside the DELETE as for Your account.
 */
async function removeUserPasskey(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  requireRecentSignIn(context);
  const { DB } = context.env;
  const target = await DB.prepare("SELECT role, email FROM users WHERE id = ?").bind(params.id).first<{ role: Role; email: string }>();
  if (!target) throw notFound();
  const security = await readSettings(DB, "security");
  const keepOne = target.role === "owner" && !security.ownerEmailCodes ? 1 : 0;
  const removed = await DB.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ? AND (? = 0 OR (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1) RETURNING id")
    .bind(params.passkeyId, params.id, keepOne, params.id)
    .first();
  if (!removed) {
    const exists = await DB.prepare("SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?").bind(params.passkeyId, params.id).first();
    throw exists ? conflict("An owner keeps their last passkey while emailed codes for owners are off.") : notFound();
  }
  // A removed passkey usually means a lost device, so whoever holds it loses the sessions it opened.
  // passkey_required is already set from their first registration, so the next sign-in asks for a new one.
  await DB.batch([...endAllSessionsStatements(DB, params.id ?? ""), auditFor(context, { action: "passkey_removed", target: `${params.id}:${params.passkeyId}`, outcome: "done" })]);
  await noticePasskeyChange(context, "removed", target.email);
  return json({ ok: true });
}

/**
 * Lifts the block that 100 wrong codes put on a person's address, and any pause on asking for codes.
 * An owner decides, because the block is what bounds guessing at codes.
 */
async function allowCodes(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  requireRecentSignIn(context);
  const target = await context.env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(params.id).first<{ email: string }>();
  if (!target) throw notFound();
  // Recorded first: a lifted block with no row would hide who lifted it.
  await auditFor(context, { action: "codes_allowed", target: params.id ?? "", outcome: "done" }).run();
  await Promise.all([clearLimit(context.env, "codeFailure", { email: target.email }), clearLimit(context.env, "codeRequest", { email: target.email })]);
  return json({ ok: true });
}

async function logOutEverywhere(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireSession(context);
  if (params.id !== session.user.id) requireCapability(context, "users");
  await context.env.DB.batch([...endAllSessionsStatements(context.env.DB, params.id ?? ""), auditFor(context, { action: "log_out_everywhere", target: params.id ?? "", outcome: "done" })]);
  return json({ ok: true });
}

async function signInHistory(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireSession(context);
  if (params.id !== session.user.id) requireCapability(context, "users");
  // Anyone can fail to sign in as someone, so refused tries have their own, shorter limit and cannot
  // push the sign-ins that worked off the list.
  const newest = "SELECT * FROM (SELECT action, target, outcome, ip_prefix, user_agent, at FROM audit_log WHERE user_id = ?1 AND action = 'sign_in' AND outcome";
  const { results } = await context.env.DB.prepare(`${newest} = 'done' ORDER BY at DESC LIMIT 40) UNION ALL ${newest} != 'done' ORDER BY at DESC LIMIT 10) ORDER BY at DESC`).bind(params.id).all();
  return json({ signIns: results });
}

export function accountRoutes(router: Router<ApiContext>): void {
  router
    .get("/me", me)
    .put("/me", updateMe)
    .get("/me/passkeys", listPasskeys)
    .post("/me/passkeys/options", passkeyRegistrationOptions)
    .post("/me/passkeys", addPasskey)
    .delete("/me/passkeys/:id", removePasskey)
    .get("/me/sessions", listMySessions)
    .delete("/me/sessions/:id", endMySession)
    .post("/account/email", requestEmailChangeRoute)
    .post("/account/email/confirm", confirmEmailChangeRoute)
    .get("/users", listUsers)
    .post("/users/invite", inviteUser)
    .post("/invites/:id/resend", resendInvite)
    .delete("/invites/:id", cancelInvite)
    .get("/users/:id", readUser)
    .put("/users/:id", updateUser)
    .delete("/users/:id/passkeys/:passkeyId", removeUserPasskey)
    .post("/users/:id/log-out-everywhere", logOutEverywhere)
    .post("/users/:id/allow-codes", allowCodes)
    .get("/users/:id/sign-ins", signInHistory);
}

/** Routes someone who must add a passkey may still call. */
export const PASSKEY_SETUP_ROUTES = new Set(["/me", "/me/passkeys", "/me/passkeys/options", "/auth/logout"]);

/** Account routes a signed-out visitor may call: confirming a new email from the link in its mailbox. */
export const PUBLIC_ACCOUNT_ROUTES = new Set(["/account/email/confirm"]);
