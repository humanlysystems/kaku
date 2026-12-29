// Your account (every role) and Users (owners): name, admin theme, passkeys, sessions, invites,
// roles and log out everywhere.

import { type ApiContext, auditFor, requireCapability, requireRecentSignIn, requireSession } from "./context";
import { OWNER_PASSKEY_GRACE_MS, ROLES, type Role } from "../config";
import { recordCapped } from "./auth";
import { mayUseCodes } from "../auth/codes";
import { createInvite } from "../auth/invites";
import { confirmEmailChange, emailChangedNotice, requestEmailChange } from "../auth/email-change";
import { finishRegistration, registrationOptions } from "../auth/passkeys";
import { cancelCodeInvitesStatement, cancelEmailChangesStatement, endAllSessionsStatements, endOtherSessionsStatements, type MovedSession, mustAddPasskey, ownerSessionLive, passkeyDeadline, pendingEmailChange, readSession, rotateSessionStatement, sessionCookie, sessionLive } from "../auth/sessions";
import { sessionOpen } from "../auth/session-limits";
import { WebAuthnError } from "../auth/webauthn";
import { auditRowWritten, type SqlCondition } from "../db/audit";
import { readSettings, type SettingsGroups } from "../db/settings";
import { clearLimit, rateLimit, underLimit } from "../limiter";
import { randomId } from "../lib/crypto";
import { maintenanceError, maintenanceOn } from "../publisher/maintenance";
import { nowIso, SQL_NOW } from "../lib/time";
import { nudgeMailQueue, outboxInsert, queueMail } from "../mail/outbox";
import { badRequest, conflict, json, notFound, readJson, tooMany, unauthorized } from "../http/respond";
import { asBody, bool, email, oneOf, text } from "../http/validate";
import type { Router } from "../http/router";
import { nameChangeOp, profileRoutes } from "./profiles";
import { REAUTH_PATHS, reauthRoutes } from "./reauth";
import { sendJob } from "../publisher/ops";

async function me(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  // Every writer dates and schedules entries in the site's time zone, and only owners can read Settings.
  const [{ timeZone: siteTimeZone }, security] = await Promise.all([readSettings(context.env.DB, "general"), readSettings(context.env.DB, "security")]);
  // Lengths of time rather than times of day, so a computer with a wrong clock still counts them right.
  const signsOutInMs = Math.max(0, session.signsOutAt - Date.now());
  const signedInAgoMs = Math.max(0, Date.now() - Date.parse(session.authenticatedAt));
  return json({ siteTimeZone, signsOutInMs, signedInAgoMs, codesAllowed: mayUseCodes(session.user, security), user: session.user, method: session.method, authenticatedAt: session.authenticatedAt, mustAddPasskey: mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS), passkeyDeadline: passkeyDeadline(session, OWNER_PASSKEY_GRACE_MS), passkeysForAll: session.passkeysForAll });
}

