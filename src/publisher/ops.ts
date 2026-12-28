// Numbered site operations. Every change to what visitors see is one site_ops row, written in the same
// D1 batch as the change itself, plus a publish_jobs row when it needs a build. Rows never change once
// written; the Publisher applies them strictly in number order. See docs/design.md, "Building a site
// version" and "Scheduling and undo".

import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import type { MenuLink } from "../render/types";
import type { PublicSettings } from "../render/input";
import type { SettingsGroup } from "../db/settings";

export type SiteOp =
  // `keepsSchedule`: the live copy changed by itself (an import's Try again), and changes that wait for their time still do.
  | { kind: "publish"; entryId: string; publicationId: string; keepsSchedule?: boolean }
  | { kind: "unpublish"; entryId: string }
  | { kind: "schedule"; entryId: string; publicationId: string; revision: number; dueAt: string }
  | { kind: "cancel_schedule"; entryId: string; revision: number }
  | { kind: "due_publish"; entryId: string; publicationId: string; revision: number }
  // `groups` and `locations` name what the save changed; operations recorded without them replace everything.
  | { kind: "settings"; settings: PublicSettings; adminPath: string; groups?: SettingsGroup[] }
  | { kind: "menus"; menus: { header: MenuLink[]; footer: MenuLink[] }; locations?: ("header" | "footer")[] }
  | { kind: "make_live"; siteVersionId: string }
  // A comment on this post was approved, replied to, deleted or erased. Comments are read fresh at
  // build time, so the operation only asks for a build and changes no published state.
  | { kind: "comments"; entryId: string }
  // A person's public profile changed. Profiles are read fresh at build time, like comments, so the
  // operation only asks for a build that redraws their posts, their author page and the feeds.
  | { kind: "profile"; userId: string }
  // A redirect added by hand or by an import (`to` set), or removed (`to` null).
  | { kind: "redirect"; from: string; to: string | null }
  // An entry's address-change redirect removed in Settings › Reading; the old address then answers 404.
  | { kind: "drop_redirect"; from: string }
  | { kind: "rebuild" };

/** The publish_jobs kind for an operation that needs a build; null for one that only changes order. */
const JOB_KIND: Record<SiteOp["kind"], "publish" | "unpublish" | "rebuild" | "make_live" | null> = {
  publish: "publish",
  due_publish: "publish",
  unpublish: "unpublish",
  schedule: null,
  cancel_schedule: null,
  settings: "rebuild",
  menus: "rebuild",
  make_live: "make_live",
  comments: "rebuild",
  profile: "rebuild",
  redirect: "rebuild",
  drop_redirect: "rebuild",
  rebuild: "rebuild",
};

/**
 * Comment changes share one waiting build. Approving, deleting or auto-approving a comment records
 * its operation every time, but adds a job only when no comments job is still waiting: builds read
 * comments fresh (src/publisher/build.ts), and a waiting job is marked building before its build
 * reads anything, so the waiting one picks up this change too. A busy post's comments then cost one
 * build, not one each. Once that job is building, the next comment change gets a job of its own.
 */
const NO_WAITING_COMMENTS_JOB = "NOT EXISTS (SELECT 1 FROM publish_jobs waiting JOIN site_ops waiting_op ON waiting_op.seq = waiting.op_seq WHERE waiting.status = 'waiting' AND waiting_op.kind = 'comments')";

export interface Guard {
  /** A condition the batch's earlier statement made true, such as the entry carrying a new save id. */
  sql: string;
  binds: unknown[];
}

export interface RecordedOp {
  statements: D1PreparedStatement[];
  /**
   * Set when the operation needs a build; send it to the publish queue after the batch commits. For
   * a comments operation merged into a waiting job no row has this id, and the send is only a nudge.
   */
  jobId: string | null;
}

/**
 * Statements that record an operation and its job. With a guard, both rows are written only when the
 * guard holds, so a refused change records nothing. The idempotency key makes a repeated request a no-op.
 */
export function recordOp(db: D1Database, op: SiteOp, idempotencyKey: string, userId: string | null, guard?: Guard): RecordedOp {
  const now = nowIso();
  const where = guard ? `WHERE ${guard.sql}` : "WHERE 1";
  const statements = [
    db.prepare(`INSERT INTO site_ops (kind, idempotency_key, payload_json, created_by, created_at) SELECT ?, ?, ?, ?, ? ${where} ON CONFLICT (idempotency_key) DO NOTHING`).bind(op.kind, idempotencyKey, JSON.stringify(op), userId, now, ...(guard?.binds ?? [])),
  ];
  const jobKind = JOB_KIND[op.kind];
  if (!jobKind) return { statements, jobId: null };
  const jobId = randomId();
  const entryId = "entryId" in op ? op.entryId : null;
  const publicationId = "publicationId" in op ? op.publicationId : null;
  const siteVersionId = op.kind === "make_live" ? op.siteVersionId : null;
  statements.push(
    db
      .prepare(`INSERT INTO publish_jobs (id, op_seq, idempotency_key, kind, entry_id, publication_id, site_version_id, status, created_at, updated_at) SELECT ?, seq, idempotency_key, ?, ?, ?, ?, 'waiting', ?, ? FROM site_ops WHERE idempotency_key = ?${op.kind === "comments" ? ` AND ${NO_WAITING_COMMENTS_JOB}` : ""} ON CONFLICT (idempotency_key) DO NOTHING`)
      .bind(jobId, jobKind, entryId, publicationId, siteVersionId, now, now, idempotencyKey),
  );
  if (op.kind === "make_live") {
    // Make live is a barrier: builds asked for before it are covered by it, not run on their own.
    statements.push(db.prepare("UPDATE publish_jobs SET status = 'superseded', updated_at = ? WHERE status = 'waiting' AND op_seq < (SELECT seq FROM site_ops WHERE idempotency_key = ?)").bind(now, idempotencyKey));
  }
  return { statements, jobId };
}

export interface PublishMessage {
  jobId: string;
}

/**
 * Nudges the Publisher through the queue. A lost send loses nothing: the job row is the record, and
 * the Cron Trigger re-sends jobs still waiting after two minutes.
 */
export async function sendJob(env: Env, jobId: string | null): Promise<void> {
  if (!jobId) return;
  try {
    await env.PUBLISH_QUEUE.send({ jobId } satisfies PublishMessage);
  } catch (error) {
    console.error(JSON.stringify({ message: "publish queue send failed; the cron re-sends it", jobId, error: String(error) }));
  }
}
