// Publishing routes: publish now or on a schedule, cancel a schedule, unpublish, and the site
// versions list with Make live. Each change is one D1 batch with its numbered site operation; the
// Publisher does the rest.

import { MINUTE_MS } from "../config";
import { cancelSchedule, followMakeLiveStatements, publishNow, schedule, unpublish, type PublishOutcome } from "../content/publish";
import type { BuildInput } from "../render/input";
import { menusLinkingTo } from "../content/menu-links";
import { policyHolds } from "../content/paths";
import { frozenCopies, getEntry, type EntryRow } from "../content/entries";
import { readBody } from "../content/body";
import { entryTitle, FROZEN_TITLE_COLUMNS_SQL, noteIsEmpty } from "../content/note";
import { asBody, int, text } from "../http/validate";
import { badRequest, conflict, HttpError, json, notFound, readJson, tooMany } from "../http/respond";
import { LAST_ERASE_KEY, readSiteState } from "../db/site-state";
import { rateLimit } from "../limiter";
import type { Router } from "../http/router";
import { placeholderSlug } from "../lib/paths";
import { randomId } from "../lib/crypto";
import { compareHistory, historyBinds, historyRows, restoreHistory } from "../publisher/bulk";
import { publisherStub, recordOp, sendJob, sendJobAndWait } from "../publisher/ops";
import { restoreAdminStatements, takenSection, type TakenSection } from "../publisher/restore";
import { PRIVACY_PATH } from "../render/privacy";
import { homePageId, settingsChanges } from "../publisher/settings-changes";
import { versionListKey } from "../publisher/version";
import { readStoredInput } from "../publisher/build";
import { changedMenus, entryChanges, entryTitles, fillSummaries, versionAuthors, type ListedVersion } from "../publisher/summary";
import { manifestFor } from "../../themes/manifests";
import { isUploadedThemeKey } from "../theme-upload/keys";
import { uploadedManifest } from "../theme-upload/store";
import { assertMayEdit } from "./entries";
import { auditFor, requestMeta, requireCapability, requireRecentSignIn, type ApiContext } from "./context";

const BODY_LIMIT = 4_000;
const SITE_VERSIONS_LISTED = 40;
/** A schedule this close to now is publishing now with extra steps; ask for a later time. */
const MIN_SCHEDULE_LEAD_MS = MINUTE_MS;

async function loadForPublishing(context: ApiContext, id: string | undefined): Promise<{ entry: EntryRow; version: number; body: Record<string, unknown> }> {
  const session = requireCapability(context, "write_own");
  const entry = id ? await getEntry(context.env.DB, id) : null;
  if (!entry) throw notFound();
  assertMayEdit(session, entry);
  await limitPublishing(context, session.user.email);
  const body = asBody(await readJson(context.request, BODY_LIMIT));
  return { entry, version: int(body, "version", { min: 1, max: Number.MAX_SAFE_INTEGER }) ?? 0, body };
}

/** Each call starts a site build, so a loop of publish and unpublish is capped per person and address. */
export async function limitPublishing(context: ApiContext, email: string): Promise<void> {
  if (!(await rateLimit(context.env, "publish", [{ ip: context.ip }, { email }]))) throw tooMany();
}

const actorOf = (context: ApiContext) => {
  const session = requireCapability(context, "write_own");
  return { userId: session.user.id, userName: session.user.name, ...requestMeta(context) };
};

/** What the editor takes over after a step, and after a cancel that came too late. */
async function entryState(db: D1Database, entry: EntryRow): Promise<Record<string, unknown>> {
  return { status: entry.status, publishedAt: entry.published_at, scheduledFor: entry.scheduled_for, ...(await frozenCopies(db, entry)) };
}

async function answer(context: ApiContext, outcome: PublishOutcome, more: Record<string, unknown> = {}): Promise<Response> {
  if (!outcome.ok) {
    if (outcome.reason === "stale") throw conflict("Someone saved a newer version.", { code: "stale_version" });
    if (outcome.reason === "already_published") throw conflict("This post was already published on schedule. Unpublish it to take it down.", { code: "already_published", ...(await entryState(context.env.DB, outcome.entry)) });
    throw conflict(outcome.reason === "not_published" ? "This entry is not published." : "This entry has no schedule.", { code: outcome.reason });
  }
  // Editors can acknowledge the committed D1 revision immediately. A job
  // receipt, never a timer, tells them when a visitor can read that revision.
  const immediate = !!outcome.immediate;
  const deferred = immediate || (context.request.headers.get("Prefer") === "respond-async" && !!outcome.jobId);
  if (deferred) context.ctx.waitUntil(sendJob(context.env, outcome.jobId));
  const live = deferred ? immediate : await sendJobAndWait(context.env, outcome.jobId);
  return json({ ...more, version: outcome.version, live, job: outcome.jobId, ...(await entryState(context.env.DB, outcome.entry)) });
}