async function updateMe(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const body = asBody(await readJson(context.request, 8_000));
  // The colour switch sends no name: the page may hold one that was changed elsewhere since.
  const name = body.name === undefined ? session.user.name : text(body, "name", { max: 100 });
  const adminTheme = oneOf(body, "adminTheme", ["light", "dark", "auto"] as const);
  const changed = [...(name !== session.user.name ? ["name"] : []), ...(adminTheme !== session.user.adminTheme ? ["adminTheme"] : [])];
  const recorded = name !== session.user.name ? nameChangeOp(context.env.DB, session.user.id) : null;
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE users SET name = COALESCE(?, name), admin_theme = ? WHERE id = ?").bind(body.name === undefined ? null : name, adminTheme, session.user.id),
    ...(recorded?.statements ?? []),
    ...(changed.length ? [auditFor(context, { action: "profile_updated", target: changed.join(","), outcome: "done" })] : []),
  ]);
  await sendJob(context.env, recorded?.jobId ?? null);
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
    // who had only read the mailbox is signed out too, and the invites they sent are cancelled. This
    // session goes on under a new token, so a cookie copied while a code was enough stops working.
    const rotated = session.user.passkeys === 0 ? await rotateSessionStatement(context.env.DB, session.tokenHash) : null;
    const added = await finishRegistration(
      context.env,
      session.tokenHash,
      rotated,
      session.user.id,
      { clientDataJSON: text(response, "clientDataJSON", { max: 4096 }), attestationObject: text(response, "attestationObject", { max: 16_384 }), transports },
      text(body, "label", { max: 60, optional: true }) || "Passkey",
      (id, stored) => [
        ...(rotated
          ? [
              // Before the sessions end, so one that is still open counts however late its invite arrived.
              cancelCodeInvitesStatement(context.env.DB, rotated.tokenHash, { sql: `invited_by = ? AND ${stored.sql}`, bindings: [session.user.id, ...stored.bindings] }),
              ...endOtherSessionsStatements(context.env.DB, session.user.id, rotated.tokenHash, stored),
            ]
          : []),
        auditFor(context, { action: "passkey_added", target: id, outcome: "done" }, stored),
      ],
    );
    await noticePasskeyChange(context, "added");
    return json({ ok: true, ...added }, 200, rotated ? { "Set-Cookie": sessionCookie(rotated.token, session.endsAt) } : {});
  } catch (error) {
    if (!(error instanceof WebAuthnError)) throw error;
    await auditFor(context, { action: "passkey_added", outcome: "refused" }).run();
    throw badRequest(error.message);
  }
}

/** Emails an account holder about a change to how they sign in. The change stands even if the mail cannot be queued. */
async function noticeSignInChange(context: ApiContext, to: string, subject: string, message: string): Promise<void> {
  try {
    await queueMail(context.env, { kind: "new_device", to, subject, text: message });
  } catch (error) {
    console.error(JSON.stringify({ event: "sign_in_notice_failed", message: error instanceof Error ? error.message : String(error) }));
  }
}

/** Tells the account holder by email whenever a passkey is added or removed. */
const noticePasskeyChange = (context: ApiContext, change: "added" | "removed", to: string = requireSession(context).user.email): Promise<void> =>
  noticeSignInChange(
    context,
    to,
    `A passkey was ${change}`,
    // Emailed codes stop with the first passkey, so someone whose mailbox was used to add one may be locked out.
    `A passkey was ${change} on your account at ${new Date().toUTCString()}.\n\nIf this was not you, sign in, remove passkeys you do not recognise and use Sign out everywhere else under Your account. If you cannot sign in, ask an owner of the site to do it for you.\n`,
  );

/**
 * Deletes a passkey with its audit row, and with `endSessions` every session of its holder, in one
 * batch. With `keepLast` the last one stays: an owner's passkey is what keeps their mailbox alone from
 * being enough. The count is part of each statement, so two removals at once cannot both pass.
 */
async function deletePasskey(context: ApiContext, passkey: { id: string; userId: string }, options: { keepLast: boolean; endSessions: boolean; target: string }): Promise<"deleted" | "last" | "missing"> {
  const { DB } = context.env;
  const removable: SqlCondition = {
    sql: "EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?) AND (? = 0 OR (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1)",
    bindings: [passkey.id, passkey.userId, options.keepLast ? 1 : 0, passkey.userId],
  };
  const results = await DB.batch([
    auditFor(context, { action: "passkey_removed", target: options.target, outcome: "done" }, removable),
    ...(options.endSessions ? endAllSessionsStatements(DB, passkey.userId, removable) : []),
    DB.prepare(`DELETE FROM passkeys WHERE id = ? AND ${removable.sql}`).bind(passkey.id, ...removable.bindings),
  ]);
  if (results.at(-1)?.meta.changes) return "deleted";
  return (await DB.prepare("SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?").bind(passkey.id, passkey.userId).first()) ? "last" : "missing";
}

