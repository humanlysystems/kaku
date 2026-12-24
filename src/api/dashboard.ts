// The dashboard: counts, recent posts, new messages, site health, an update that failed with its
// Retry, and the quick draft.

import { can } from "../auth/permissions";
import { bodyFromText, readBody, storedBody } from "../content/body";
import { noteLabel } from "../content/note";
import { createDraft, type EntryRow, getEntry, saveWorkingCopy } from "../content/entries";
import { readSettings } from "../db/settings";
import { conflict, json, notFound, readJson, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, text } from "../http/validate";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { sendJob } from "../publisher/ops";
import { assertMayEdit } from "./entries";
import { type ApiContext, auditFor, requestMeta, requireCapability } from "./context";

const RECENT_POSTS = 5;
const NEW_MESSAGES = 3;
/** Enough of a message for its subject line and the start of its text. */
const MESSAGE_START = 400;
const PROJECT_GROUPS = 6;

/**
 * Jobs that gave up and whose change is still not on the site. Every build applies all changes before
 * it, so a job an already live version covers is history, not a problem to show.
 */
const STILL_FAILED = "status = 'failed' AND op_seq > COALESCE((SELECT MAX(applied_seq) FROM site_versions WHERE status = 'live'), 0)";

interface FailedJob {
  id: string;
  kind: string;
  error: string | null;
  updated_at: string;
  entry_id: string | null;
}

/** What the dashboard says about an update that did not reach the site. */
interface UpdateFailure {
  error: string | null;
  failedAt: string;
  kind: string;
  /** The post, page or project the update was for; null for a settings or menu change, or someone else's entry. */
  entry: { id: string; type: string; title: string } | null;
  /** The copy visitors still see: when it was published and the first site version that had it. */
  visitorsSee: { publishedAt: string; firstVersion: number | null } | null;
}

/** A note has no title, so it is named by its text, as the Notes list names it. */
const entryTitle = (row: EntryRow): string => (row.type === "note" ? (row.body_json.trim() ? noteLabel(readBody(row.body_json)) : "") : row.title);

async function describeFailure(context: ApiContext, job: FailedJob): Promise<UpdateFailure> {
  const db = context.env.DB;
  const session = requireCapability(context, "write_own");
  const row = job.entry_id ? await getEntry(db, job.entry_id) : null;
  const entry = row && (can(session.user.role, "edit_others") || row.created_by === session.user.id) ? { id: row.id, type: row.type, title: entryTitle(row) } : null;
  const visible = entry
    ? await db
        .prepare(
          `SELECT p.published_at AS publishedAt,
                  (SELECT MIN(first.generation) FROM site_version_publications seen JOIN site_versions first ON first.id = seen.version_id WHERE seen.publication_id = p.id AND first.status IN ('live', 'replaced')) AS firstVersion
           FROM site_version_publications shown
           JOIN site_versions live ON live.id = shown.version_id AND live.status = 'live'
           JOIN entry_publications p ON p.id = shown.publication_id
           WHERE p.entry_id = ? LIMIT 1`,
        )
        .bind(entry.id)
        .first<{ publishedAt: string; firstVersion: number | null }>()
    : null;
  return { error: job.error, failedAt: job.updated_at, kind: job.kind, entry, visitorsSee: visible };
}