/**
 * Dates outside four-digit years are refused: Date.parse accepts years from -271821 to 275760, and one
 * such date would reach every feed, sitemap and year heading the site builds.
 */
const DATE_RANGE = { earliest: Date.UTC(1900, 0, 1), latest: Date.UTC(9999, 11, 31, 23, 59, 59) };
const inDateRange = (time: number): boolean => time >= DATE_RANGE.earliest && time <= DATE_RANGE.latest;

function dueTime(body: Record<string, unknown>): string | null {
  const value = text(body, "scheduledFor", { max: 40, optional: true });
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time) || !inDateRange(time)) throw badRequest("Pick a valid date and time.", { field: "scheduledFor" });
  if (time < Date.now() + MIN_SCHEDULE_LEAD_MS) throw badRequest("Pick a time at least a minute from now, or publish now.", { field: "scheduledFor" });
  return new Date(time).toISOString();
}

/**
 * The date the author set in the Publish step's Set a date (PublishDatePast and PublishedChangeDate
 * mockups), or null when they left it at Publish now. A date in the past dates the entry and publishes
 * it now; a date in the future schedules it, at any lead time as in WordPress, which a published
 * entry's date cannot do. Unlike Schedule's own time (dueTime), no minute's lead is asked for: the
 * date is the one the entry carries, so it is never moved to now.
 */
function setDate(entry: EntryRow, body: Record<string, unknown>): { dated: string } | { due: string } | null {
  const value = text(body, "publishedAt", { max: 40, optional: true });
  if (!value) return null;
  if (entry.type === "page") throw badRequest("Pages have no date.", { field: "publishedAt" });
  const time = Date.parse(value);
  if (Number.isNaN(time) || !inDateRange(time)) throw badRequest("Pick a valid date and time between 1900 and 9999.", { field: "publishedAt" });
  if (time <= Date.now()) return { dated: new Date(time).toISOString() };
  if (entry.status === "published") throw badRequest("A published date cannot be in the future. Use Schedule changes to publish the changes later.", { field: "publishedAt" });
  return { due: new Date(time).toISOString() };
}

/** Why the entry cannot go out yet; a note has no title or slug to pick, only its text. */
function unpublishable(entry: EntryRow): { message: string; field: string } | null {
  if (entry.type === "note") return entry.body_json.trim() && !noteIsEmpty(readBody(entry.body_json)) ? null : { message: "Write the note before publishing.", field: "body_json" };
  if (!entry.title.trim()) return { message: "Add a title before publishing.", field: "title" };
  if (entry.slug === placeholderSlug(entry.id)) return { message: "Pick an address (URL slug) before publishing.", field: "slug" };
  return null;
}

async function publishRoute(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { entry, version, body } = await loadForPublishing(context, params.id);
  const refusal = unpublishable(entry);
  if (refusal) throw badRequest(refusal.message, { field: refusal.field });
  const date = setDate(entry, body);
  const due = date && "due" in date ? date.due : dueTime(body);
  const actor = actorOf(context);
  const db = context.env.DB;
  return answer(context, due ? await schedule(db, entry, version, due, actor) : await publishNow(db, entry, version, actor, date && "dated" in date ? date.dated : null));
}

async function unpublishRoute(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { entry, version } = await loadForPublishing(context, params.id);
  const { DB, SITE_ORIGIN } = context.env;
  const outcome = await unpublish(DB, entry, version, actorOf(context));
  // `entry` is as it was before, with the copy visitors had.
  return answer(context, outcome, { linkedFrom: await menusLinkingTo(DB, entry, SITE_ORIGIN) });
}

async function unscheduleRoute(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { entry, version } = await loadForPublishing(context, params.id);
  return answer(context, await cancelSchedule(context.env.DB, entry, version, actorOf(context)));
}

/** The entries that wait for their time, soonest first, by what their scheduled copy is called. Make live leaves them waiting. */
async function scheduledEntries(db: D1Database): Promise<{ id: string; type: string; title: string; scheduled_for: string }[]> {
  const { results } = await db.prepare(`SELECT e.id, ${FROZEN_TITLE_COLUMNS_SQL}, e.scheduled_for FROM entries e JOIN entry_publications p ON p.id = e.scheduled_publication_id WHERE e.deleted_at IS NULL ORDER BY e.scheduled_for`).all<{ id: string; type: string; title: string; body_json: string | null; scheduled_for: string }>();
  return results.map((row) => ({ id: row.id, type: row.type, title: entryTitle(row), scheduled_for: row.scheduled_for }));
}

