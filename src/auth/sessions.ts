// Sessions: a random token in a __Host- cookie, stored only as its SHA-256 hash. Every request
// re-reads the person's role and whether they are disabled, so a change takes effect at once.

import { HOUR_MS, MINUTE_MS, type Role, SESSION } from "../config";
import type { SqlCondition } from "../db/audit";
import { randomId, randomToken, sha256Hex } from "../lib/crypto";
import { isoAfter, nowIso, SQL_NOW } from "../lib/time";
import { IDLE_MINUTES_SQL, MAX_HOURS_SQL, sessionOpen } from "./session-limits";

export type SignInMethod = "passkey" | "code" | "invite";

/** How someone proved who they are. A passkey, or the address a code went to, is named, so losing it can still refuse the session. `confirms` is the token hash of the session a passkey confirms. */
export type SignInProof = { method: "invite" } | { method: "code"; email: string } | { method: "passkey"; passkeyId: string; confirms?: string };

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  adminTheme: "light" | "dark" | "auto";
  firstSignInAt: string | null;
  passkeys: number;
  passkeyRequired: boolean;
}

export interface Session {
  tokenHash: string;
  user: SessionUser;
  authenticatedAt: string;
  method: SignInMethod;
  /** The site asks everyone for a passkey (Settings › Security). */
  passkeysForAll: boolean;
  /** When it ends with no further activity: the idle limit or the longest session, whichever comes first. */
  signsOutAt: number;
  /** The end of the longest session, however busy the person is. */
  endsAt: number;
}

export interface SessionMeta {
  userAgent: string;
  ipPrefix: string;
  /** "City, CC" from Cloudflare's reading of the address, or empty. */
  place: string;
}

/** The cookie goes when its session must end at the latest; the server decides on every request all the same. */
export function sessionCookie(token: string, endsAt: number): string {
  return `${SESSION.cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))}`;
}

export const clearedSessionCookie = (): string => `${SESSION.cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/**
 * The rule of mayUseCodes (./codes.ts) as SQL, checked again as the session is stored: a first passkey
 * or a settings save that lands between checking the code and this insert ends sessions that exist
 * by then, and would miss this one. So would a new sign-in email, so the address must still be theirs.
 */
export const codeStillAllowed = (userId: string, email: string): SqlCondition => ({
  sql: `EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)
        AND (NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?)
          OR (EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'owner')
              AND EXISTS (SELECT 1 FROM settings WHERE key = 'security' AND json_extract(value_json, '$.ownerEmailCodes') = 1)))`,
  bindings: [userId, email, userId, userId],
});

/** What must still hold as the session is stored; whatever ended it a moment earlier missed this session. */
function stillAllowed(userId: string, proof: SignInProof): SqlCondition {
  if (proof.method === "code") return codeStillAllowed(userId, proof.email);
  if (proof.method === "passkey") {
    const held: SqlCondition = { sql: "EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?)", bindings: [proof.passkeyId, userId] };
    if (!proof.confirms) return held;
    // Someone may sign this session out from another browser while the passkey is checked; that stands.
    return { sql: `${held.sql} AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND ${sessionOpen("sessions")})`, bindings: [...held.bindings, proof.confirms, userId] };
  }
  return { sql: "1", bindings: [] };
}

/**
 * Starts a session and returns the token for the cookie. The token itself is never stored. Returns
 * null when emailed codes stopped for the person, or their address changed or passkey was removed, during the sign-in,
 * or when the session a passkey confirms has ended. A confirmation keeps the sign-in id, so signing that
 * sign-in out from a list drawn earlier still reaches it, and the start time, so the longest session is not extended.
 * The session it confirms, and `replaces`, the one this browser had, end in the same transaction: left open beside the
 * new one, it would be out of reach of the list and of logging out.
 */
export async function createSession(db: D1Database, userId: string, proof: SignInProof, meta: SessionMeta, replaces: string | null = null): Promise<string | null> {
  const token = randomToken(SESSION.tokenBytes);
  const tokenHash = await sha256Hex(token);
  const now = nowIso();
  const allowed = stillAllowed(userId, proof);
  const signedIn = { sql: "EXISTS (SELECT 1 FROM sessions made WHERE made.token_hash = ?)", bindings: [tokenHash] };
  const confirms = proof.method === "passkey" ? (proof.confirms ?? null) : null;
  const [created] = await db.batch([
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix, place, sign_in_id)
         SELECT ?, ?, COALESCE((SELECT created_at FROM sessions WHERE token_hash = ?), ?), ?, COALESCE((SELECT expires_at FROM sessions WHERE token_hash = ?), ?),
                ?, ?, ?, ?, ?, COALESCE((SELECT COALESCE(sign_in_id, created_at) FROM sessions WHERE token_hash = ?), ?) WHERE ${allowed.sql}`,
      )
      .bind(tokenHash, userId, confirms, now, now, confirms, isoAfter(SESSION.absoluteMs), now, proof.method, meta.userAgent, meta.ipPrefix, meta.place, confirms, randomId(), ...allowed.bindings),
    db.prepare(`UPDATE users SET first_sign_in_at = ? WHERE id = ? AND first_sign_in_at IS NULL AND ${signedIn.sql}`).bind(now, userId, ...signedIn.bindings),
    ...[...new Set([confirms, replaces])].filter((old) => old !== null).map((old) => endSessionStatement(db, old, signedIn)),
  ]);
  return created?.meta.changes ? token : null;
}

