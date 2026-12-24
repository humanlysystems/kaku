// Publishing an entry: its working copy is frozen into a new entry_publications row, and the entry's
// pointers move, in the same D1 batch as the numbered site operation. The first statement updates the
// entry only if its version still matches and stamps a new save id; every later statement runs only
// where the entry carries that save id, so a stale request changes nothing.

import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import type { PublicationData } from "../render/input";
import { recordOp, type Guard, type SiteOp } from "../publisher/ops";
import { entryLabels, type EntryRow } from "./entries";

export type PublishOutcome = { ok: true; version: number; jobId: string | null } | { ok: false; reason: "stale" | "not_published" | "not_scheduled" | "already_published" };

interface Actor {
  userId: string;
  userName: string;
  ipPrefix: string;
  userAgent: string;
}

const savedGuard = (entryId: string, saveId: string): Guard => ({ sql: "EXISTS (SELECT 1 FROM entries WHERE id = ? AND save_id = ?)", binds: [entryId, saveId] });

/** The frozen copy of a working copy, as a publication stores it and the draft preview draws it. */
export async function publicationData(db: D1Database, entry: EntryRow, author: string, publishedAt: string, now: string): Promise<PublicationData> {
  const labels = await entryLabels(db, entry.id);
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

const auditStatement = (db: D1Database, action: string, entryId: string, actor: Actor, guard: Guard, now: string) =>
  db.prepare(`INSERT INTO audit_log (id, user_id, action, target, outcome, ip_prefix, user_agent, at) SELECT ?, ?, ?, ?, 'done', ?, ?, ? WHERE ${guard.sql}`).bind(randomId(), actor.userId, action, entryId, actor.ipPrefix, actor.userAgent, now, ...guard.binds);

async function runGuarded(db: D1Database, entryId: string, saveId: string, statements: D1PreparedStatement[], jobId: string | null): Promise<PublishOutcome> {
  await db.batch(statements);
  const saved = await db.prepare("SELECT version FROM entries WHERE id = ? AND save_id = ?").bind(entryId, saveId).first<{ version: number }>();
  return saved ? { ok: true, version: saved.version, jobId } : { ok: false, reason: "stale" };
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
  const recorded = recordOp(db, op, `publish:${publicationId}`, actor.userId, guard);
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        "UPDATE entries SET status = 'published', published_publication_id = ?, published_at = COALESCE(?, published_at, ?), scheduled_publication_id = NULL, scheduled_for = NULL, schedule_revision = schedule_revision + (scheduled_publication_id IS NOT NULL), version = version + 1, save_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND deleted_at IS NULL",
      )
      .bind(publicationId, datedAt, now, saveId, now, actor.userId, entry.id, expectedVersion),
    ...publicationStatements(db, entry, publicationId, data, actor, guard, now),
    ...recorded.statements,
    auditStatement(db, "publish", entry.id, actor, guard, now),
  ], recorded.jobId);
}

/**
 * Freezes the working copy now and holds it until `dueAt`; later edits change only the working copy.
 * The schedule revision rises, so an older due-publish can never fire.
 */
export async function schedule(db: D1Database, entry: EntryRow, expectedVersion: number, dueAt: string, actor: Actor): Promise<PublishOutcome> {
  const now = nowIso();
  const saveId = randomId();
  const publicationId = randomId();
  const revision = entry.schedule_revision + 1;
  const guard = savedGuard(entry.id, saveId);
  const data = await publicationData(db, entry, actor.userName, entry.published_at ?? dueAt, now);
  const recorded = recordOp(db, { kind: "schedule", entryId: entry.id, publicationId, revision, dueAt }, `schedule:${entry.id}:${revision}`, actor.userId, guard);
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        "UPDATE entries SET status = CASE WHEN published_publication_id IS NULL THEN 'scheduled' ELSE status END, scheduled_publication_id = ?, scheduled_for = ?, schedule_revision = ?, version = version + 1, save_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND schedule_revision = ? AND deleted_at IS NULL",
      )
      .bind(publicationId, dueAt, revision, saveId, now, actor.userId, entry.id, expectedVersion, entry.schedule_revision),
    ...publicationStatements(db, entry, publicationId, data, actor, guard, now),
    ...recorded.statements,
    auditStatement(db, "schedule", entry.id, actor, guard, now),
  ], recorded.jobId);
}