async function listSiteVersions(context: ApiContext): Promise<Response> {
  requireCapability(context, "site_versions");
  const db = context.env.DB;
  const [versions, scheduled] = await Promise.all([
    db.prepare("SELECT id, generation, applied_seq, status, started_at, live_at, error, summary FROM site_versions WHERE status IN ('live', 'replaced', 'failed') ORDER BY started_at DESC LIMIT ?").bind(SITE_VERSIONS_LISTED).all(),
    scheduledEntries(db),
  ]);
  // Summaries are worked out here the first time a version is listed after it went live, so the
  // Publisher's build path stays as it is.
  const listed = await fillSummaries(db, versions.results as unknown as (ListedVersion & Record<string, unknown>)[]);
  const authors = await versionAuthors(db, listed.map((version) => version.id));
  return json({ versions: listed.map(({ applied_seq: _seq, ...version }) => ({ ...version, by: authors.get(version.id) ?? [] })), scheduled });
}

/**
 * What Make live would change: the paths added, removed and changed between the live version and
 * this one, the entries that come, go or get another text back, with their current titles, and the
 * menus that change.
 */
async function siteVersionDiff(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "site_versions");
  // Each one draws every page that no build has drawn.
  if (!(await rateLimit(context.env, "preview", [{ user: session.user.id }]))) throw tooMany();
  const db = context.env.DB;
  const [target, live] = await db.batch<{ id: string; status: string }>([
    db.prepare("SELECT id, status FROM site_versions WHERE id = ?").bind(params.id ?? ""),
    db.prepare("SELECT id, status FROM site_versions WHERE status = 'live' ORDER BY generation DESC LIMIT 1"),
  ]);
  const targetRow = target?.results[0];
  if (!targetRow || (targetRow.status !== "live" && targetRow.status !== "replaced")) throw notFound("That site version is no longer kept.");
  const liveId = live?.results[0]?.id ?? null;
  const [targetInput, liveInput] = await Promise.all([
    readStoredInput(context.env, targetRow.id),
    liveId ? readStoredInput(context.env, liveId) : null,
  ]);
  if (!targetInput) throw notFound("That site version is no longer kept.");
  const shown = await shownEntries(db, targetInput);
  const history = liveInput?.history || targetInput.history ? await compareHistory(db, liveInput, targetInput) : null;
  const diff =
    history ??
    (await publisherStub(context.env).makeLiveDiff(
      targetRow.id,
      liveId,
      shown.map((entry) => entry.entryId),
    ));
  if (!diff) throw notFound("That site version is no longer kept.");
  const menus = liveInput ? await changedMenus(db, liveInput, targetInput) : [];
  const changes = history?.entries ?? entryChanges(liveInput?.entries ?? [], shown);
  const homePages = [liveInput, targetInput].map((input) => input && homePageId(input)).filter((id): id is string => id !== null);
  const titleOf = await entryTitles(db, [...changes.map((one) => one.entryId), ...homePages]);
  const settings = liveInput ? settingsChanges(liveInput, targetInput, { entry: (id) => titleOf.get(id), theme: await themeNames(db, liveInput, targetInput) }) : { lines: [], others: [] };
  return json({ liveId, ...diff, menus, settings, entries: changes.map(({ entryId, ...change }) => ({ ...change, title: titleOf.get(entryId) ?? "" })) });
}

/** What the themes of these versions are called. An uploaded one has its version too, which may be all that differs. */
async function themeNames(db: D1Database, ...inputs: BuildInput[]): Promise<(key: string) => string> {
  const keys = [...new Set(inputs.map(({ settings }) => settings.appearance.theme))];
  const names = new Map(
    await Promise.all(
      keys.map(async (key): Promise<[string, string]> => {
        if (!isUploadedThemeKey(key)) return [key, manifestFor(key).name];
        const manifest = await uploadedManifest(db, key);
        return [key, manifest ? `${manifest.name} ${manifest.version}` : "an uploaded theme"];
      }),
    ),
  );
  return (key) => names.get(key) ?? key;
}