async function removePasskey(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireRecentSignIn(context);
  const security = await readSettings(context.env.DB, "security");
  const id = params.id ?? "";
  const keepLast = session.user.role === "owner" && !security.ownerEmailCodes;
  const outcome = await deletePasskey(context, { id, userId: session.user.id }, { keepLast, endSessions: false, target: id });
  if (outcome !== "deleted") throw outcome === "last" ? conflict("Add another passkey before removing your last one.") : notFound();
  await noticePasskeyChange(context, "removed");
  return json({ ok: true });
}

async function listMySessions(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  // A confirmation in another tab may have moved this session to a new token since the request was let in, and for a
  // moment both rows are open: a sign-in is told by its id, as in endMySession, and listed once.
  const { results } = await context.env.DB.prepare(
    `SELECT token_hash, created_at, last_seen_at, user_agent, ip_prefix, place, method, COALESCE(sign_in_id, created_at) AS sign_in,
       COALESCE(sign_in_id, created_at) = (SELECT COALESCE(sign_in_id, created_at) FROM sessions WHERE token_hash = ?) AS current
     FROM sessions s WHERE user_id = ? AND ${sessionOpen("s")} ORDER BY last_seen_at DESC LIMIT 50`,
  )
    .bind(session.tokenHash, session.user.id)
    .all<{ sign_in: string; current: number; token_hash: string; created_at: string; last_seen_at: string; user_agent: string; ip_prefix: string; place: string; method: string }>();
  // The hash identifies a session to end it; it is not the cookie and cannot sign anyone in.
  return json({
    sessions: results
      .filter((row, index) => results.findIndex((one) => one.sign_in === row.sign_in) === index)
      .map(({ token_hash: tokenHash, sign_in: _signIn, current, ...row }) => ({ ...row, id: tokenHash.slice(0, 16), current: current === 1 })),
  });
}

/**
 * Ends one of the person's own sessions. Ending another one also cancels their pending email change:
 * the session may be a stranger's, and the link it asked for would still move the account. A
 * confirmation moves a session to a new token, so the row the person was shown may have ended while its
 * sign-in goes on: every open row of that sign-in ends. Rows stored before migration 0011 have no sign-in id
 * and go by their start time, which a confirmation keeps. A session that has ended by itself since it was listed
 * still has its email change cancelled, and that counts as done; with nothing left to do the answer is 404.
 */
async function endMySession(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireSession(context);
  if (!/^[0-9a-f]{16}$/.test(params.id ?? "")) throw notFound();
  const { DB } = context.env;
  const id = params.id ?? "";
  const sameSignIn: SqlCondition = {
    sql: "user_id = ? AND (substr(token_hash, 1, 16) = ? OR COALESCE(sign_in_id, created_at) IN (SELECT COALESCE(sign_in_id, created_at) FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ?))",
    bindings: [session.user.id, id, session.user.id, id],
  };
  const isOther: SqlCondition = {
    sql: `EXISTS (SELECT 1 FROM sessions WHERE ${sameSignIn.sql}) AND NOT EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND ${sameSignIn.sql})`,
    bindings: [...sameSignIn.bindings, session.tokenHash, ...sameSignIn.bindings],
  };
  const isOpen: SqlCondition = { sql: `EXISTS (SELECT 1 FROM sessions WHERE ${sessionOpen("sessions")} AND ${sameSignIn.sql})`, bindings: sameSignIn.bindings };
  const pending = pendingEmailChange();
  const hasWork: SqlCondition = {
    sql: `(${isOpen.sql}) OR (${isOther.sql} AND EXISTS (SELECT 1 FROM email_changes WHERE user_id = ? AND ${pending.sql}))`,
    bindings: [...isOpen.bindings, ...isOther.bindings, session.user.id, ...pending.bindings],
  };
  // The log comes first and the session ends last: each looks at what the statements after it change.
  const [, cancelled, ended] = await DB.batch([
    auditFor(context, { action: "session_ended", target: id, outcome: "done" }, hasWork),
    cancelEmailChangesStatement(DB, session.user.id, isOther),
    DB.prepare(`UPDATE sessions SET ended_at = ${SQL_NOW} WHERE ${sessionOpen("sessions")} AND ${sameSignIn.sql}`).bind(...sameSignIn.bindings),
  ]);
  if (!ended?.meta.changes && !cancelled?.meta.changes) throw notFound();
  return json({ ok: true });
}

