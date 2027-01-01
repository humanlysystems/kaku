// Publishing an entry: its working copy is frozen into a new entry_publications row, and the entry's
// pointers move, in the same D1 batch as the numbered site operation. The first statement updates the
// entry only if its version still matches and stamps a new save id; every later statement runs only
// where the entry carries that save id, so a stale request changes nothing.

import { slugHolders } from "../lib/term-slugs";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import type { PublicationData } from "../render/input";
import { recordOp, type Guard, type SiteOp } from "../publisher/ops";
import { entryLabels, type EntryRow } from "./entries";

/**
 * `entry` is the entry as the step left it, read in the same transaction, or the one that was found published: someone
 * else may change it right after.
 */
export type PublishOutcome = { ok: true; immediate?: boolean; version: number; jobId: string | null; entry: EntryRow } | { ok: false; reason: "stale" | "not_published" | "not_scheduled" } | { ok: false; reason: "already_published"; entry: EntryRow };

export interface Actor {
  userId: string;
  userName: string;
  ipPrefix: string;
  userAgent: string;
}

export const savedGuard = (entryId: string, saveId: string): Guard => ({ sql: "EXISTS (SELECT 1 FROM entries WHERE id = ? AND save_id = ?)", binds: [entryId, saveId] });

/** The frozen copy of a working copy, as a publication stores it and the draft preview draws it. */
export async function publicationData(db: D1Database, entry: EntryRow, author: string, publishedAt: string, now: string): Promise<PublicationData> {
  const [labels, revision] = await Promise.all([entryLabels(db, entry.id), db.prepare("SELECT MAX(saved_at) AS saved_at FROM entry_revisions WHERE entry_id = ?").bind(entry.id).first<{ saved_at: string | null }>()]);
  return {
    entryId: entry.id,
    type: entry.type,
    path: entry.public_path,
    section: entry.section,
    title: entry.title,
    subtitle: entry.subtitle,
    body_json: entry.body_json,
    excerpt: entry.excerpt,
    cover_media_id: entry.cover_media_id,
    seo_title: entry.seo_title,
    seo_description: entry.seo_description,
    preview_title: entry.preview_title,
    preview_description: entry.preview_description,
    fields_json: entry.fields_json,
    pinned: entry.pinned,
    menu_order: entry.menu_order,
    tags: labels.tags,
    category: labels.category,
    author,
    author_id: entry.created_by,
    published_at: publishedAt,
    updated_at: now,
    ...(revision?.saved_at ? { saved_at: revision.saved_at } : {}),
  };
}