/** The entries a kept site version brings back: one whose entry is in the trash or deleted for good stays off the site. */
async function shownEntries(db: D1Database, input: BuildInput): Promise<BuildInput["entries"]> {
  if (!input.entries.length) return [];
  const { results } = await db
    .prepare("SELECT id FROM entries WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(input.entries.map((e) => e.entryId)))
    .all<{ id: string }>();
  const present = new Set(results.map((row) => row.id));
  return input.entries.filter((entry) => present.has(entry.entryId));
}

/**
 * True when the privacy policy is on and the site version has its own page or section at the
 * policy's address. Make live keeps the policy on, and that page would take its place without a word.
 */
async function hidesPrivacyPolicy(db: D1Database, input: BuildInput): Promise<boolean> {
  if (!(await policyHolds(db, PRIVACY_PATH))) return false;
  if (
    input.history &&
    (await db
      .prepare(
        `SELECT 1 FROM (${historyRows}) h JOIN entry_publications p ON p.id=h.publication_id
      WHERE json_extract(p.data_json,'$.path')=? LIMIT 1`,
      )
      .bind(...historyBinds(input.history), PRIVACY_PATH)
      .first())
  )
    return true;
  return input.settings.reading.sections.some((section) => section.path === PRIVACY_PATH) || (await shownEntries(db, input)).some((entry) => entry.path === PRIVACY_PATH);
}

/** What to do first about a section address that something else has now, by what has it. */
const FREE_SECTION_STEP: Record<TakenSection["by"], (path: string) => string> = {
  admin: () => "First give the admin another address in Settings › Security.",
  entry: (path) => `First give the page or post at ${path} another address.`,
  redirect: (path) => `First remove the redirect from ${path} in Settings › Reading.`,
};
const SECTION_HOLDER: Record<TakenSection["by"], string> = { admin: "your admin", entry: "a page or post", redirect: "a redirect" };

/**
 * Make live: owner only, with a sign-in in the last 10 minutes, checked here on the server. A refusal
 * the owner can do something about carries that `step` next to its message. Each entry takes the status it had there.
 */
async function makeLive(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "site_versions");
  const session = requireRecentSignIn(context);
  await limitPublishing(context, session.user.email);
  const db = context.env.DB;
  const target = await db.prepare("SELECT id, generation, status, started_at FROM site_versions WHERE id = ?").bind(params.id ?? "").first<{ id: string; generation: number; status: string; started_at: string }>();
  if (!target || (target.status !== "live" && target.status !== "replaced")) throw notFound("That site version is no longer kept.");
  if (target.status === "live") throw conflict("That site version is already live.", { code: "already_live" });
  // A version started before the latest erase may still show the erased comments.
  const lastErase = await readSiteState(db, LAST_ERASE_KEY);
  if (lastErase !== null && target.started_at < lastErase) throw new HttpError(409, "erased_since", "This site version was built before visitors’ data was erased and may still show it, so it can’t be made live.", { step: "Make a site version built after the erase live instead." });
  if (!(await context.env.MEDIA.head(versionListKey(target.id)))) throw notFound("That site version is no longer kept.");
  const input = await readStoredInput(context.env, target.id);
  if (!input) throw notFound("That site version is no longer kept.");
  if (await hidesPrivacyPolicy(db, input)) throw conflict(`This site version uses ${PRIVACY_PATH}, where your privacy policy is now, and making it live would take that path away from the policy.`, { step: `To make v${target.generation} live, first turn the privacy policy off under Settings › Privacy. That is its own step, recorded like any other change.` });
  const taken = await takenSection(db, input, context.adminPath);
  if (taken) throw conflict(`In v${target.generation}, ${taken.path} is a section, and ${SECTION_HOLDER[taken.by]} has that address now.`, { step: FREE_SECTION_STEP[taken.by](taken.path) });
  // Clean-up can let go of the version since it was read above: then nothing changes.
  const stillKept = { sql: "EXISTS (SELECT 1 FROM site_versions WHERE id = ?)", binds: [target.id] };
  const recorded = recordOp(db, { kind: "make_live", siteVersionId: target.id }, `make_live:${target.id}:${randomId()}`, session.user.id, stillKept);
  const [asked] = await db.batch([
    ...recorded.statements,
    ...(input.history ? restoreHistory(db, input.history, stillKept) : followMakeLiveStatements(db, input.entries, stillKept)),
    ...(await restoreAdminStatements(context.env, input, session.user.id, stillKept)),
    auditFor(context, { action: "make_live", target: target.id, outcome: "done" }, { sql: stillKept.sql, bindings: stillKept.binds }),
  ]);
  if (!asked?.meta.changes) throw notFound("That site version is no longer kept.");
  const live = await sendJobAndWait(context.env, recorded.jobId);
  return json({ ok: true, live, job: recorded.jobId, scheduled: await scheduledEntries(db) }, 202);
}

export function publishRoutes(router: Router<ApiContext>): void {
  router.post("/entries/:id/publish", publishRoute);
  router.post("/entries/:id/unpublish", unpublishRoute);
  router.post("/entries/:id/unschedule", unscheduleRoute);
  router.get("/site-versions", listSiteVersions);
  router.get("/site-versions/:id/diff", siteVersionDiff);
  router.post("/site-versions/:id/make-live", makeLive);
}
