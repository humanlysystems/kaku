// Repeated spam from one network. Each comment and message keeps a keyed hash of the network it came
// from for 30 days; once enough of them are in Spam, the next one from there goes to Spam too.

import { DAY_MS, FORMS, KEEP } from "../config";
import { keyedHash } from "../lib/crypto";
import { isoBefore } from "../lib/time";
import { limitKey } from "../limiter";

/** The keyed hash of a visitor's network: one IPv4 address, or the /64 an IPv6 visitor usually holds. */
export const networkHash = (env: Env, ip: string): Promise<string> => keyedHash(env.HASH_SECRET, limitKey({ ip }));

/**
 * True once this network has enough comments and messages in Spam from the last 30 days. Marking one
 * Not spam takes it out of the count. The caller stores what it sends to Spam for this reason with no
 * network hash, so the rule never feeds itself and a shared network is free again when the spam that
 * started it is 30 days old.
 */
export async function isSpamNetwork(db: D1Database, network: string): Promise<boolean> {
  const since = isoBefore(KEEP.networkHashDays * DAY_MS);
  const row = await db
    .prepare("SELECT (SELECT COUNT(*) FROM comments WHERE status = 'spam' AND ip_hash = ? AND created_at > ?) + (SELECT COUNT(*) FROM messages WHERE status = 'spam' AND ip_hash = ? AND created_at > ?) AS n")
    .bind(network, since, network, since)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= FORMS.spamNetworkItems;
}