/** The publication row, its hold on the address and its media references, all behind the guard. */
function publicationStatements(db: D1Database, entry: EntryRow, publicationId: string, data: PublicationData, actor: Actor, guard: Guard, now: string): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO entry_publications (id, entry_id, data_json, published_by, published_at) SELECT ?, ?, ?, ?, ? WHERE ${guard.sql}`).bind(publicationId, entry.id, JSON.stringify(data), actor.userId, now, ...guard.binds),
    db.prepare(`INSERT INTO path_holds (path, holder_kind, holder_id) SELECT ?, 'publication', ? WHERE ${guard.sql} ON CONFLICT DO NOTHING`).bind(data.path, publicationId, ...guard.binds),
    db.prepare(`INSERT INTO media_refs (media_id, ref_kind, ref_id) SELECT media_id, 'publication', ? FROM media_refs WHERE ref_kind = 'working' AND ref_id = ? AND ${guard.sql} ON CONFLICT DO NOTHING`).bind(publicationId, entry.id, ...guard.binds),
  ];
}

export const auditStatement = (db: D1Database, action: string, entryId: string, actor: Actor, guard: Guard, now: string) =>
  db.prepare(`INSERT INTO audit_log (id, user_id, action, target, outcome, ip_prefix, user_agent, at) SELECT ?, ?, ?, ?, 'done', ?, ?, ? WHERE ${guard.sql}`).bind(randomId(), actor.userId, action, entryId, actor.ipPrefix, actor.userAgent, now, ...guard.binds);

async function runGuarded(db: D1Database, entryId: string, saveId: string, statements: D1PreparedStatement[], jobId: string | null): Promise<PublishOutcome> {
  const results = await db.batch<EntryRow & { visible: number }>([
    ...statements,
    db.prepare("SELECT e.*, EXISTS(SELECT 1 FROM reader_head WHERE revision=?) visible FROM entries e WHERE id=? AND save_id=?").bind(jobId, entryId, saveId),
  ]);
  const saved = results.at(-1)?.results[0];
  if (!saved) return { ok: false, reason: "stale" };
  const { visible, ...entry } = saved;
  return { ok: true, ...(visible ? { immediate: true } : {}), version: entry.version, jobId, entry };
}

/**
 * Publishes the working copy now. A pending schedule is replaced by this publication. `datedAt` gives
 * the entry the date the author set, in the past, as WordPress does: a new post goes live now with
 * that date, and a published one moves to that date. Without it a published entry keeps its date.
 * `unchangedSince` is for an entry nobody has edited since a known date (an imported post going live for
 * the first time): its updated time is that date instead of now.
 */
export async function publishNow(db: D1Database, entry: EntryRow, expectedVersion: number, actor: Actor, datedAt: string | null = null, unchangedSince: string | null = null): Promise<PublishOutcome> {
  const now = nowIso();
  const saveId = randomId();
  const publicationId = randomId();
  const guard = savedGuard(entry.id, saveId);
  // A post going live for the first time with a past date has not been edited since that date, so its
  // updated time is the same date: themes show no "Updated" line, and dateModified, feeds and the sitemap
  // agree. A later edit or republish takes the real time, as WordPress does for a modified post.
  const firstDated = datedAt !== null && entry.published_at === null;
  const data = await publicationData(db, entry, actor.userName, datedAt ?? entry.published_at ?? now, firstDated ? datedAt : (unchangedSince ?? now));
  const op: SiteOp = { kind: "publish", entryId: entry.id, publicationId };
  const recorded = recordOp(db, op, `publish:${publicationId}`, actor.userId, guard, data, Object.fromEntries(await slugHolders(db, "tag", data.tags)));
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        "UPDATE entries SET status = 'published', published_publication_id = ?, published_at = COALESCE(?, published_at, ?), scheduled_publication_id = NULL, scheduled_for = NULL, schedule_revision = schedule_revision + (scheduled_publication_id IS NOT NULL), version = version + 1, save_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND published_publication_id IS ? AND deleted_at IS NULL",
      )
      // The live copy too: a due publish leaves the version alone and can give the entry another date than the one frozen above.
      .bind(publicationId, datedAt, now, saveId, now, actor.userId, entry.id, expectedVersion, entry.published_publication_id),
    ...publicationStatements(db, entry, publicationId, data, actor, guard, now),
    ...recorded.statements,
    auditStatement(db, "publish", entry.id, actor, guard, now),
  ], recorded.jobId);
}

/**
 * Freezes the working copy now and holds it until `dueAt`; later edits change only the working copy.
 * The schedule revision rises, so an older due-publish can never fire. A live entry keeps its date; one that is off
 * the site takes the date it is scheduled for, as in WordPress.
 */
export async function schedule(db: D1Database, entry: EntryRow, expectedVersion: number, dueAt: string, actor: Actor): Promise<PublishOutcome> {
  const now = nowIso();
  const saveId = randomId();
  const publicationId = randomId();
  const revision = entry.schedule_revision + 1;
  const guard = savedGuard(entry.id, saveId);
  const data = await publicationData(db, entry, actor.userName, (entry.published_publication_id ? entry.published_at : null) ?? dueAt, now);
  const recorded = recordOp(db, { kind: "schedule", entryId: entry.id, publicationId, revision, dueAt }, `schedule:${entry.id}:${revision}`, actor.userId, guard);
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        "UPDATE entries SET status = CASE WHEN published_publication_id IS NULL THEN 'scheduled' ELSE status END, scheduled_publication_id = ?, scheduled_for = ?, schedule_revision = ?, version = version + 1, save_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND schedule_revision = ? AND published_publication_id IS ? AND deleted_at IS NULL",
      )
      // The live copy too: a due publish leaves the version alone, and the date frozen above depends on it.
      .bind(publicationId, dueAt, revision, saveId, now, actor.userId, entry.id, expectedVersion, entry.schedule_revision, entry.published_publication_id),
    ...publicationStatements(db, entry, publicationId, data, actor, guard, now),
    ...recorded.statements,
    auditStatement(db, "schedule", entry.id, actor, guard, now),
  ], recorded.jobId);
}

/**
 * Cancels a schedule. If the due-publish already ran, the answer says so and offers Unpublish. That one leaves the
 * version alone, so with another version the schedule went in some other way: someone else cancelled it, for one.
 */
export async function cancelSchedule(db: D1Database, entry: EntryRow, expectedVersion: number, actor: Actor): Promise<PublishOutcome> {
  if (!entry.scheduled_publication_id && entry.version !== expectedVersion) return { ok: false, reason: "stale" };
  if (!entry.scheduled_publication_id) return entry.published_publication_id ? { ok: false, reason: "already_published", entry } : { ok: false, reason: "not_scheduled" };
  const now = nowIso();
  const saveId = randomId();
  const revision = entry.schedule_revision + 1;
  const guard = savedGuard(entry.id, saveId);
  const recorded = recordOp(db, { kind: "cancel_schedule", entryId: entry.id, revision }, `cancel_schedule:${entry.id}:${revision}`, actor.userId, guard);
  const outcome = await runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        "UPDATE entries SET status = CASE WHEN published_publication_id IS NULL THEN 'draft' ELSE 'published' END, scheduled_publication_id = NULL, scheduled_for = NULL, schedule_revision = ?, version = version + 1, save_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND scheduled_publication_id IS NOT NULL AND published_publication_id IS ?",
      )
      // The live copy too: Unpublish cancels the schedule of an entry that is off the site, which Make live can put back meanwhile.
      .bind(revision, saveId, now, actor.userId, entry.id, expectedVersion, entry.published_publication_id),
    ...recorded.statements,
    auditStatement(db, "cancel_schedule", entry.id, actor, guard, now),
  ], recorded.jobId);
  if (outcome.ok) return outcome;
  // The due publish can run between the caller's read and the update above: then this cancel came too late as well.
  const found = await db.prepare("SELECT * FROM entries WHERE id = ? AND deleted_at IS NULL").bind(entry.id).first<EntryRow>();
  return found && !found.scheduled_publication_id && found.published_publication_id && found.version === expectedVersion ? { ok: false, reason: "already_published", entry: found } : outcome;
}

/**
 * Takes the entry off the site and back to Drafts. Its working copy stays. A pending schedule ends with it, or
 * the page would come back on its own (PostUnpublish mockup: "until you publish it again").
 */
export async function unpublish(db: D1Database, entry: EntryRow, expectedVersion: number, actor: Actor): Promise<PublishOutcome> {
  // Waiting for its first time: the way back to Drafts is to cancel the schedule.
  if (!entry.published_publication_id) return entry.scheduled_publication_id ? cancelSchedule(db, entry, expectedVersion, actor) : { ok: false, reason: "not_published" };
  const now = nowIso();
  const saveId = randomId();
  const guard = savedGuard(entry.id, saveId);
  // Make live can bring the same publication back more than once, so it is no key. The version makes each
  // successful request's key unique and a repeat stale.
  const recorded = recordOp(db, { kind: "unpublish", entryId: entry.id }, `unpublish:${entry.id}:v${expectedVersion}`, actor.userId, guard);
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        `UPDATE entries SET status = 'draft', published_publication_id = NULL, scheduled_publication_id = NULL, scheduled_for = NULL, schedule_revision = schedule_revision + (scheduled_publication_id IS NOT NULL), version = version + 1, save_id = ?, updated_at = ?, updated_by = ?
         WHERE id = ? AND version = ? AND published_publication_id IS NOT NULL`,
      )
      .bind(saveId, now, actor.userId, entry.id, expectedVersion),
    ...recorded.statements,
    auditStatement(db, "unpublish", entry.id, actor, guard, now),
  ], recorded.jobId);
}

/**
 * Gives every entry the status it has on the site version that Make live goes back to: published with the copy
 * and date shown there, or back in Drafts (or waiting for its time) when it was not on it. They run in the batch that
 * records the operation, so a change numbered after it finds them done. The version is left alone, as with a due
 * publish: the working copy an editor may have open does not change. An entry in the trash stays there. `guard` holds
 * while the operation is recorded.
 */
export function followMakeLiveStatements(db: D1Database, shown: readonly { entryId: string; publicationId: string }[], guard: Guard): D1PreparedStatement[] {
  const pairs = JSON.stringify(shown.map(({ entryId, publicationId }) => [entryId, publicationId]));
  return [
    db
      .prepare(
        `UPDATE entries SET status = 'published', published_publication_id = back.id, published_at = COALESCE(back.published_at, entries.published_at)
         FROM (SELECT p.id, p.entry_id, json_extract(p.data_json, '$.published_at') AS published_at FROM json_each(?) pair JOIN entry_publications p ON p.id = json_extract(pair.value, '$[1]')) back
         WHERE entries.id = back.entry_id AND entries.deleted_at IS NULL AND ${guard.sql}`,
      )
      .bind(pairs, ...guard.binds),
    db
      .prepare(
        `UPDATE entries SET status = CASE WHEN scheduled_publication_id IS NULL THEN 'draft' ELSE 'scheduled' END, published_publication_id = NULL
         WHERE published_publication_id IS NOT NULL AND id NOT IN (SELECT json_extract(value, '$[0]') FROM json_each(?)) AND ${guard.sql}`,
      )
      .bind(pairs, ...guard.binds),
  ];
}

interface DueRow {
  id: string;
  scheduled_publication_id: string;
  schedule_revision: number;
  scheduled_for: string;
}

/**
 * Turns due schedules into due-publish operations. Each is created in one transaction only if the
 * scheduled publication, revision and due time still match, and its idempotency key is the entry,
 * publication and revision, so a repeated cron run does nothing twice. The version is left alone:
 * publishing does not change the working copy an editor may have open. The entry takes the date its frozen copy shows.
 */
export async function dispatchDueSchedules(db: D1Database, now: string, limit: number): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT id, scheduled_publication_id, schedule_revision, scheduled_for FROM entries WHERE scheduled_for IS NOT NULL AND scheduled_for <= ? AND scheduled_publication_id IS NOT NULL AND deleted_at IS NULL ORDER BY scheduled_for LIMIT ?")
    .bind(now, limit)
    .all<DueRow>();
  const jobs: string[] = [];
  for (const row of results) {
    const saveId = randomId();
    const guard = savedGuard(row.id, saveId);
    const op: SiteOp = { kind: "due_publish", entryId: row.id, publicationId: row.scheduled_publication_id, revision: row.schedule_revision };
    const stored = await db
      .prepare("SELECT data_json FROM entry_publications WHERE id=? AND entry_id=?")
      .bind(row.scheduled_publication_id, row.id)
      .first<string>("data_json");
    if (!stored) continue;
    const copy = JSON.parse(stored) as PublicationData;
    const recorded = recordOp(
      db,
      op,
      `due:${row.id}:${row.scheduled_publication_id}:${row.schedule_revision}`,
      null,
      guard,
      copy,
      Object.fromEntries(await slugHolders(db, "tag", copy.tags)),
    );
    await db.batch([
      db
        .prepare(
          "UPDATE entries SET status = 'published', published_publication_id = scheduled_publication_id, published_at = COALESCE((SELECT json_extract(p.data_json, '$.published_at') FROM entry_publications p WHERE p.id = entries.scheduled_publication_id), scheduled_for), scheduled_publication_id = NULL, scheduled_for = NULL, save_id = ? WHERE id = ? AND scheduled_publication_id = ? AND schedule_revision = ? AND scheduled_for = ?",
        )
        .bind(saveId, row.id, row.scheduled_publication_id, row.schedule_revision, row.scheduled_for),
      ...recorded.statements,
    ]);
    if (recorded.jobId && (await db.prepare("SELECT 1 FROM publish_jobs WHERE id = ?").bind(recorded.jobId).first())) jobs.push(recorded.jobId);
  }
  return jobs;
}