async function dashboard(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const seesAll = can(session.user.role, "edit_others");
  const seesMessages = can(session.user.role, "messages");
  const mine = seesAll ? "" : " AND created_by = ?";
  const mineBinding = seesAll ? [] : [session.user.id];
  const db = context.env.DB;
  const number = async (sql: string): Promise<number> => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
  const [counts, recent, messages, failed, live, groups] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT type, status, COUNT(*) AS n FROM entries WHERE deleted_at IS NULL${mine} GROUP BY type, status`).bind(...mineBinding),
    db
      .prepare(
        `SELECT id, title, status, updated_at, published_at, scheduled_for, EXISTS (SELECT 1 FROM publish_jobs WHERE entry_id = entries.id AND ${STILL_FAILED}) AS update_failed
         FROM entries WHERE type = 'post' AND deleted_at IS NULL${mine} ORDER BY updated_at DESC LIMIT ?`,
      )
      .bind(...mineBinding, RECENT_POSTS),
    seesMessages
      ? db.prepare("SELECT id, name, substr(COALESCE(body_translated, body), 1, ?) AS text, CASE WHEN body_translated IS NULL THEN NULL ELSE language END AS translated_from, created_at FROM messages WHERE status = 'new' ORDER BY created_at DESC LIMIT ?").bind(MESSAGE_START, NEW_MESSAGES)
      : db.prepare("SELECT NULL AS id WHERE 0"),
    db.prepare(`SELECT id, kind, error, updated_at, entry_id FROM publish_jobs WHERE ${STILL_FAILED} ORDER BY updated_at DESC`),
    db.prepare("SELECT id, generation, live_at FROM site_versions WHERE status = 'live' ORDER BY generation DESC LIMIT 1"),
    db
      .prepare("SELECT json_extract(fields_json, '$.group') AS name FROM entries WHERE type = 'project' AND deleted_at IS NULL AND COALESCE(json_extract(fields_json, '$.group'), '') != '' GROUP BY name ORDER BY MIN(menu_order), name LIMIT ?")
      .bind(PROJECT_GROUPS),
  ]);
  const media = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes, SUM(CASE WHEN TRIM(alt) = '' AND mime LIKE 'image/%' THEN 1 ELSE 0 END) AS missing_alt FROM media WHERE trashed_at IS NULL").first<{ n: number; bytes: number; missing_alt: number }>();
  const [spamMessages, newMessages, waitingComments] = seesMessages
    ? await Promise.all([number("SELECT COUNT(*) AS n FROM messages WHERE status = 'spam'"), number("SELECT COUNT(*) AS n FROM messages WHERE status = 'new'"), number("SELECT COUNT(*) AS n FROM comments WHERE status = 'waiting'")])
    : [0, 0, 0];
  const failures = (failed?.results ?? []) as unknown as FailedJob[];
  const [general, seo] = await Promise.all([readSettings(db, "general"), readSettings(db, "seo")]);
  return json({
    counts: counts?.results ?? [],
    media: media?.n ?? 0,
    mediaBytes: media?.bytes ?? 0,
    missingAlt: media?.missing_alt ?? 0,
    spamMessages,
    projectGroups: (groups?.results ?? []).map((row) => row.name),
    newMessages,
    waitingComments,
    recent: (recent?.results ?? []).map(({ update_failed, ...post }) => ({ ...post, updateFailed: Boolean(update_failed) })),
    messages: messages?.results ?? [],
    failedUpdates: failures.length,
    waitingUpdates: failures.length ? await number("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')") : 0,
    lastFailure: failures[0] ? await describeFailure(context, failures[0]) : null,
    liveVersion: live?.results[0] ?? null,
    llmsTxt: seo.llmsTxt,
    site: { title: general.title, origin: context.env.SITE_ORIGIN },
  });
}

/**
 * Retry now: puts the updates that gave up back in line and wakes the Publisher. One build covers them
 * all, so an author who may edit only their own post still retries the lot, which changes nothing
 * another person had not already published.
 */
async function retryUpdates(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  if (!(await rateLimit(context.env, "publish", [{ ip: context.ip }, { email: session.user.email }]))) throw tooMany();
  const db = context.env.DB;
  const job = await db.prepare(`SELECT id, entry_id FROM publish_jobs WHERE ${STILL_FAILED} ORDER BY op_seq DESC LIMIT 1`).first<{ id: string; entry_id: string | null }>();
  if (!job) throw conflict("Nothing is waiting to be retried. Reload to see where things stand.");
  await db.batch([
    db.prepare(`UPDATE publish_jobs SET status = 'waiting', attempts = 0, lease_until = NULL, updated_at = ? WHERE ${STILL_FAILED}`).bind(nowIso()),
    auditFor(context, { action: "publish_retried", target: job.entry_id ?? job.id, outcome: "done" }),
  ]);
  await sendJob(context.env, job.id);
  return json({ ok: true }, 202);
}

/** Quick draft on the dashboard: a new post with a title and plain text, saved in one step. */
async function quickDraft(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const body = asBody(await readJson(context.request, 40_000));
  const title = text(body, "title", { max: 300, optional: true });
  const bodyText = text(body, "body", { max: 20_000, optional: true });
  const section = (await readSettings(context.env.DB, "reading")).sections.find((item) => item.type === "post")?.path ?? null;
  const id = await createDraft(context.env.DB, "post", session.user.id, section);
  const entry = await getEntry(context.env.DB, id);
  if (!entry) throw notFound();
  await saveWorkingCopy(context.env.DB, entry, { ...entry, title, body_json: bodyText ? storedBody(bodyFromText(bodyText)) : "" }, { tags: [], category: null }, entry.version, { userId: session.user.id, ...requestMeta(context), action: "entry_saved" });
  return json({ id }, 201);
}

export function dashboardRoutes(router: Router<ApiContext>): void {
  router.get("/dashboard", dashboard);
  router.post("/dashboard/quick-draft", quickDraft);
  router.post("/dashboard/retry", retryUpdates);
}
