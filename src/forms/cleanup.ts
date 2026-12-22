// The daily clean-up of what people threw away: spam, and deleted comments. Each is erased 30 days
// after it was discarded, as WordPress empties its trash. Network hashes older than 30 days go too.

import { DAY_MS, KEEP } from "../config";
import { LAST_ERASE_KEY } from "../db/site-state";
import { isoBefore, nowIso } from "../lib/time";

/**
 * Starts the 30 days for newly discarded items, then erases those whose time is up. The start is
 * written here rather than by each route and check that discards something, so none can forget it;
 * an item is therefore kept up to a day longer, never shorter.
 *
 * Spam goes for good. A deleted comment keeps its empty row, as in Erase a person's data, because
 * replies to it still show under "This comment was deleted".
 *
 * Site versions built while an erased comment was public still hold it. They all started before it was
 * discarded, so the last erase moves up to that time and the Publisher drops them. It never moves back,
 * which would bring back versions an earlier erase ruled out.
 */
export async function eraseDiscarded(env: Env): Promise<void> {
  const { DB } = env;
  const now = nowIso();
  const cutoff = isoBefore(KEEP.discardedDays * DAY_MS);
  const [, , , comments, deleted, messages] = await DB.batch([
    DB.prepare("UPDATE comments SET discarded_at = ? WHERE status IN ('spam', 'deleted') AND discarded_at IS NULL").bind(now),
    DB.prepare("UPDATE messages SET discarded_at = ? WHERE status = 'spam' AND discarded_at IS NULL").bind(now),
    DB.prepare(
      `INSERT INTO site_state (key, value, updated_at)
       SELECT ?, MAX(discarded_at), ? FROM comments WHERE was_public = 1 AND status IN ('spam', 'deleted') AND discarded_at < ? AND (name != '' OR body != '') HAVING COUNT(*) > 0
       ON CONFLICT (key) DO UPDATE SET value = MAX(value, excluded.value), updated_at = excluded.updated_at`,
    ).bind(LAST_ERASE_KEY, now, cutoff),
    DB.prepare("DELETE FROM comments WHERE status = 'spam' AND discarded_at < ?").bind(cutoff),
    DB.prepare(
      `UPDATE comments SET name = '', email = NULL, email_hash = NULL, name_hash = NULL, ip_hash = '', spam_score = NULL, body = ''
       WHERE status = 'deleted' AND discarded_at < ? AND (name != '' OR body != '' OR ip_hash != '' OR email_hash IS NOT NULL OR email IS NOT NULL)`,
    ).bind(cutoff),
    DB.prepare("DELETE FROM messages WHERE status = 'spam' AND discarded_at < ?").bind(cutoff),
    // Past this age the network hash says nothing about today's spam (src/forms/network.ts).
    ...(["comments", "messages"] as const).map((table) => DB.prepare(`UPDATE ${table} SET ip_hash = '' WHERE ip_hash != '' AND created_at < ?`).bind(isoBefore(KEEP.networkHashDays * DAY_MS))),
  ]);
  const erased = { spamComments: comments?.meta.changes ?? 0, deletedComments: deleted?.meta.changes ?? 0, spamMessages: messages?.meta.changes ?? 0 };
  if (erased.spamComments + erased.deletedComments + erased.spamMessages > 0) console.log(JSON.stringify({ event: "discarded_erased", ...erased }));
}