interface SessionRow {
  token_hash: string;
  authenticated_at: string;
  method: SignInMethod;
  created_at: string;
  last_seen_at: string;
  idle_minutes: number;
  max_hours: number;
  id: string;
  email: string;
  name: string;
  role: Role;
  admin_theme: SessionUser["adminTheme"];
  first_sign_in_at: string | null;
  passkeys: number;
  passkey_required: number;
  passkeys_for_all: number | null;
}

/**
 * Returns the live session for the request's cookie, or null. Idle, expired, ended and disabled all
 * read as none. A request counts as activity unless the admin marks it as its own polling.
 */
export async function readSession(db: D1Database, request: Request): Promise<Session | null> {
  const token = readCookie(request, SESSION.cookieName);
  if (!token || token.length > 100) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT s.token_hash, s.authenticated_at, s.method, s.created_at, s.last_seen_at, u.id, u.email, u.name, u.role, u.admin_theme, u.first_sign_in_at,
              u.passkey_required, (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
              (SELECT json_extract(value_json, '$.requirePasskeys') FROM settings WHERE key = 'security') AS passkeys_for_all,
              ${IDLE_MINUTES_SQL} AS idle_minutes, ${MAX_HOURS_SQL} AS max_hours
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND u.disabled_at IS NULL AND ${sessionOpen("s")}`,
    )
    .bind(tokenHash)
    .first<SessionRow>();
  if (!row) return null;
  // A page that belongs to someone else is refused by the caller, so it is not this person's activity.
  const pageOf = request.headers.get(SESSION.personHeader);
  const touch = !request.headers.has(SESSION.backgroundHeader) && (pageOf === null || pageOf === row.id) && Date.parse(row.last_seen_at) < now - SESSION.touchEveryMs;
  if (touch) {
    // The limits are checked again as this is written: an owner may have shortened them since the read,
    // and a session past the new limit must not come back.
    const { meta } = await db.prepare(`UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND ${sessionOpen("sessions")}`).bind(nowIso(now), tokenHash).run();
    if (!meta.changes) return null;
  }
  const endsAt = Date.parse(row.created_at) + row.max_hours * HOUR_MS;
  return {
    tokenHash,
    authenticatedAt: row.authenticated_at,
    method: row.method,
    passkeysForAll: row.passkeys_for_all === 1,
    signsOutAt: Math.min((touch ? now : Date.parse(row.last_seen_at)) + row.idle_minutes * MINUTE_MS, endsAt),
    endsAt,
    user: { id: row.id, email: row.email, name: row.name, role: row.role, adminTheme: row.admin_theme, firstSignInAt: row.first_sign_in_at, passkeys: row.passkeys, passkeyRequired: row.passkey_required === 1 },
  };
}

export const isRecentSignIn = (session: Session, now: number = Date.now()): boolean => Date.parse(session.authenticatedAt) > now - SESSION.recentMs;

/** For a statement that may run only while the asking session is open, whatever ended it or shortened the limits since the request was let in. */
export const sessionLive = (tokenHash: string): SqlCondition => ({ sql: `EXISTS (SELECT 1 FROM sessions s WHERE s.token_hash = ? AND ${sessionOpen("s")})`, bindings: [tokenHash] });

/** The same for what only an owner may do: a disabled or demoted owner's last request changes nothing. */
export const ownerSessionLive = (tokenHash: string): SqlCondition => ({
  sql: `EXISTS (SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND ${sessionOpen("s")} AND u.role = 'owner' AND u.disabled_at IS NULL)`,
  bindings: [tokenHash],
});

export const endSessionStatement = (db: D1Database, tokenHash: string, onlyIf: SqlCondition = { sql: "1", bindings: [] }): D1PreparedStatement =>
  db.prepare(`UPDATE sessions SET ended_at = ${SQL_NOW} WHERE token_hash = ? AND ended_at IS NULL AND (${onlyIf.sql})`).bind(tokenHash, ...onlyIf.bindings);

/**
 * Ends every session of a person and cancels their pending email change in the same batch. Ending all
 * sessions means the account may be in the wrong hands (a lost device, Log out everywhere, a disabled
 * account, an owner reset), and a pending change asked for from one of those sessions must not
 * survive to move the account to an address the attacker holds. With `onlyIf`, nothing ends unless
 * the condition holds, for a batch whose main change is guarded the same way.
 */
export const endAllSessionsStatements = (db: D1Database, userId: string, onlyIf?: SqlCondition): D1PreparedStatement[] => endOtherSessionsStatements(db, userId, "", onlyIf);

/** The same for every session but one, whose token hash is `keptTokenHash`. */
export const endOtherSessionsStatements = (db: D1Database, userId: string, keptTokenHash: string, onlyIf: SqlCondition = { sql: "1", bindings: [] }): D1PreparedStatement[] => {
  return [
    db.prepare(`UPDATE sessions SET ended_at = ${SQL_NOW} WHERE user_id = ? AND ended_at IS NULL AND token_hash != ? AND (${onlyIf.sql})`).bind(userId, keptTokenHash, ...onlyIf.bindings),
    cancelEmailChangesStatement(db, userId, onlyIf),
  ];
};

/** A person's email change whose link still works, to go after `user_id = ?`. */
export const pendingEmailChange = (): SqlCondition => ({ sql: "used_at IS NULL AND expires_at > ?", bindings: [nowIso()] });

/** Cancels a person's pending email change, for when one of their sessions may be in the wrong hands. */
export const cancelEmailChangesStatement = (db: D1Database, userId: string, onlyIf: SqlCondition = { sql: "1", bindings: [] }): D1PreparedStatement => {
  const pending = pendingEmailChange();
  return db.prepare(`UPDATE email_changes SET used_at = ? WHERE user_id = ? AND ${pending.sql} AND (${onlyIf.sql})`).bind(nowIso(), userId, ...pending.bindings, ...onlyIf.bindings);
};

/**
 * The sign-in of a session row `s` is not the one `keptTokenHash` belongs to. A session that moved to
 * a new token leaves its old row behind with the same sign_in_id, and that row is still the same sign-in.
 * Rows stored before migration 0011 have no id and go by their start time.
 */
const otherSignIn = (keptTokenHash: string): SqlCondition => ({
  sql: "COALESCE(s.sign_in_id, s.created_at) IS NOT (SELECT COALESCE(kept.sign_in_id, kept.created_at) FROM sessions kept WHERE kept.token_hash = ? AND kept.user_id = s.user_id)",
  bindings: [keptTokenHash],
});

/**
 * Cancels open invites sent from an emailed-code sign-in by people who have a passkey, apart from the
 * sign-in `keptTokenHash` belongs to: someone with only the mailbox could have sent them to return by.
 * The database stamps both times compared here (SQL_NOW), so an invite sent together with a log out
 * counts as that session's, and one sent after signing in again does not. A session confirmed with a
 * code keeps its start time, so for that row the code counts from when it was entered: an invite sent
 * before, under a passkey sign-in, stays.
 */
export const cancelCodeInvitesStatement = (db: D1Database, keptTokenHash: string, onlyIf: SqlCondition = { sql: "1", bindings: [] }): D1PreparedStatement => {
  const other = otherSignIn(keptTokenHash);
  return db
    .prepare(
      `UPDATE invites SET used_at = ? WHERE used_at IS NULL AND invited_by IN (SELECT user_id FROM passkeys)
       AND EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = invites.invited_by AND s.method = 'code' AND ${other.sql}
                   AND MAX(s.created_at, s.authenticated_at) <= invites.created_at AND (s.ended_at IS NULL OR s.ended_at >= invites.created_at))
       AND (${onlyIf.sql})`,
    )
    .bind(nowIso(), ...other.bindings, ...onlyIf.bindings);
};

/**
 * For when codes for owners are turned off: ends the sessions an emailed code opened for people who
 * have a passkey, and cancels an email change asked for by anyone who had such a session and the
 * invites sent from one, so someone with only the mailbox can neither move the account to their own
 * address nor come back through an invite. A session that has ended
 * counts too, as logging out leaves the change pending. The session of the owner saving it stays.
 * Passkeys added from such a session stay as well: removing them could lock out the real owner, who
 * is emailed about each one.
 */
export const endCodeSessionsStatements = (db: D1Database, keptTokenHash: string): D1PreparedStatement[] => {
  const other = otherSignIn(keptTokenHash);
  return [
    db
      .prepare(
        `UPDATE email_changes SET used_at = ? WHERE used_at IS NULL AND user_id IN (SELECT user_id FROM passkeys)
         AND user_id IN (SELECT s.user_id FROM sessions s WHERE s.method = 'code' AND ${other.sql})`,
      )
      .bind(nowIso(), ...other.bindings),
    cancelCodeInvitesStatement(db, keptTokenHash),
    db.prepare(`UPDATE sessions SET ended_at = ${SQL_NOW} WHERE method = 'code' AND ended_at IS NULL AND token_hash != ? AND user_id IN (SELECT user_id FROM passkeys)`).bind(keptTokenHash),
  ];
};

/** A session on its way to a new token: `statement` stores it there. */
export interface MovedSession {
  token: string;
  tokenHash: string;
  statement: D1PreparedStatement;
}

/**
 * Moves a live session to a new token, keeping its sign-in time, method and expiry. The old row is
 * ended by the caller's batch (it ends every session but the new one), so the old cookie stops
 * working the moment the new one exists. Nothing is stored for a session that ran out since the request
 * was let in, or unless `onlyIf` holds.
 */
export async function rotateSessionStatement(db: D1Database, oldTokenHash: string, onlyIf: SqlCondition = { sql: "1", bindings: [] }): Promise<MovedSession> {
  const token = randomToken(SESSION.tokenBytes);
  const tokenHash = await sha256Hex(token);
  const statement = db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix, place, sign_in_id)
       SELECT ?, user_id, created_at, ?, expires_at, authenticated_at, method, user_agent, ip_prefix, place, sign_in_id FROM sessions WHERE token_hash = ? AND ${sessionOpen("sessions")} AND (${onlyIf.sql})`,
    )
    .bind(tokenHash, nowIso(), oldTokenHash, ...onlyIf.bindings);
  return { token, tokenHash, statement };
}

