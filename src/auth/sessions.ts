// Sessions: a random token in a __Host- cookie, stored only as its SHA-256 hash. Every request
// re-reads the person's role and whether they are disabled, so a change takes effect at once.

import { type Role, SESSION } from "../config";
import { randomToken, sha256Hex } from "../lib/crypto";
import { isoAfter, isoBefore, nowIso } from "../lib/time";

export type SignInMethod = "passkey" | "code" | "invite";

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
}

export interface SessionMeta {
  userAgent: string;
  ipPrefix: string;
}

export function sessionCookie(token: string): string {
  return `${SESSION.cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(SESSION.absoluteMs / 1000)}`;
}

export const clearedSessionCookie = (): string => `${SESSION.cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/** Starts a session and returns the token for the cookie. The token itself is never stored. */
export async function createSession(db: D1Database, userId: string, method: SignInMethod, meta: SessionMeta): Promise<string> {
  const token = randomToken(SESSION.tokenBytes);
  const now = nowIso();
  await db.batch([
    db
      .prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(await sha256Hex(token), userId, now, now, isoAfter(SESSION.absoluteMs), now, method, meta.userAgent, meta.ipPrefix),
    db.prepare("UPDATE users SET first_sign_in_at = ? WHERE id = ? AND first_sign_in_at IS NULL").bind(now, userId),
  ]);
  return token;
}

interface SessionRow {
  token_hash: string;
  authenticated_at: string;
  method: SignInMethod;
  last_seen_at: string;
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

/** Returns the live session for the request's cookie, or null. Idle, expired, ended and disabled all read as none. */
export async function readSession(db: D1Database, request: Request): Promise<Session | null> {
  const token = readCookie(request, SESSION.cookieName);
  if (!token || token.length > 100) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT s.token_hash, s.authenticated_at, s.method, s.last_seen_at, u.id, u.email, u.name, u.role, u.admin_theme, u.first_sign_in_at,
              u.passkey_required, (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
              (SELECT json_extract(value_json, '$.requirePasskeys') FROM settings WHERE key = 'security') AS passkeys_for_all
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.ended_at IS NULL AND s.expires_at > ? AND s.last_seen_at > ? AND u.disabled_at IS NULL`,
    )
    .bind(tokenHash, nowIso(now), isoBefore(SESSION.idleMs, now))
    .first<SessionRow>();
  if (!row) return null;
  if (Date.parse(row.last_seen_at) < now - SESSION.touchEveryMs) {
    await db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").bind(nowIso(now), tokenHash).run();
  }
  return {
    tokenHash,
    authenticatedAt: row.authenticated_at,
    method: row.method,
    passkeysForAll: row.passkeys_for_all === 1,
    user: { id: row.id, email: row.email, name: row.name, role: row.role, adminTheme: row.admin_theme, firstSignInAt: row.first_sign_in_at, passkeys: row.passkeys, passkeyRequired: row.passkey_required === 1 },
  };
}

export const isRecentSignIn = (session: Session, now: number = Date.now()): boolean => Date.parse(session.authenticatedAt) > now - SESSION.recentMs;

export const endSessionStatement = (db: D1Database, tokenHash: string): D1PreparedStatement =>
  db.prepare("UPDATE sessions SET ended_at = ? WHERE token_hash = ? AND ended_at IS NULL").bind(nowIso(), tokenHash);

/**
 * Ends every session of a person and cancels their pending email change in the same batch. Ending all
 * sessions means the account may be in the wrong hands (a lost device, Log out everywhere, a disabled
 * account, an owner reset), and a pending change asked for from one of those sessions must not
 * survive to move the account to an address the attacker holds.
 */
export const endAllSessionsStatements = (db: D1Database, userId: string): D1PreparedStatement[] => endOtherSessionsStatements(db, userId, "");

/** The same for every session but one, whose token hash is `keptTokenHash`. */
export const endOtherSessionsStatements = (db: D1Database, userId: string, keptTokenHash: string): D1PreparedStatement[] => {
  const now = nowIso();
  return [
    db.prepare("UPDATE sessions SET ended_at = ? WHERE user_id = ? AND ended_at IS NULL AND token_hash != ?").bind(now, userId, keptTokenHash),
    db.prepare("UPDATE email_changes SET used_at = ? WHERE user_id = ? AND used_at IS NULL").bind(now, userId),
  ];
};

/**
 * Moves a live session to a new token, keeping its sign-in time, method and expiry. The old row is
 * ended by the caller's batch (it ends every session but the new one), so the old cookie stops
 * working the moment the new one exists.
 */
export async function rotateSessionStatement(db: D1Database, oldTokenHash: string): Promise<{ token: string; tokenHash: string; statement: D1PreparedStatement }> {
  const token = randomToken(SESSION.tokenBytes);
  const tokenHash = await sha256Hex(token);
  const statement = db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix)
       SELECT ?, user_id, created_at, ?, expires_at, authenticated_at, method, user_agent, ip_prefix FROM sessions WHERE token_hash = ? AND ended_at IS NULL`,
    )
    .bind(tokenHash, nowIso(), oldTokenHash);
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
