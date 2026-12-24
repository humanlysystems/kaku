// Sessions inside a copy. Kaku makes them as it makes any session; the tokens stay in the copy.

import { HOUR_MS, SESSION } from "../../src/config";
import { sha256Hex } from "../../src/lib/crypto";
import { createSession as createKakuSession } from "../../src/auth/sessions";

/** Starts a session for someone in the sample site. `hoursAgo` sets when they were last seen. */
export async function createSession(db: D1Database, userId: string, hoursAgo = 0): Promise<string> {
  const token = await createKakuSession(db, userId, { method: "invite" }, { userAgent: "", ipPrefix: "", place: "" });
  if (!token) throw new Error("A sample session was not stored.");
  if (hoursAgo > 0) await db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").bind(new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(), await sha256Hex(token)).run();
  return token;
}

export const SESSION_COOKIE_PAIR = (token: string): string => `${SESSION.cookieName}=${token}`;
