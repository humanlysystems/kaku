// The dashboard: an update that failed with its Retry, and the charts and checks of
// dashboard-insights.ts for the chosen period.

import { can } from "../auth/permissions";
import { entryTitle } from "../content/note";
import { type EntryRow, getEntry } from "../content/entries";
import { DEFAULT_SETTINGS, readSettings } from "../db/settings";
import { readSiteState, writeSiteStateStatement } from "../db/site-state";
import { conflict, json, readJson, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, oneOf } from "../http/validate";
import { readCloudflareToken } from "../lib/cloudflare-analytics";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { IS_REDRAW_SQL, sendJob } from "../publisher/ops";
import { readStoredList } from "../publisher/build";
import { changeFor } from "../publisher/catalog";
import { readContent, servedPaths } from "../publisher/serve";
import { type ApiContext, auditFor, requireCapability } from "./context";
import { DASHBOARD_PERIODS, type DashboardPeriod, dashboardInsights, recordSeoScore } from "./dashboard-insights";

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

/** The paths that a site version answers, or none without one. */
const servedBy = (env: Env, versionId: string | undefined) => (paths: readonly string[]) => (versionId ? servedPaths(env, versionId, paths) : Promise.resolve(new Set<string>()));

async function describeFailure(context: ApiContext, job: FailedJob): Promise<UpdateFailure> {
  const db = context.env.DB;
  const session = requireCapability(context, "write_own");
  const row = job.entry_id ? await getEntry(db, job.entry_id) : null;
  const entry = row && (can(session.user.role, "edit_others") || row.created_by === session.user.id) ? { id: row.id, type: row.type, title: entryTitle(row) } : null;
  const live = entry ? await db.prepare("SELECT id, content_id FROM site_versions WHERE status='live'").first<{ id: string; content_id: string | null }>() : null;
  const index = live && entry ? (await readStoredList(context.env, live.id))?.content : undefined;
  const change = index && entry ? await changeFor(entry.id, index, readContent(context.env)) : undefined;
  const visible = live && entry && change?.pack !== null
    ? await db.prepare(`SELECT p.published_at AS publishedAt,
         (SELECT MIN(first.generation) FROM site_version_publications seen JOIN site_versions first ON first.id = seen.version_id WHERE seen.publication_id = p.id AND first.status IN ('live', 'replaced')) AS firstVersion
         FROM entry_publications p WHERE p.entry_id = ? AND
          (p.id = ?2 OR (?2 IS NULL AND EXISTS (SELECT 1 FROM site_version_publications WHERE publication_id=p.id AND version_id=?3))) LIMIT 1`)
        .bind(entry.id, change?.pack?.entries[0]?.publicationId ?? null, live.content_id ?? live.id)
        .first<{ publishedAt: string; firstVersion: number | null }>()
    : null;
  return { error: job.error, failedAt: job.updated_at, kind: job.kind, entry, visitorsSee: visible };
}

/** The first-run guide of one owner (home-projects-guide mockup): "open" once they have seen it, "closed" once it is done or hidden. */
const GUIDE_STATES = ["open", "closed"] as const;
const guideKey = (userId: string): string => `setup_guide:${userId}`;
const GUIDE_BODY_BYTES = 200;

/** What the guide ticks off, or null when this owner has hidden or finished it. */
async function setupGuide(db: D1Database, userId: string, siteTitle: string): Promise<{ steps: Record<"name" | "theme" | "post" | "page", boolean>; open: boolean } | null> {
  const state = await readSiteState(db, guideKey(userId));
  if (state === "closed") return null;
  const published = (type: "post" | "page") => `EXISTS (SELECT 1 FROM entries WHERE type = '${type}' AND status = 'published' AND deleted_at IS NULL)`;
  // A theme counts as picked after any save of the theme, its style or its layouts, so keeping the first one counts too.
  const row = await db
    .prepare(`SELECT EXISTS (SELECT 1 FROM settings WHERE key = 'appearance') OR EXISTS (SELECT 1 FROM audit_log WHERE action = 'layouts_saved') AS theme, ${published("post")} AS post, ${published("page")} AS page`)
    .first<{ theme: number; post: number; page: number }>();
  return { steps: { name: siteTitle !== DEFAULT_SETTINGS.general.title, theme: Boolean(row?.theme), post: Boolean(row?.post), page: Boolean(row?.page) }, open: state === "open" };
}

async function saveGuide(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "settings");
  const state = oneOf(asBody(await readJson(context.request, GUIDE_BODY_BYTES)), "state", GUIDE_STATES);
  await writeSiteStateStatement(context.env.DB, guideKey(session.user.id), state).run();
  return json({ ok: true });
}