/**
 * Sign out everywhere else: ends the person's other sessions and cancels their pending email change,
 * also when no other session is open. Whoever asked for that change may have logged out since, and the
 * link in their mailbox would still move the account. This session goes on under a new token, so a
 * copied cookie stops working too.
 */
async function endMyOtherSessions(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const { DB } = context.env;
  const rotated = await rotateSessionStatement(DB, session.tokenHash);
  const kept = sessionLive(rotated.tokenHash);
  const [stored] = await DB.batch([
    rotated.statement,
    ...endOtherSessionsStatements(DB, session.user.id, rotated.tokenHash, kept),
    auditFor(context, { action: "session_ended", target: "others", outcome: "done" }, kept),
  ]);
  if (!stored?.meta.changes) throw unauthorized();
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(rotated.token, session.endsAt) });
}

// Changing the sign-in email (src/auth/email-change.ts)

/** Mails a confirm link to the new address and a notice to the current one; nothing changes yet. */
async function requestEmailChangeRoute(context: ApiContext): Promise<Response> {
  const session = requireRecentSignIn(context);
  const address = email(asBody(await readJson(context.request, 8_000)), "email");
  if (address === session.user.email.toLowerCase()) throw badRequest("That is already your sign-in email.", { field: "email" });
  if (!(await rateLimit(context.env, "emailChange", [{ user: session.user.id }]))) throw tooMany("Too many email changes in the last hour. Wait a while and try again.");
  const siteName = (await readSettings(context.env.DB, "general")).title;
  const id = await requestEmailChange(
    context.env,
    { userId: session.user.id, sessionTokenHash: session.tokenHash, oldEmail: session.user.email, newEmail: address, adminPath: context.adminPath, siteName },
    (requestId, asking) => auditFor(context, { action: "email_change_requested", target: requestId, outcome: "done" }, asking),
  );
  if (!id) throw unauthorized();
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
  const { DB } = context.env;
  const token = text(asBody(await readJson(context.request, 8_000)), "token", { max: 100 });
  // The body may have arrived slowly, and nothing is written while the database is restored.
  if (await maintenanceOn(context.env)) throw maintenanceError();
  const siteName = (await readSettings(DB, "general")).title;
  const stored: { moved: MovedSession | null; noticeId: string } = { moved: null, noticeId: "" };
  const outcome = await confirmEmailChange(DB, token, async (change, applied) => {
    const kept = context.session?.user.id === change.userId ? await rotateSessionStatement(DB, context.session.tokenHash, applied) : null;
    const notice = outboxInsert(DB, emailChangedNotice(siteName, change.oldEmail, change.newEmail), applied);
    stored.moved = kept;
    stored.noticeId = notice.id;
    return [
      ...(kept ? [kept.statement] : []),
      DB.prepare(`UPDATE sessions SET ended_at = ${SQL_NOW} WHERE user_id = ? AND ended_at IS NULL AND token_hash != ? AND ${applied.sql}`).bind(change.userId, kept?.tokenHash ?? "", ...applied.bindings),
      notice.statement,
      auditFor(context, { userId: change.userId, action: "email_changed", target: change.userId, outcome: "done" }, applied),
    ];
  });
  if (!outcome.ok) {
    await auditFor(context, { action: "email_changed", target: outcome.reason, outcome: "refused" }).run();
    throw badRequest(EMAIL_CHANGE_REFUSALS[outcome.reason]);
  }
  await nudgeMailQueue(context.env, [stored.noticeId]);
  const { moved } = stored;
  // The session may have run out or been ended by now; the address changed all the same.
  const isOpen = moved && context.session && (await DB.prepare(`SELECT 1 FROM sessions WHERE token_hash = ? AND ${sessionOpen("sessions")}`).bind(moved.tokenHash).first());
  const body = { ok: true, email: outcome.newEmail, signedIn: Boolean(isOpen) };
  return isOpen ? json(body, 200, { "Set-Cookie": sessionCookie(moved.token, context.session!.endsAt) }) : json(body);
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
  const id = await createInvite(context.env, { email: address, role, invitedBy: session.user.id, adminPath: context.adminPath, siteName, onlyWhile: ownerSessionLive(session.tokenHash) }, (inviteId, sent) =>
    auditFor(context, { action: "invite", target: `${role}:${inviteId}`, outcome: "done" }, sent),
  );
  if (!id) throw unauthorized();
  return json({ ok: true, id });
}

