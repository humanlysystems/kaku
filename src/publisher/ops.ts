// Numbered site operations. Every change to what visitors see is one site_ops row, written in the same
// D1 batch as the change itself, plus a publish_jobs row when it needs a build. Rows never change once
// written; the Publisher applies them strictly in number order. See docs/design.md, "Building a site
// version" and "Scheduling and undo".

import { readerWrite } from "./reader-index";
import { PUBLISH } from "../config";
import { randomId } from "../lib/crypto";
import { isoBefore, nowIso } from "../lib/time";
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
  // A save of the whole Appearance screen carries the menus it changed too, so no build shows a part of it.
  | { kind: "settings"; designOnly?: boolean; titleOnly?: boolean; settings: PublicSettings; adminPath: string; groups?: SettingsGroup[]; menus?: Partial<Record<"header" | "footer", MenuLink[]>> }
  | { kind: "menus"; menus: { header: MenuLink[]; footer: MenuLink[] }; locations?: ("header" | "footer")[] }
  | { kind: "make_live"; siteVersionId: string }
  // A comment on this post was approved, replied to, deleted or erased. Comments are read fresh at
  // build time, so the operation only asks for a build and changes no published state.
  | { kind: "comments"; entryId: string }
  // A person's public profile changed. Profiles are read fresh at build time, like comments, so the
  // operation only asks for a build that redraws their posts, their author page and the feeds.
  | { kind: "profile"; userId: string }
  // A file's alt text changed. The build reads every file's text fresh, like comments, so the operation only asks for one.
  | { kind: "media"; mediaId: string; /** The picture's size was put right, rather than its alt text changed. */ isSize?: true }
  // A redirect added by hand or by an import (`to` set), or removed (`to` null).
  | { kind: "redirect"; from: string; to: string | null }
  // An entry's address-change redirect removed in Settings › Reading; the old address then answers 404.
  | { kind: "drop_redirect"; from: string }
  // The order of all the projects, by entry id: it is no part of a project's copy, so it publishes none.
  | { kind: "order"; positions: Record<string, number> }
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
  media: "rebuild",
  redirect: "rebuild",
  drop_redirect: "rebuild",
  order: "rebuild",
  rebuild: "rebuild",
};

/** The kinds whose changes share one waiting build. */
const SHARED_JOB_KINDS: ReadonlySet<SiteOp["kind"]> = new Set(["comments", "media"]);

/**
 * Comment changes share one waiting build, and so do changes to alt text, which are saved while someone types. Approving, deleting or auto-approving a comment records
 * its operation every time, but adds a job only when no comments job is still waiting: builds read
 * comments fresh (src/publisher/build.ts), and a waiting job is marked building before its build
 * reads anything, so the waiting one picks up this change too. A busy post's comments then cost one
 * build, not one each. Once that job is building, the next comment change gets a job of its own.
 */
const NO_WAITING_JOB_OF_KIND = "NOT EXISTS (SELECT 1 FROM publish_jobs waiting JOIN site_ops waiting_op ON waiting_op.seq = waiting.op_seq WHERE waiting.status = 'waiting' AND waiting_op.kind = ?)";

/** The jobs that draw the site again after an update of Kaku (src/publisher/serve.ts, requestRedraw). */
export const IS_REDRAW_SQL = "idempotency_key LIKE 'redraw:%'";

/** The pause before a job with this many failed attempts is tried again. */
export const retryAfterMs = (attempts: number): number => PUBLISH.retryAfterMs[Math.min(Math.max(attempts, 1), PUBLISH.retryAfterMs.length) - 1]!;

export interface Guard {
  /** A condition the batch's earlier statement made true, such as the entry carrying a new save id. */
  sql: string;
  binds: readonly unknown[];
}

export interface RecordedOp {
  statements: D1PreparedStatement[];
  /**
   * Set when the operation needs a build; send it to the publish queue after the batch commits. For
   * an operation merged into a waiting job no row has this id, and the send is only a nudge.
   */
  jobId: string | null;
}

/**
 * Statements that record an operation and its job. With a guard, both rows are written only when the
 * guard holds, so a refused change records nothing. The idempotency key makes a repeated request a no-op.
 */
