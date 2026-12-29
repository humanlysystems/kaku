// What the progress and done screens show (ImportProgress and ImportDone mockups), read from the
// import's own tables. The run keeps no counters of its own beyond its progress JSON, so what the
// screens show is always what the tables hold.

import { readSettings } from "../db/settings";
import { IMPORT_LIMITS } from "../config";
import type { DraftedReason } from "./model";
import { type ImportChoices, type ImportFound, withoutLeftOut } from "./plan";
import type { ImportProgress, ImportStep } from "./run";

export interface ImportRow {
  id: string;
  source: string;
  file_name: string;
  file_bytes: number;
  status: "ready" | "running" | "stopping" | "stopped" | "done" | "failed";
  found_json: string;
  choices_json: string | null;
  step: ImportStep;
  progress_json: string;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export type StepState = "done" | "running" | "waiting";

export interface ImportReport {
  /** `live*` count what goes live when the run ends; `published*` what has gone live. */
  items: { posts: number; pages: number; total: number; added: number; live: number; livePosts: number; livePages: number; publishedPosts: number; publishedPages: number };
  /** Try again ran after the import. After a stopped one, the items that never went live are still drafts. */
  retried: boolean;
  tags: number;
  tagsTrimmed: number;
  /** The names of the sections imported posts went to: existing ones, then the ones the import made. */
  sections: { existing: string[]; created: string[] };
  comments: number;
  /** Why comments in the file were not imported, each with how many. */
  commentsSkipped: CommentSkip[];
  images: { total: number; copied: number; bytes: number; waiting: number; failed: { url: string; usedIn: string; reason: string }[]; /** Every failed image by its reason; `failed` lists only the first ones. */ failedByReason: Record<string, number> };
  /** `inactive`: made by a run that ended before it published them, so they answer nothing. */
  redirects: { items: number; categories: number; taken: number; inactive: number; list: { from: string; to: string }[] };
  changed: string[];
  unreadable: string[];
  /** Items published on the old site that came in as drafts, and why. */
  drafted: { title: string; reason: DraftedReason }[];
  steps: { key: string; state: StepState; detail: { done: number; total: number } | null }[];
  /** How far into the current step, 0 to 100, and its start, for "about N minutes left". */
  percent: number;
  stepStartedAt: string | null;
}

/** comments on items of a type Kaku does not import; empty text; past the most one import adds. */
export type CommentSkip = { reason: "skipped_type"; type: string; count: number } | { reason: "empty" | "over_limit"; count: number; limit?: number };

const REDIRECTS_SHOWN = 4;
const FAILED_IMAGES_SHOWN = 200;
/** For a row `r` of import_redirects: the publish step recorded its operation (publishStep in run.ts), so the site answers it. */
export const REDIRECT_RECORDED_SQL = "EXISTS (SELECT 1 FROM site_ops o WHERE o.idempotency_key = 'import:' || r.import_id || ':redirect:' || r.from_path)";
/** Why an image was not copied. One packed in the uploaded zip was never at an old address, so its reason names the file. */
const FAILURE_REASON_SQL = "CASE WHEN state = 'not_found' AND url LIKE 'zip:%' THEN 'not_in_file' ELSE state END";

const ORDER: ImportStep[] = ["items", "comments", "images", "redirects", "publish", "finished"];

function stepState(current: ImportStep, step: ImportStep, finished: boolean): StepState {
  if (finished) return "done";
  const at = ORDER.indexOf(current);
  const index = ORDER.indexOf(step);
  return index < at ? "done" : index === at ? "running" : "waiting";
}

export async function importReport(db: D1Database, row: ImportRow): Promise<ImportReport> {
  const choices = row.choices_json ? (JSON.parse(row.choices_json) as ImportChoices) : null;
  const found = withoutLeftOut(JSON.parse(row.found_json) as ImportFound, choices);
  const leaveOut = choices?.leaveOut ?? [];
  const progress = JSON.parse(row.progress_json) as Partial<ImportProgress>;
  const [items, images, failed, redirects, shown, changed, tags, reasons] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT COUNT(*) AS total, SUM(added) AS added, SUM(kind = 'post' AND added = 1) AS posts, SUM(kind = 'page' AND added = 1) AS pages, SUM(live) AS live, SUM(live AND kind = 'post') AS live_posts, SUM(live AND kind = 'page') AS live_pages, SUM(live AND published > 0) AS handled, SUM(live AND published = 1 AND kind = 'post') AS published_posts, SUM(live AND published = 1 AND kind = 'page') AS published_pages FROM import_items WHERE import_id = ?").bind(row.id),
    db.prepare("SELECT COUNT(*) AS total, SUM(state = 'copied') AS copied, SUM(state = 'waiting') AS waiting, COALESCE(SUM(bytes), 0) AS bytes FROM import_images WHERE import_id = ?").bind(row.id),
    db.prepare(`SELECT url, used_in, ${FAILURE_REASON_SQL} AS reason FROM import_images WHERE import_id = ? AND state NOT IN ('copied', 'waiting') ORDER BY state, url LIMIT ${FAILED_IMAGES_SHOWN}`).bind(row.id),
    db.prepare(`SELECT SUM(kind = 'item' AND state = 'added') AS items, SUM(kind = 'category' AND state = 'added') AS categories, SUM(state = 'taken') AS taken, SUM(state = 'added' AND NOT ${REDIRECT_RECORDED_SQL}) AS unpublished FROM import_redirects r WHERE import_id = ?`).bind(row.id),
    db.prepare(`SELECT from_written, to_path FROM import_redirects WHERE import_id = ? AND state = 'added' ORDER BY kind DESC, from_path LIMIT ${REDIRECTS_SHOWN}`).bind(row.id),
    db.prepare("SELECT title, changed, unreadable, drafted FROM import_items WHERE import_id = ? AND (changed = 1 OR unreadable = 1 OR drafted IS NOT NULL) AND seq NOT IN (SELECT value FROM json_each(?)) ORDER BY seq").bind(row.id, JSON.stringify(leaveOut)),
    db.prepare("SELECT COUNT(DISTINCT t.id) AS n FROM import_items i JOIN entry_terms et ON et.entry_id = i.entry_id JOIN terms t ON t.id = et.term_id AND t.kind = 'tag' WHERE i.import_id = ?").bind(row.id),
    db.prepare(`SELECT ${FAILURE_REASON_SQL} AS reason, COUNT(*) AS n FROM import_images WHERE import_id = ? AND state NOT IN ('copied', 'waiting') GROUP BY 1`).bind(row.id),
  ]);
  const one = (result: D1Result<Record<string, unknown>> | undefined, field: string): number => Number(result?.results[0]?.[field] ?? 0);
  const finished = row.status === "done" || row.status === "stopped" || row.status === "failed";
  const total = one(items, "total") - leaveOut.length;
  const step = row.step;
  const stepDetail: Record<string, { done: number; total: number } | null> = {
    items: { done: one(items, "added"), total },
    comments: { done: progress.commentsAdded ?? 0, total: found.comments },
    images: { done: one(images, "total") - one(images, "waiting"), total: one(images, "total") },
    redirects: null,
    publish: { done: one(items, "handled"), total: one(items, "live") },
  };
  const current = stepDetail[step];
  const sectionNames = new Map((await readSettings(db, "reading")).sections.map((section) => [section.path, section.name]));
  const created = progress.newSections ?? [];
  const existing = [...new Set(Object.values(progress.sectionPaths ?? {}))].filter((path) => !created.some((section) => section.path === path)).map((path) => sectionNames.get(path) ?? path);
  const commentsSkipped: CommentSkip[] = [
    ...found.skipped.filter((group) => (group.comments ?? 0) > 0).map((group) => ({ reason: "skipped_type" as const, type: group.type, count: group.comments ?? 0 })),
    ...(progress.commentsEmpty ? [{ reason: "empty" as const, count: progress.commentsEmpty }] : []),
    ...(progress.commentsOverLimit ? [{ reason: "over_limit" as const, count: progress.commentsOverLimit, limit: IMPORT_LIMITS.comments }] : []),
  ];
  const keys = ["items", "tags", ...(choices?.importComments ? ["comments"] : []), ...(choices?.copyImages ? ["images"] : []), "redirects", "publish"];
  return {
    items: { posts: one(items, "posts"), pages: one(items, "pages"), total, added: one(items, "added"), live: one(items, "live"), livePosts: one(items, "live_posts"), livePages: one(items, "live_pages"), publishedPosts: one(items, "published_posts"), publishedPages: one(items, "published_pages") },
    retried: Boolean(progress.retry),
    tags: one(tags, "n"),
    tagsTrimmed: progress.tagsTrimmed ?? 0,
    sections: { existing, created: created.map((section) => section.name) },
    comments: progress.commentsAdded ?? 0,
    commentsSkipped,
    images: { total: one(images, "total"), copied: one(images, "copied"), bytes: one(images, "bytes"), waiting: one(images, "waiting"), failed: (failed?.results ?? []).map((image) => ({ url: String(image.url), usedIn: String(image.used_in), reason: String(image.reason) })), failedByReason: Object.fromEntries((reasons?.results ?? []).map((row) => [String(row.reason), Number(row.n)])) },
    redirects: {
      items: one(redirects, "items"),
      categories: one(redirects, "categories"),
      taken: one(redirects, "taken"),
      inactive: finished ? one(redirects, "unpublished") : 0,
      list: (shown?.results ?? []).map((redirect) => ({ from: String(redirect.from_written), to: String(redirect.to_path) })),
    },
    changed: (changed?.results ?? []).filter((item) => item.changed).map((item) => String(item.title)),
    unreadable: (changed?.results ?? []).filter((item) => item.unreadable).map((item) => String(item.title)),
    drafted: (changed?.results ?? []).filter((item) => item.drafted).map((item) => ({ title: String(item.title), reason: item.drafted as DraftedReason })),
    steps: keys.map((key) => ({ key, state: key === "tags" ? stepState(step, "items", finished) : stepState(step, key as ImportStep, finished), detail: key === "tags" ? null : (stepDetail[key] ?? null) })),
    percent: current && current.total > 0 ? Math.min(100, Math.round((current.done / current.total) * 100)) : 0,
    stepStartedAt: progress.stepStartedAt ?? null,
  };
}

const csvField = (value: string): string => (/[",\r\n]/.test(value) || /^[=+\-@\t]/.test(value) ? `"${(/^[=+\-@\t]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"` : value);

/** Every redirect the import made, as CSV, with the cells a spreadsheet would read as formulas made plain. */
export async function redirectsCsv(db: D1Database, importId: string): Promise<string> {
  const { results } = await db.prepare("SELECT from_written, to_path FROM import_redirects WHERE import_id = ? AND state = 'added' ORDER BY kind DESC, from_path").bind(importId).all<{ from_written: string; to_path: string }>();
  return ["Old address,New address", ...results.map((row) => `${csvField(row.from_written)},${csvField(row.to_path)}`)].join("\r\n") + "\r\n";
}