async function resendInvite(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const session = requireRecentSignIn(context);
  const invite = await context.env.DB.prepare("SELECT email, role FROM invites WHERE id = ? AND used_at IS NULL").bind(params.id).first<{ email: string; role: Role }>();
  if (!invite) throw notFound();
  const siteName = (await readSettings(context.env.DB, "general")).title;
  const id = await createInvite(context.env, { email: invite.email, role: invite.role, invitedBy: session.user.id, adminPath: context.adminPath, siteName, onlyWhile: ownerSessionLive(session.tokenHash) }, (inviteId, sent) =>
    auditFor(context, { action: "invite_resent", target: inviteId, outcome: "done" }, sent),
  );
  if (!id) throw unauthorized();
  return json({ ok: true, id });
}

async function cancelInvite(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const { DB } = context.env;
  const open: SqlCondition = { sql: "EXISTS (SELECT 1 FROM invites WHERE id = ? AND used_at IS NULL)", bindings: [params.id ?? ""] };
  const [, cancelled] = await DB.batch([
    auditFor(context, { action: "invite_cancelled", target: params.id ?? "", outcome: "done" }, open),
    DB.prepare("UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(nowIso(), params.id ?? ""),
  ]);
  if (cancelled?.meta.changes) return json({ ok: true });
  // Someone who has already joined still has access, so "cancelled" would be wrong.
  if (await DB.prepare("SELECT 1 FROM invites WHERE id = ?").bind(params.id ?? "").first()) throw conflict("This invite is no longer open: it was accepted, cancelled or sent again.");
  throw notFound();
}

/**
 * Changes a person's role or disables them. The last active owner cannot lose that role. Someone made
 * an owner needs a passkey first while emailed codes for owners are off, so access to their mailbox
 * alone never becomes access to an owner's account. An owner who loses the role or is disabled takes
 * the open invites they sent with them, or one to their own second address would bring them back.
 */
async function updateUser(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const asking = requireRecentSignIn(context);
  const { DB } = context.env;
  const body = asBody(await readJson(context.request, 8_000));
  const target = await DB.prepare("SELECT id, name, email, role, disabled_at FROM users WHERE id = ?").bind(params.id).first<{ id: string; name: string; email: string; role: Role; disabled_at: string | null }>();
  if (!target) throw notFound();
  const role = oneOf(body, "role", ROLES, target.role);
  const disabled = bool(body, "disabled", target.disabled_at !== null);
  const losesOwner = target.role === "owner" && (role !== "owner" || disabled);
  const needsPasskey = role === "owner" && target.role !== "owner" && !(await readSettings(DB, "security")).ownerEmailCodes;
  const changed = role !== target.role || disabled !== (target.disabled_at !== null);
  // The guards sit in the statements themselves, so two owners demoting each other at once cannot both
  // succeed, and an owner disabled during this request cannot undo it. The person must also still be as
  // read above, so a role saved at the same moment as Disable does not write their access back.
  const live = ownerSessionLive(asking.tokenHash);
  const allowed: SqlCondition = {
    sql: `${live.sql} AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = ? AND disabled_at IS ?)
          AND (? = 0 OR (SELECT COUNT(*) FROM users WHERE role = 'owner' AND disabled_at IS NULL AND id != ?) > 0)
          AND (? = 0 OR EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?))`,
    bindings: [...live.bindings, target.id, target.role, target.disabled_at, losesOwner ? 1 : 0, target.id, needsPasskey ? 1 : 0, target.id],
  };
  // The audit row carries the guards and everything else follows from it, since the change may end the
  // asking owner's own session or role halfway through the batch.
  const auditId = randomId();
  const applied = auditRowWritten(auditId);
  const [recorded] = await DB.batch([
    auditFor(context, { id: auditId, action: "user_updated", target: `${target.id}:${role}${disabled ? ":disabled" : ""}`, outcome: "done" }, allowed),
    DB.prepare(`UPDATE users SET role = ?, disabled_at = ? WHERE id = ? AND ${applied.sql}`).bind(role, disabled ? (target.disabled_at ?? nowIso()) : null, target.id, ...applied.bindings),
    ...(changed ? endAllSessionsStatements(DB, target.id, applied) : []),
    ...(losesOwner ? [DB.prepare(`UPDATE invites SET used_at = ? WHERE invited_by = ? AND used_at IS NULL AND ${applied.sql}`).bind(nowIso(), target.id, ...applied.bindings)] : []),
  ]);
  if (recorded?.meta.changes) return json({ ok: true });
  if (!(await readSession(DB, context.request))) throw unauthorized();
  const current = await DB.prepare("SELECT role, disabled_at FROM users WHERE id = ?").bind(target.id).first<{ role: Role; disabled_at: string | null }>();
  if (current?.role !== target.role || current.disabled_at !== target.disabled_at) throw conflict(`Someone else changed ${target.name || target.email} at the same moment, so yours was not saved. Reload the page and try again.`);
  if (needsPasskey) throw conflict(`${target.name || target.email} needs a passkey to be an owner. Ask them to add one under Your account first.`);
  throw conflict(`${target.name || target.email} is the only owner, so this can’t change. Invite another owner first.`);
}

/** One person for Manage a user: their details, passkeys and how many sessions are open. */
async function readUser(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const { DB } = context.env;
  const user = await DB.prepare("SELECT id, email, name, role, created_at, disabled_at, first_sign_in_at FROM users WHERE id = ?").bind(params.id).first<Omit<CodePerson, "passkeys">>();
  if (!user) throw notFound();
  const [passkeys, sessions] = await DB.batch<Record<string, unknown>>([
    DB.prepare("SELECT id, label, algorithm, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at").bind(params.id),
    // By sign-in, as in listMySessions: a confirmation has two open rows for a moment.
    DB.prepare(`SELECT COUNT(DISTINCT COALESCE(sign_in_id, created_at)) AS n FROM sessions s WHERE user_id = ? AND ${sessionOpen("s")}`).bind(params.id),
  ]);
  const blocked = await codesBlocked(context, { ...user, passkeys: passkeys?.results.length ?? 0 }, await readSettings(DB, "security"));
  return json({ user, codesBlocked: blocked, passkeys: passkeys?.results ?? [], sessions: Number(sessions?.results[0]?.n ?? 0) });
}

/**
 * An owner removes someone else's passkey, for a lost device. An owner keeps their last one while
 * emailed codes for owners are off, as in Your account.
 */
async function removeUserPasskey(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  requireRecentSignIn(context);
  const { DB } = context.env;
  const target = await DB.prepare("SELECT role, email FROM users WHERE id = ?").bind(params.id).first<{ role: Role; email: string }>();
  if (!target) throw notFound();
  const security = await readSettings(DB, "security");
  // A removed passkey usually means a lost device, so whoever holds it loses the sessions it opened.
  // passkey_required is already set from their first registration, so the next sign-in asks for a new one.
  const keepLast = target.role === "owner" && !security.ownerEmailCodes;
  const outcome = await deletePasskey(context, { id: params.passkeyId ?? "", userId: params.id ?? "" }, { keepLast, endSessions: true, target: `${params.id}:${params.passkeyId}` });
  if (outcome !== "deleted") throw outcome === "last" ? conflict("An owner keeps their last passkey while emailed codes for owners are off.") : notFound();
  await noticePasskeyChange(context, "removed", target.email);
  return json({ ok: true });
}

/**
 * Lifts the block that 100 wrong codes put on a person's address, and any pause on asking for codes.
 * An owner decides, because the block is what bounds guessing at codes. The person hears about it by
 * email: someone was guessing at their account, and can now ask for codes again.
 */
async function allowCodes(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  requireRecentSignIn(context);
  const target = await context.env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(params.id).first<{ email: string }>();
  if (!target) throw notFound();
  // Recorded first: a lifted block with no row would hide who lifted it.
  await auditFor(context, { action: "codes_allowed", target: params.id ?? "", outcome: "done" }).run();
  await Promise.all([clearLimit(context.env, "codeFailure", { email: target.email }), clearLimit(context.env, "codeRequest", { email: target.email })]);
  await noticeSignInChange(
    context,
    target.email,
    "Sign-in codes work for your account again",
    `Sign-in codes had stopped for your account, because too many wrong or repeated ones were asked for or entered with your address. An owner of the site allowed them again at ${new Date().toUTCString()}.\n\nIf those tries were not yours, someone may be trying to get into your account. Adding a passkey stops emailed codes for it.\n`,
  );
  return json({ ok: true });
}

async function logOutEverywhere(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireSession(context);
  if (params.id !== session.user.id) requireCapability(context, "users");
  requireRecentSignIn(context);
  await context.env.DB.batch([...endAllSessionsStatements(context.env.DB, params.id ?? ""), auditFor(context, { action: "log_out_everywhere", target: params.id ?? "", outcome: "done" })]);
  return json({ ok: true });
}

async function signInHistory(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireSession(context);
  if (params.id !== session.user.id) requireCapability(context, "users");
  // Confirming it's you with an emailed code (`reauth`) is listed too: it opens what a fresh sign-in does.
  // Anyone can fail to sign in as someone, so refused tries have their own, shorter limit and cannot
  // push the sign-ins that worked off the list.
  const newest = "SELECT * FROM (SELECT action, target, outcome, ip_prefix, place, user_agent, at FROM audit_log WHERE user_id = ?1 AND action IN ('sign_in', 'reauth') AND outcome";
  const rows = `${newest} = 'done' ORDER BY at DESC LIMIT 40) UNION ALL ${newest} != 'done' ORDER BY at DESC LIMIT 10)`;
  // A passkey removed since leaves its sign-ins without a name.
  const label = "(SELECT label FROM passkeys WHERE user_id = ?1 AND 'passkey:' || id = target) AS passkey_label";
  const { results } = await context.env.DB.prepare(`SELECT *, ${label} FROM (${rows}) ORDER BY at DESC`).bind(params.id).all();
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
    .post("/me/sessions/end-others", endMyOtherSessions)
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
  profileRoutes(router);
  reauthRoutes(router);
}

/** What someone who must add a passkey may still call, by method and path. */
export const PASSKEY_SETUP_ROUTES: ReadonlySet<string> = new Set(["GET /me", "GET /me/passkeys", "POST /me/passkeys", "POST /me/passkeys/options", ...REAUTH_PATHS.map((path) => `POST ${path}`)]);

/** Account routes a signed-out visitor may call: confirming a new email from the link in its mailbox. */
export const PUBLIC_ACCOUNT_ROUTES = new Set(["/account/email/confirm"]);