/** Re-stamps the sign-in time after a fresh passkey or code check, for actions that need a recent sign-in. */
export const markReauthenticatedStatement = (db: D1Database, tokenHash: string, method: SignInMethod): D1PreparedStatement =>
  db.prepare("UPDATE sessions SET authenticated_at = ?, method = ? WHERE token_hash = ?").bind(nowIso(), method, tokenHash);

/**
 * True when the person must add a passkey before doing anything else: they had one and lost them
 * all, the site asks everyone for one, or they are an owner whose 7-day grace after their first
 * sign-in has run out.
 */
export function mustAddPasskey(session: Session, graceMs: number, now: number = Date.now()): boolean {
  if (session.user.passkeys > 0) return false;
  if (session.user.passkeyRequired || session.passkeysForAll) return true;
  return session.user.role === "owner" && session.user.firstSignInAt !== null && Date.parse(session.user.firstSignInAt) < now - graceMs;
}

/**
 * When an owner without a passkey must have added one: 7 days after their first sign-in. Null when no
 * grace period is running, because they have a passkey, are not an owner, have not signed in yet, the
 * site asks them for one now, or the period is over (mustAddPasskey then sends them to the step).
 */
export function passkeyDeadline(session: Session, graceMs: number, now: number = Date.now()): string | null {
  if (session.user.role !== "owner" || session.user.firstSignInAt === null || mustAddPasskey(session, graceMs, now) || session.user.passkeys > 0) return null;
  return new Date(Date.parse(session.user.firstSignInAt) + graceMs).toISOString();
}