export function recordOp(
  db: D1Database,
  op: SiteOp,
  idempotencyKey: string,
  userId: string | null,
  guard?: Guard,
  copy?: import("../render/input").PublicationData,
  heldTagSlugs?: Record<string, string>,
): RecordedOp {
  const now = nowIso();
  const where = guard ? `WHERE ${guard.sql}` : "WHERE 1";
  const statements = [
    db
      .prepare(
        `INSERT INTO site_ops (kind, idempotency_key, payload_json, created_by, created_at) SELECT ?, ?, ?, ?, ? ${where} ON CONFLICT (idempotency_key) DO NOTHING`,
      )
      .bind(op.kind, idempotencyKey, JSON.stringify(op), userId, now, ...(guard?.binds ?? [])),
  ];
  const jobKind = JOB_KIND[op.kind];
  if (!jobKind) return { statements, jobId: null };
  const jobId = randomId();
  const isShared = SHARED_JOB_KINDS.has(op.kind);
  const entryId = "entryId" in op ? op.entryId : null;
  const publicationId = "publicationId" in op ? op.publicationId : null;
  const siteVersionId = op.kind === "make_live" ? op.siteVersionId : null;
  statements.push(
    db
      .prepare(
        `INSERT INTO publish_jobs (id, op_seq, idempotency_key, kind, entry_id, publication_id, site_version_id, status, created_at, updated_at) SELECT ?, seq, idempotency_key, ?, ?, ?, ?, 'waiting', ?, ? FROM site_ops WHERE idempotency_key = ?${isShared ? ` AND ${NO_WAITING_JOB_OF_KIND}` : ""} ON CONFLICT (idempotency_key) DO NOTHING`,
      )
      .bind(jobId, jobKind, entryId, publicationId, siteVersionId, now, now, idempotencyKey, ...(isShared ? [op.kind] : [])),
  );
  statements.push(...readerWrite(db, op, jobId, now, copy, heldTagSlugs, isShared ? idempotencyKey : undefined));
  if (op.kind === "make_live") {
    // Make live is a barrier: builds asked for before it are covered by it, not run on their own.
    statements.push(
      db
        .prepare(
          "UPDATE publish_jobs SET status = 'superseded', updated_at = ? WHERE status = 'waiting' AND op_seq < (SELECT seq FROM site_ops WHERE idempotency_key = ?)",
        )
        .bind(now, idempotencyKey),
    );
  }
  return { statements, jobId };
}

/**
 * Two versions of Kaku answer side by side during a gradual deployment, and each finds the other's pages.
 * A few redraws are enough for a deploy that reaches everywhere at its own pace; more would never end.
 */
const REDRAWS_ALLOWED_SQL = "(SELECT COUNT(*) FROM publish_jobs WHERE idempotency_key LIKE 'redraw:%' AND created_at > ?) < ?";

/** Asks for the site to be built again as it is published, once for each `reason`. Answers the job, or null when it was asked for before or too often. */
export async function recordRedraw(db: D1Database, reason: string): Promise<string | null> {
  const { statements, jobId } = recordOp(db, { kind: "rebuild" }, `redraw:${reason}`, null, { sql: REDRAWS_ALLOWED_SQL, binds: [isoBefore(PUBLISH.redrawWindowMs), PUBLISH.redrawsPerWindow] });
  const results = await db.batch(statements);
  return results.at(-1)?.meta.changes ? jobId : null;
}

export interface PublishMessage {
  jobId: string;
  secondary?: boolean;
}

/** The one Publisher of this site. */
export const publisherStub = (env: Env) => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));

/**
 * Wakes the Publisher. The queue takes over when the call fails, because it retries: used for every job, it
 * would hold each one until its batch is full or its wait is over. A lost nudge loses nothing: the job row is
 * the record, and the Cron Trigger re-sends jobs still waiting after two minutes.
 */
export async function sendJob(env: Env, jobId: string | null): Promise<void> {
  if (!jobId) return;
  try {
    await publisherStub(env).wake();
  } catch (wakeError) {
    console.error(JSON.stringify({ message: "publisher wake failed; the queue retries it", jobId, error: String(wakeError) }));
    try {
      await env.PUBLISH_QUEUE.send({ jobId } satisfies PublishMessage);
    } catch (error) {
      console.error(JSON.stringify({ message: "publish queue send failed; the cron re-sends it", jobId, error: String(error) }));
    }
  }
}

/**
 * Wakes the Publisher and waits up to PUBLISH.liveWaitMs for the job. Returns true once visitors get the change, so
 * the admin says so only then. A larger site, or a build that failed and is tried again, answers false.
 */
export async function sendJobAndWait(env: Env, jobId: string | null): Promise<boolean> {
  if (!jobId) return false;
  try {
    return await publisherStub(env).whenLive(jobId, PUBLISH.liveWaitMs);
  } catch (error) {
    console.error(JSON.stringify({ message: "waiting for the publisher failed", jobId, error: String(error) }));
    await sendJob(env, jobId);
    return false;
  }
}