async function dashboard(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const seesAll = can(session.user.role, "edit_others");
  const db = context.env.DB;
  const asked = new URL(context.request.url).searchParams.get("period");
  const period: DashboardPeriod = (DASHBOARD_PERIODS as readonly string[]).includes(asked ?? "") ? (asked as DashboardPeriod) : "12m";
  const [failed, live, media, general, seo, integrations] = await Promise.all([
    db.prepare(`SELECT id, kind, error, updated_at, entry_id FROM publish_jobs WHERE ${STILL_FAILED} ORDER BY updated_at DESC`).all<FailedJob>(),
    db.prepare("SELECT id, generation, live_at FROM site_versions WHERE status = 'live' ORDER BY generation DESC LIMIT 1").first<{ id: string; generation: number; live_at: string }>(),
    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes, SUM(CASE WHEN TRIM(alt) = '' AND mime LIKE 'image/%' THEN 1 ELSE 0 END) AS missing_alt FROM media WHERE trashed_at IS NULL").first<{ n: number; bytes: number; missing_alt: number | null }>(),
    readSettings(db, "general"),
    readSettings(db, "seo"),
    readSettings(db, "integrations"),
  ]);
  const failures = failed.results;
  const viewer = { userId: session.user.id, seesAll, seesMessages: can(session.user.role, "messages"), seesActivity: can(session.user.role, "settings") };
  const [guide, insights] = await Promise.all([
    can(session.user.role, "settings") ? setupGuide(db, session.user.id, general.title) : null,
    dashboardInsights(db, viewer, { period, timeZone: general.timeZone, origin: context.env.SITE_ORIGIN, servedOf: servedBy(context.env, live?.id), noindex: seo.noindex, filesFresh: Boolean(live) && failures.length === 0 }),
  ]);
  return json({
    ...insights,
    guide,
    media: media?.n ?? 0,
    mediaBytes: media?.bytes ?? 0,
    missingAlt: media?.missing_alt ?? 0,
    failedUpdates: failures.length,
    waitingUpdates: ((await db.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first<{ n: number }>())?.n ?? 0),
    lastFailure: failures[0] ? await describeFailure(context, failures[0]) : null,
    liveVersion: live ?? null,
    llmsTxt: seo.llmsTxt,
    shareImage: Boolean(seo.shareImageMediaId),
    // Owners with Integrations › Cloudflare usage set up get the Visitors and Cloudflare row, which loads on its own.
    cloudflare: viewer.seesActivity && integrations.cloudflareAccountId !== "" && Boolean(await readCloudflareToken(context.env)),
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

const UPDATE_STAGE: Record<string, "updating" | "failed" | "live"> = { waiting: "updating", building: "updating", failed: "failed" };

/**
 * Whether visitors already get what was saved: for the update a save started (`?job=`), or for the newest
 * one after a reload. A save that joined a waiting update has no row of its own, and one that a newer update
 * replaced goes live with that one, so both read as the newest. A failure that a later update made good is over.
 * The redraw after an update of Kaku changes nothing anybody saved, so it counts only once it has given up.
 */
async function updateStage(context: ApiContext): Promise<Response> {
  requireCapability(context, "write_own");
  const asked = new URL(context.request.url).searchParams.get("job") ?? "";
  if (asked) {
    const receipt = await context.env.DB.prepare(
      `SELECT CASE WHEN j.status IN ('waiting','building') AND j.op_seq<=h.seq THEN 'done' ELSE j.status END status, COALESCE(j.activated_version_id,h.revision) activated_version_id FROM publish_jobs j LEFT JOIN reader_head h ON h.id=1 WHERE j.id = ?`,
    )
      .bind(asked)
      .first<{ status: string; activated_version_id: string | null }>();
    if (receipt?.status === "done" && receipt.activated_version_id) return json({ stage: "live", version: receipt.activated_version_id });
    if (receipt?.status === "superseded") {
      const newer = await context.env.DB.prepare("SELECT status FROM publish_jobs WHERE status != 'superseded' ORDER BY op_seq DESC LIMIT 1").first<string>("status");
      return json({ stage: UPDATE_STAGE[newer ?? ""] ?? "live", replaced: true });
    }
    if (receipt?.status === "building" || receipt?.status === "waiting") return json({ stage: "updating" });
  }
  const job = await context.env.DB
    .prepare(`SELECT CASE WHEN status = 'failed' AND NOT (${STILL_FAILED}) THEN 'done' ELSE status END AS status FROM publish_jobs WHERE status != 'superseded' AND (status = 'failed' OR NOT ${IS_REDRAW_SQL}) ORDER BY id = ? DESC, op_seq DESC LIMIT 1`)
    .bind(asked)
    .first<{ status: string }>();
  return json({ stage: UPDATE_STAGE[job?.status ?? ""] ?? "live" });
}

/** The daily cron run's record of this month's SEO score, from the same facts the dashboard reads. */
export async function recordMonthlySeoScore(env: Env, now: number): Promise<void> {
  const db = env.DB;
  const [failed, live, general, seo] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM publish_jobs WHERE ${STILL_FAILED}`).first<{ n: number }>(),
    db.prepare("SELECT id FROM site_versions WHERE status = 'live' LIMIT 1").first<{ id: string }>(),
    readSettings(db, "general"),
    readSettings(db, "seo"),
  ]);
  await recordSeoScore(db, { origin: env.SITE_ORIGIN, servedOf: servedBy(env, live?.id), noindex: seo.noindex, filesFresh: Boolean(live) && !failed?.n, timeZone: general.timeZone, now });
}

export function dashboardRoutes(router: Router<ApiContext>): void {
  router.get("/dashboard", dashboard);
  router.put("/dashboard/guide", saveGuide);
  router.post("/dashboard/retry", retryUpdates);
  router.get("/update-stage", updateStage);
}
