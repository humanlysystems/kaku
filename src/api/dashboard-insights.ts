// The dashboard's charts and checks (Dashboard mockup): counts per day or month for the chosen period,
// what is on the site, SEO health, what is coming up, recent activity and drafts to finish. Everything
// here is read from Kaku's own tables; visitor numbers and Cloudflare usage are not.

import { neverSavedSql } from "../content/entries";
import { entryTitle, FROZEN_TITLE_COLUMNS_SQL } from "../content/note";
import { dayKey, monthKey, zoneOffsetMinutes } from "../lib/month";
import { nowIso } from "../lib/time";

export const DASHBOARD_PERIODS = ["7d", "30d", "12m"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
export const ENTRY_KINDS = ["post", "project", "note", "page"] as const;
type EntryKind = (typeof ENTRY_KINDS)[number];

const DAY_MS = 86_400_000;
/** Search results cut titles at about 60 characters. */
export const LONG_TITLE_CHARS = 60;
const UPCOMING_LIMIT = 20;
/** Read a few more than the panel shows, as it folds consecutive repeats into one line. */
const ACTIVITY_LIMIT = 15;
const DRAFTS_LIMIT = 4;
/** Links are checked against at most this many paths that are no longer on the site. */
const GONE_PATHS_CHECKED = 50;
/** The month-by-month SEO score is kept in monthly_counts under this name. */
const SEO_SCORE_COUNT = "seo_score";

/** Who is looking: an author sees only their own entries; the rest depends on the role. */
export interface Viewer {
  userId: string;
  seesAll: boolean;
  seesMessages: boolean;
  seesActivity: boolean;
}

/** One chart window: the bucket keys in order, oldest first, and the SQL that turns a time into one. */
interface Window {
  keys: string[];
  /** The first key of the window of the same length just before, for "+9 on the 12 months before". */
  previousFirst: string;
  /** strftime(…) for a column, in the site's time zone. */
  keyOf: (column: string) => string;
}

function chartWindow(period: DashboardPeriod, timeZone: string, now: number): Window {
  const modifier = `'${zoneOffsetMinutes(timeZone, now) >= 0 ? "+" : ""}${zoneOffsetMinutes(timeZone, now)} minutes'`;
  if (period === "12m") return monthWindow(timeZone, now, modifier);
  const days = period === "7d" ? 7 : 30;
  const keys = Array.from({ length: days }, (_, index) => dayKey(timeZone, now - (days - 1 - index) * DAY_MS));
  return { keys, previousFirst: dayKey(timeZone, now - (2 * days - 1) * DAY_MS), keyOf: (column) => `strftime('%Y-%m-%d', ${column}, ${modifier})` };
}

function monthWindow(timeZone: string, now: number, modifier: string): Window {
  const [year, month] = monthKey(timeZone, now).split("-").map(Number) as [number, number];
  const key = (back: number) => {
    const date = new Date(Date.UTC(year, month - 1 - back, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  return { keys: Array.from({ length: 12 }, (_, index) => key(11 - index)), previousFirst: key(23), keyOf: (column) => `strftime('%Y-%m', ${column}, ${modifier})` };
}

/** Puts grouped counts into the window's buckets, zero where nothing happened. */
const inBuckets = (window: Window, rows: { k: string; n: number }[]): number[] => window.keys.map((key) => rows.filter((row) => row.k === key).reduce((sum, row) => sum + row.n, 0));

type Rows<T> = Promise<T[]>;
const all = async <T>(statement: D1PreparedStatement): Rows<T> => (await statement.all<T>()).results;

/** The counts behind the four tiles and the two charts that follow the period. */
async function periodCounts(db: D1Database, viewer: Viewer, window: Window, timeZone: string, now: number) {
  const mine = viewer.seesAll ? "" : " AND created_by = ?";
  const mineBinding = viewer.seesAll ? [] : [viewer.userId];
  const published = window.keyOf("published_at");
  const [publishedRows, draftRows, draftTotals] = await Promise.all([
    all<{ k: string; n: number }>(db.prepare(`SELECT ${published} AS k, COUNT(*) AS n FROM entries WHERE status = 'published' AND deleted_at IS NULL AND published_at IS NOT NULL AND ${published} >= ?${mine} GROUP BY k`).bind(window.previousFirst, ...mineBinding)),
    all<{ k: string; n: number }>(db.prepare(`SELECT ${window.keyOf("created_at")} AS k, COUNT(*) AS n FROM entries WHERE status = 'draft' AND deleted_at IS NULL AND NOT ${neverSavedSql()} AND ${window.keyOf("created_at")} >= ?${mine} GROUP BY k`).bind(window.keys[0], ...mineBinding)),
    db.prepare(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM entries WHERE status = 'draft' AND deleted_at IS NULL AND NOT ${neverSavedSql()}${mine}`).bind(...mineBinding).first<{ n: number; oldest: string | null }>(),
  ]);
  const first = window.keys[0]!;
  return {
    keys: window.keys,
    published: { total: publishedRows.filter((row) => row.k >= first).reduce((sum, row) => sum + row.n, 0), previous: publishedRows.filter((row) => row.k < first).reduce((sum, row) => sum + row.n, 0), series: inBuckets(window, publishedRows) },
    drafts: { total: draftTotals?.n ?? 0, oldestCreatedAt: draftTotals?.oldest ?? null, series: inBuckets(window, draftRows) },
    ...(viewer.seesMessages ? await talkCounts(db, window, timeZone, now) : { messages: null, comments: null }),
  };
}

/** Messages and comments over the period, spam left out, with what waits for a person now. */
async function talkCounts(db: D1Database, window: Window, timeZone: string, now: number) {
  const message = window.keyOf("created_at");
  const year = monthKey(timeZone, now).slice(0, 4);
  const [messageRows, commentRows, totals] = await Promise.all([
    all<{ k: string; n: number }>(db.prepare(`SELECT ${message} AS k, COUNT(*) AS n FROM messages WHERE status != 'spam' AND discarded_at IS NULL AND ${message} >= ? GROUP BY k`).bind(window.keys[0])),
    all<{ k: string; n: number }>(db.prepare(`SELECT ${message} AS k, COUNT(*) AS n FROM comments WHERE status IN ('waiting', 'approved') AND discarded_at IS NULL AND ${message} >= ? GROUP BY k`).bind(window.keys[0])),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM messages WHERE status = 'new' AND discarded_at IS NULL) AS newMessages,
                (SELECT COUNT(*) FROM messages WHERE status = 'spam' AND ${window.keyOf("created_at").replace("'%Y-%m-%d'", "'%Y-%m'")} = ?) AS spamThisMonth,
                (SELECT COUNT(*) FROM comments WHERE status = 'waiting' AND discarded_at IS NULL) AS waiting,
                (SELECT COUNT(*) FROM comments WHERE status = 'approved' AND substr(${message.replace("'%Y-%m-%d'", "'%Y'").replace("'%Y-%m'", "'%Y'")}, 1, 4) = ?) AS approvedThisYear`,
      )
      .bind(monthKey(timeZone, now), year)
      .first<{ newMessages: number; spamThisMonth: number; waiting: number; approvedThisYear: number }>(),
  ]);
  return {
    messages: { new: totals?.newMessages ?? 0, spamThisMonth: totals?.spamThisMonth ?? 0, series: inBuckets(window, messageRows) },
    comments: { waiting: totals?.waiting ?? 0, approvedThisYear: totals?.approvedThisYear ?? 0, series: inBuckets(window, commentRows) },
  };
}

/** "Published each month": the last 12 months, by kind, whatever period is chosen. */
async function monthlyByKind(db: D1Database, viewer: Viewer, timeZone: string, now: number) {
  const window = chartWindow("12m", timeZone, now);
  const mine = viewer.seesAll ? "" : " AND created_by = ?";
  const month = window.keyOf("published_at");
  const rows = await all<{ k: string; type: EntryKind; n: number }>(
    db.prepare(`SELECT ${month} AS k, type, COUNT(*) AS n FROM entries WHERE status = 'published' AND deleted_at IS NULL AND published_at IS NOT NULL AND ${month} >= ?${mine} GROUP BY k, type`).bind(window.keys[0], ...(viewer.seesAll ? [] : [viewer.userId])),
  );
  return { keys: window.keys, byKind: Object.fromEntries(ENTRY_KINDS.map((kind) => [kind, inBuckets(window, rows.filter((row) => row.type === kind))])) as Record<EntryKind, number[]> };
}

/** Entries on the site now, by kind: the whole site, as visitors see it. */
async function onTheSite(db: D1Database): Promise<Record<EntryKind, number>> {
  const rows = await all<{ type: EntryKind; n: number }>(db.prepare("SELECT type, COUNT(*) AS n FROM entries WHERE status = 'published' AND deleted_at IS NULL GROUP BY type"));
  return Object.fromEntries(ENTRY_KINDS.map((kind) => [kind, rows.find((row) => row.type === kind)?.n ?? 0])) as Record<EntryKind, number>;
}

export type SeoCheckId = "description" | "altText" | "longTitles" | "socialImage" | "goneLinks" | "files" | "duplicateTitles" | "indexable";

/** One SEO check: how many things fail out of how many were checked, and the first one to fix. */
export interface SeoCheck {
  id: SeoCheckId;
  failing: number;
  checked: number;
  /** The first entry to open from Fix or Review; null when the fix lives elsewhere. */
  first: { id: string; type: EntryKind; title: string } | null;
}

/**
 * How much each check counts towards the score out of 100. A check scores its share of what passes,
 * so one long title among a hundred posts costs a tenth of a point, not the whole weight.
 */
const SEO_WEIGHTS: Record<SeoCheckId, number> = { description: 20, altText: 15, files: 15, longTitles: 10, socialImage: 10, goneLinks: 10, duplicateTitles: 10, indexable: 10 };

export const seoScore = (checks: SeoCheck[]): number => Math.round(checks.reduce((sum, check) => sum + SEO_WEIGHTS[check.id] * (check.checked ? 1 - Math.min(check.failing, check.checked) / check.checked : 1), 0));

/** Published entries that search engines show, notes aside: they have no title or description of their own. */
const LISTED = "status = 'published' AND deleted_at IS NULL AND type != 'note'";
const SEARCH_TITLE = "COALESCE(NULLIF(seo_title, ''), title)";

async function entryCheck(db: D1Database, id: SeoCheckId, failingSql: string, checkedSql: string = LISTED): Promise<SeoCheck> {
  const [counts, first] = await Promise.all([
    db.prepare(`SELECT (SELECT COUNT(*) FROM entries WHERE ${checkedSql}) AS checked, (SELECT COUNT(*) FROM entries WHERE ${checkedSql} AND ${failingSql}) AS failing`).first<{ checked: number; failing: number }>(),
    db.prepare(`SELECT id, type, title FROM entries WHERE ${checkedSql} AND ${failingSql} ORDER BY published_at DESC LIMIT 1`).first<{ id: string; type: EntryKind; title: string }>(),
  ]);
  return { id, failing: counts?.failing ?? 0, checked: counts?.checked ?? 0, first: first ?? null };
}

/** A Photo post without a cover is shared with its first photo from Media (toEntry in src/render/site.ts). */
const HAS_FIRST_PHOTO = `CASE WHEN json_valid(fields_json) THEN COALESCE(json_extract(fields_json, '$.format'), '') = 'photo' ELSE 0 END AND instr(body_json, '"src":"/media/') > 0`;

/** hasOwnPage (src/render/entry-fields.ts) for a publication `p` in SQL. */
const PROJECT_FIELDS = "json_extract(p.data_json, '$.fields_json')";
const HAS_OWN_PAGE = `(json_extract(p.data_json, '$.type') != 'project' OR CASE WHEN json_valid(${PROJECT_FIELDS}) THEN json_type(${PROJECT_FIELDS}, '$.ownPage') = 'true' ELSE 0 END)`;

/**
 * Links in what is published that point at an address no longer on the site: an entry that was
 * unpublished, moved to the trash or never published, with no redirect and no other entry there now.
 * An entry counts at every address it was published at, also one it left when Make live went back to an older one:
 * path_holds has them. `servedOf` says what the live site answers. An address that is on its way there counts too: a
 * page published just now, and a scheduled one, which goes live on its own.
 * The publications on the site are one list: joined to their entries with OR, SQLite reads every entry for every address.
 */
async function goneLinks(db: D1Database, { origin, servedOf }: Pick<SeoInput, "origin" | "servedOf">): Promise<SeoCheck> {
  const departed = await all<{ path: string }>(
    db
      .prepare(
        `WITH on_site AS MATERIALIZED (
           SELECT h.path FROM path_holds h JOIN entry_publications p ON p.id = h.holder_id
           WHERE h.holder_kind = 'publication' AND ${HAS_OWN_PAGE}
             AND h.holder_id IN (SELECT published_publication_id FROM entries WHERE deleted_at IS NULL UNION SELECT scheduled_publication_id FROM entries WHERE deleted_at IS NULL)
         ), departed AS (
           SELECT public_path AS path FROM entries WHERE deleted_at IS NOT NULL OR status = 'draft'
           UNION SELECT path FROM path_holds WHERE holder_kind = 'publication'
         )
         SELECT path FROM departed
         WHERE path NOT IN (SELECT path FROM on_site)
           AND NOT EXISTS (SELECT 1 FROM redirects r WHERE r.from_path = departed.path)`,
      ),
  );
  const served = await servedOf(departed.map(({ path }) => path));
  const gone = departed.filter(({ path }) => !served.has(path)).slice(0, GONE_PATHS_CHECKED);
  const checked = (await db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE status = 'published' AND deleted_at IS NULL`).first<{ n: number }>())?.n ?? 0;
  if (gone.length === 0) return { id: "goneLinks", failing: 0, checked, first: null };
  // instr() narrows the rows in SQL; the pattern then makes sure the path is a whole link address,
  // so /walk does not match a link to /walking.
  const linking = await db.batch<{ id: string; type: EntryKind; title: string; body_json: string | null; data_json: string }>(
    gone.map(({ path }) =>
      db.prepare(`SELECT e.id, e.type, e.title, CASE WHEN e.type = 'note' THEN e.body_json END AS body_json, p.data_json FROM entries e JOIN entry_publications p ON p.id = e.published_publication_id WHERE e.deleted_at IS NULL AND instr(p.data_json, ?) > 0 ORDER BY e.published_at DESC`).bind(path),
    ),
  );
  const broken = new Map<string, { id: string; type: EntryKind; title: string }>();
  gone.forEach(({ path }, index) => {
    const address = new RegExp(`href\\\\?":\\\\?"(?:${escapeRegExp(origin)})?${escapeRegExp(path)}/?(?:[?#][^"\\\\]*)?\\\\?"`);
    for (const row of linking[index]?.results ?? []) if (address.test(row.data_json)) broken.set(row.id, { id: row.id, type: row.type, title: entryTitle(row) });
  });
  const [first] = broken.values();
  return { id: "goneLinks", failing: broken.size, checked, first: first ?? null };
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface SeoInput {
  origin: string;
  /** The paths among these that the live site answers, with a page or a redirect. */
  servedOf: (paths: readonly string[]) => Promise<Set<string>>;
  noindex: boolean;
  filesFresh: boolean;
}

/** The SEO health panel: every check, the score, and last month's score to compare with. */
async function seoHealth(db: D1Database, input: SeoInput & { timeZone: string; now: number }) {
  const { score, checks } = await seoChecks(db, input);
  return { score, previousScore: await lastMonthScore(db, input.timeZone, input.now), checks };
}

/** Every SEO check and the score they make. */
async function seoChecks(db: D1Database, input: SeoInput): Promise<{ score: number; checks: SeoCheck[] }> {
  const [description, longTitles, socialImage, links, alt, duplicates] = await Promise.all([
    entryCheck(db, "description", "TRIM(seo_description) = '' AND TRIM(preview_description) = '' AND TRIM(excerpt) = ''"),
    entryCheck(db, "longTitles", `length(${SEARCH_TITLE}) > ${LONG_TITLE_CHARS}`),
    entryCheck(db, "socialImage", `cover_media_id IS NULL AND NOT (${HAS_FIRST_PHOTO})`, "status = 'published' AND deleted_at IS NULL AND type = 'post'"),
    goneLinks(db, input),
    db.prepare("SELECT COUNT(*) AS checked, SUM(CASE WHEN TRIM(alt) = '' THEN 1 ELSE 0 END) AS failing FROM media WHERE trashed_at IS NULL AND mime LIKE 'image/%'").first<{ checked: number; failing: number | null }>(),
    db.prepare(`SELECT COUNT(*) AS checked, (SELECT COALESCE(SUM(n), 0) FROM (SELECT COUNT(*) AS n FROM entries WHERE ${LISTED} GROUP BY lower(${SEARCH_TITLE}) HAVING COUNT(*) > 1)) AS failing FROM entries WHERE ${LISTED}`).first<{ checked: number; failing: number }>(),
  ]);
  const checks: SeoCheck[] = [
    description,
    { id: "altText", failing: alt?.failing ?? 0, checked: alt?.checked ?? 0, first: null },
    longTitles,
    socialImage,
    links,
    { id: "files", failing: input.filesFresh ? 0 : 1, checked: 1, first: null },
    { id: "duplicateTitles", failing: duplicates?.failing ?? 0, checked: duplicates?.checked ?? 0, first: null },
    { id: "indexable", failing: input.noindex ? 1 : 0, checked: 1, first: null },
  ];
  return { score: seoScore(checks), checks };
}

/** Last month's recorded score, for "+6 since last month". Reading the dashboard writes nothing. */
async function lastMonthScore(db: D1Database, timeZone: string, now: number): Promise<number | null> {
  const [year, number] = monthKey(timeZone, now).split("-").map(Number) as [number, number];
  const before = new Date(Date.UTC(year, number - 2, 1));
  const lastMonth = `${before.getUTCFullYear()}-${String(before.getUTCMonth() + 1).padStart(2, "0")}`;
  const row = await db.prepare("SELECT count FROM monthly_counts WHERE month = ? AND name = ?").bind(lastMonth, SEO_SCORE_COUNT).first<{ count: number }>();
  return row?.count ?? null;
}

/**
 * Records this month's score, from the daily cron run, so each month ends holding its last day's
 * score for the next month to compare with.
 */
export async function recordSeoScore(db: D1Database, input: SeoInput & { timeZone: string; now: number }): Promise<void> {
  const { score } = await seoChecks(db, input);
  await db.prepare("INSERT INTO monthly_counts (month, name, count) VALUES (?, ?, ?) ON CONFLICT (month, name) DO UPDATE SET count = excluded.count").bind(monthKey(input.timeZone, input.now), SEO_SCORE_COUNT, score).run();
}

/** A note has no title, so lists name it by the start of its text. */
const LIST_TITLE = "CASE WHEN type = 'note' THEN substr(COALESCE(note_text, ''), 1, 80) ELSE title END";

/** What goes out next, by what its scheduled copy is called: the draft may have changed since. */
async function upcoming(db: D1Database, viewer: Viewer) {
  const mine = viewer.seesAll ? "" : " AND e.created_by = ?";
  const rows = await all<{ id: string; type: EntryKind; title: string; body_json: string | null; scheduledFor: string }>(
    db.prepare(`SELECT e.id, ${FROZEN_TITLE_COLUMNS_SQL}, e.scheduled_for AS scheduledFor FROM entries e JOIN entry_publications p ON p.id = e.scheduled_publication_id WHERE e.deleted_at IS NULL AND e.scheduled_for >= ?${mine} ORDER BY e.scheduled_for LIMIT ?`).bind(nowIso(), ...(viewer.seesAll ? [] : [viewer.userId]), UPCOMING_LIMIT),
  );
  return rows.map(({ body_json, ...row }) => ({ ...row, title: entryTitle({ ...row, body_json }) }));
}

async function draftsToFinish(db: D1Database, viewer: Viewer) {
  const mine = viewer.seesAll ? "" : " AND created_by = ?";
  return all<{ id: string; type: EntryKind; title: string; updatedAt: string }>(
    db.prepare(`SELECT id, type, ${LIST_TITLE} AS title, updated_at AS updatedAt FROM entries WHERE status = 'draft' AND deleted_at IS NULL AND NOT ${neverSavedSql()}${mine} ORDER BY updated_at DESC LIMIT ?`).bind(...(viewer.seesAll ? [] : [viewer.userId]), DRAFTS_LIMIT),
  );
}

/** The audit actions the Activity panel names; everything else (sign-ins, saves) stays in the log. */
export const ACTIVITY_ACTIONS = ["publish", "unpublish", "schedule", "entry_deleted", "theme_installed", "appearance_saved", "menu_saved", "settings_saved", "invite", "accept_invite", "comment_approved", "media_uploaded"] as const;

async function activity(db: D1Database) {
  const actions = ACTIVITY_ACTIONS.map(() => "?").join(", ");
  return all<{ action: (typeof ACTIVITY_ACTIONS)[number]; at: string; name: string | null; entryType: EntryKind | null; entryTitle: string | null }>(
    db
      .prepare(
        `SELECT a.action, a.at, u.name, e.type AS entryType, CASE WHEN e.type = 'note' THEN substr(COALESCE(e.note_text, ''), 1, 80) ELSE e.title END AS entryTitle
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN entries e ON e.id = a.target
         WHERE a.outcome = 'done' AND a.action IN (${actions}) ORDER BY a.at DESC LIMIT ?`,
      )
      .bind(...ACTIVITY_ACTIONS, ACTIVITY_LIMIT),
  );
}

/**
 * How long the newest live site version took, and, for owners, whether the latest sign-in mail went
 * out: the state of the site's mail is an owner's concern, so other roles get null.
 */
async function healthFacts(db: D1Database, seesMail: boolean) {
  const [build, mail] = await Promise.all([
    db.prepare("SELECT COALESCE((SELECT MIN(j.created_at) FROM publish_jobs j WHERE j.activated_version_id = v.id), v.started_at) AS started_at, v.live_at FROM site_versions v WHERE v.status = 'live' ORDER BY v.generation DESC LIMIT 1").first<{ started_at: string; live_at: string | null }>(),
    seesMail ? db.prepare("SELECT status FROM mail_outbox WHERE kind = 'sign_in_code' ORDER BY created_at DESC LIMIT 1").first<{ status: "queued" | "sent" | "failed" }>() : null,
  ]);
  const seconds = build?.live_at ? Math.max(0, Math.round((Date.parse(build.live_at) - Date.parse(build.started_at)) / 1000)) : null;
  return { lastBuildSeconds: seconds, signInMail: mail?.status ?? null };
}

export interface InsightsInput {
  period: DashboardPeriod;
  timeZone: string;
  origin: string;
  servedOf: SeoInput["servedOf"];
  noindex: boolean;
  /** True when a site version is live and no update gave up since. */
  filesFresh: boolean;
  now?: number;
}

/** Everything the dashboard draws beyond the failure banner, read in parallel. */
export async function dashboardInsights(db: D1Database, viewer: Viewer, input: InsightsInput) {
  const now = input.now ?? Date.now();
  const window = chartWindow(input.period, input.timeZone, now);
  const [counts, monthly, content, seo, scheduled, drafts, recent, health] = await Promise.all([
    periodCounts(db, viewer, window, input.timeZone, now),
    monthlyByKind(db, viewer, input.timeZone, now),
    onTheSite(db),
    viewer.seesAll ? seoHealth(db, { origin: input.origin, servedOf: input.servedOf, noindex: input.noindex, filesFresh: input.filesFresh, timeZone: input.timeZone, now }) : Promise.resolve(null),
    upcoming(db, viewer),
    draftsToFinish(db, viewer),
    viewer.seesActivity ? activity(db) : Promise.resolve(null),
    healthFacts(db, viewer.seesActivity),
  ]);
  return { period: input.period, today: dayKey(input.timeZone, now), counts, monthly, content, seo, upcoming: scheduled, drafts, activity: recent, health };
}
