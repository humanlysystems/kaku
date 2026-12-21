// Invites: only an owner invites. The link holds a random token, stored only as a hash, that works
// once within 24 hours. Accepting creates the account and signs the person in.

import { INVITE_TTL_MS, type Role } from "../config";
import { randomId, randomToken, sha256Hex } from "../lib/crypto";
import { isoAfter, nowIso } from "../lib/time";
import { outboxInsert } from "../mail/outbox";
import { conflict } from "../http/respond";

export const inviteLink = (env: Env, adminPath: string, token: string): string => `${env.SITE_ORIGIN}${adminPath}/invite#${token}`;

/** Creates an invite and queues its email. Returns the invite id. */
export async function createInvite(env: Env, options: { email: string; role: Role; invitedBy: string | null; adminPath: string; siteName: string }): Promise<string> {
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
  });
  await env.DB.batch([
    // A new invite replaces any earlier unused one for the same address.
    env.DB.prepare("UPDATE invites SET used_at = ? WHERE email = ? AND used_at IS NULL").bind(nowIso(), options.email),
    env.DB.prepare("INSERT INTO invites (id, email, role, token_hash, expires_at, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, options.email, options.role, await sha256Hex(token), isoAfter(INVITE_TTL_MS), options.invitedBy, nowIso()),
    mail.statement,
  ]);
  await env.MAIL_QUEUE.send({ outboxId: mail.id });
  return id;
}

/**
 * Redeems an invite token and returns the user it signs in: a new account, or the existing owner
 * whose access is being recovered with `kaku reset-owner`.
 */
export async function acceptInvite(db: D1Database, token: string, name: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const invite = await db
    .prepare("UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email, role")
    .bind(nowIso(), await sha256Hex(token), nowIso())
    .first<{ email: string; role: Role }>();
  if (!invite) return null;
  const existing = await db.prepare("SELECT id FROM users WHERE email = ?").bind(invite.email).first<{ id: string }>();
  if (existing) {
    // A recovery invite re-enables the account with the role it was issued for.
    await db.prepare("UPDATE users SET disabled_at = NULL, role = ? WHERE id = ?").bind(invite.role, existing.id).run();
    return existing.id;
  }
  const id = randomId();
  await db.prepare("INSERT INTO users (id, email, name, role, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, invite.email, name, invite.role, nowIso()).run();
  return id;
}