/** Cancels a schedule. If the due-publish already ran, the answer says so and offers Unpublish. */
export async function cancelSchedule(db: D1Database, entry: EntryRow, expectedVersion: number, actor: Actor): Promise<PublishOutcome> {
  if (!entry.scheduled_publication_id) return { ok: false, reason: entry.published_publication_id ? "already_published" : "not_scheduled" };
  const now = nowIso();
  const saveId = randomId();
  const revision = entry.schedule_revision + 1;
  const guard = savedGuard(entry.id, saveId);
  const recorded = recordOp(db, { kind: "cancel_schedule", entryId: entry.id, revision }, `cancel_schedule:${entry.id}:${revision}`, actor.userId, guard);
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        "UPDATE entries SET status = CASE WHEN published_publication_id IS NULL THEN 'draft' ELSE 'published' END, scheduled_publication_id = NULL, scheduled_for = NULL, schedule_revision = ?, version = version + 1, save_id = ?, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND scheduled_publication_id IS NOT NULL",
      )
      .bind(revision, saveId, now, actor.userId, entry.id, expectedVersion),
    ...recorded.statements,
    auditStatement(db, "cancel_schedule", entry.id, actor, guard, now),
  ], recorded.jobId);
}

/**
 * Takes the entry off the site. Its working copy and any future schedule stay.
 *
 * Whether there is anything to take off is decided from both copies. The admin pointer
 * (published_publication_id) covers a publish still waiting for its turn. The public copy
 * (published_state's entry:<id>) covers an entry that Make live brought back: Make live restores only
 * the public copy and leaves the admin pointer empty. The check runs inside the guarded update, and
 * the operation takes its number in the same batch, so it lands after every operation already
 * recorded, including the Make live that restored the entry.
 */
export async function unpublish(db: D1Database, entry: EntryRow, expectedVersion: number, actor: Actor): Promise<PublishOutcome> {
  const publicKey = `entry:${entry.id}`;
  const onPublicSite = await db.prepare("SELECT 1 FROM published_state WHERE key = ?").bind(publicKey).first();
  if (!entry.published_publication_id && !onPublicSite) return { ok: false, reason: "not_published" };
  const now = nowIso();
  const saveId = randomId();
  const guard = savedGuard(entry.id, saveId);
  // A restored entry has no fresh publication id to key on, and the same publication can come back
  // more than once; the version makes each successful request's key unique and a repeat stale.
  const idempotencyKey = entry.published_publication_id ? `unpublish:${entry.id}:${entry.published_publication_id}` : `unpublish:${entry.id}:restored:${expectedVersion}`;
  const recorded = recordOp(db, { kind: "unpublish", entryId: entry.id }, idempotencyKey, actor.userId, guard);
  return runGuarded(db, entry.id, saveId, [
    db
      .prepare(
        `UPDATE entries SET status = CASE WHEN scheduled_publication_id IS NULL THEN 'draft' ELSE 'scheduled' END, published_publication_id = NULL, version = version + 1, save_id = ?, updated_at = ?, updated_by = ?
         WHERE id = ? AND version = ? AND (published_publication_id IS NOT NULL OR EXISTS (SELECT 1 FROM published_state WHERE key = ?))`,
      )
      .bind(saveId, now, actor.userId, entry.id, expectedVersion, publicKey),
    ...recorded.statements,
    auditStatement(db, "unpublish", entry.id, actor, guard, now),
  ], recorded.jobId);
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
 * publishing does not change the working copy an editor may have open.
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
    const recorded = recordOp(db, op, `due:${row.id}:${row.scheduled_publication_id}:${row.schedule_revision}`, null, guard);
    await db.batch([
      db
        .prepare(
          "UPDATE entries SET status = 'published', published_publication_id = scheduled_publication_id, published_at = COALESCE(published_at, scheduled_for), scheduled_publication_id = NULL, scheduled_for = NULL, save_id = ? WHERE id = ? AND scheduled_publication_id = ? AND schedule_revision = ? AND scheduled_for = ?",
        )
        .bind(saveId, row.id, row.scheduled_publication_id, row.schedule_revision, row.scheduled_for),
      ...recorded.statements,
    ]);
    if (recorded.jobId && (await db.prepare("SELECT 1 FROM publish_jobs WHERE id = ?").bind(recorded.jobId).first())) jobs.push(recorded.jobId);
  }
  return jobs;
}
