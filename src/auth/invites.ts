// Invites: only an owner invites. The link holds a random token, stored only as a hash, that works
// once within 24 hours. Accepting creates the account and signs the person in.

import { INVITE_TTL_MS, type Role } from "../config";
import { randomId, randomToken, sha256Hex } from "../lib/crypto";
import { isoAfter, nowIso, SQL_NOW } from "../lib/time";
import { nudgeMailQueue, outboxInsert } from "../mail/outbox";
import { conflict } from "../http/respond";
import { endAllSessionsStatements } from "./sessions";
import type { SqlCondition } from "../db/audit";

export const inviteLink = (env: Env, adminPath: string, token: string): string => `${env.SITE_ORIGIN}${adminPath}/invite#${token}`;

/**
 * Creates an invite and queues its email. Returns the invite id, or null when `onlyWhile` no longer
 * holds. `record` gives the audit row, stored in the same batch, so no invite goes out without one.
 */
export async function createInvite(env: Env, options: { email: string; role: Role; invitedBy: string | null; adminPath: string; siteName: string; onlyWhile: SqlCondition }, record: (id: string, onlyIf: SqlCondition) => D1PreparedStatement): Promise<string | null> {
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(options.email).first();
  if (existing) throw conflict("Someone with that email address already has an account.");
  const token = randomToken();
  const id = randomId();
  const mail = outboxInsert(env.DB, {
    kind: "invite",
    to: options.email,
    subject: `You are invited to ${options.siteName}`,
    text: `You are invited to help run ${options.siteName}.\n\nOpen this link within 24 hours to set up your account:\n${inviteLink(env, options.adminPath, token)}\n\nThe link works once. If you were not expecting this, you can ignore it.\n`,
    relatedId: id,
  }, options.onlyWhile);
  const results = await env.DB.batch([
    // A new invite replaces any earlier unused one for the same address.
    env.DB.prepare(`UPDATE invites SET used_at = ? WHERE email = ? AND used_at IS NULL AND ${options.onlyWhile.sql}`).bind(nowIso(), options.email, ...options.onlyWhile.bindings),
    env.DB.prepare(`INSERT INTO invites (id, email, role, token_hash, expires_at, invited_by, created_at) SELECT ?, ?, ?, ?, ?, ?, ${SQL_NOW} WHERE ${options.onlyWhile.sql}`).bind(id, options.email, options.role, await sha256Hex(token), isoAfter(INVITE_TTL_MS), options.invitedBy, ...options.onlyWhile.bindings),
    record(id, options.onlyWhile),
    mail.statement,
  ]);
  if (!results.at(-1)?.meta.changes) return null;
  await nudgeMailQueue(env, [mail.id]);
  return id;
}

/**
 * Redeems an invite token and returns the user it signs in: a new account, or the existing owner
 * whose access is being recovered with `kaku reset-owner`.
 */
export async function acceptInvite(db: D1Database, token: string, name: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const invite = await db
    .prepare("UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email, role, invited_by, delivery_status")
    .bind(nowIso(), await sha256Hex(token), nowIso())
    .first<{ email: string; role: Role; invited_by: string | null; delivery_status: string }>();
  if (!invite) return null;
  const existing = await db.prepare("SELECT id FROM users WHERE email = ?").bind(invite.email).first<{ id: string }>();
  if (existing) {
    // Only the reset command's printed invite recovers an account. A stray invite sent from the
    // admin cannot re-enable someone an owner has since disabled.
    if (invite.invited_by !== null || invite.delivery_status !== "printed") return null;
    // A recovery invite re-enables the account with the role it was issued for. Recovery assumes the
    // old passkeys and sessions may be in someone else's hands, so all of them end here, with every
    // open invite the account sent, and the person adds a new passkey before anything else.
    await db.batch([
      db.prepare("UPDATE users SET disabled_at = NULL, role = ?, passkey_required = 1 WHERE id = ?").bind(invite.role, existing.id),
      db.prepare("DELETE FROM passkeys WHERE user_id = ?").bind(existing.id),
      ...endAllSessionsStatements(db, existing.id),
      db.prepare("UPDATE invites SET used_at = ? WHERE invited_by = ? AND used_at IS NULL").bind(nowIso(), existing.id),
    ]);
    return existing.id;
  }
  const created = await db
    .prepare("INSERT INTO users (id, email, name, role, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id")
    .bind(randomId(), invite.email, name, invite.role, nowIso())
    .first<{ id: string }>();
  return created?.id ?? null;
}
