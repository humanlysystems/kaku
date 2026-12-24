// What the progress and done screens show (ImportProgress and ImportDone mockups), read from the
// import's own tables. The run keeps no counters of its own beyond its progress JSON, so what the
// screens show is always what the tables hold.

import type { ImportChoices, ImportFound } from "./plan";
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
  items: { posts: number; pages: number; total: number; added: number; live: number; livePosts: number; livePages: number };
  tags: number;
  tagsTrimmed: number;
  sections: { existing: number; created: number };
  comments: number;
  images: { total: number; copied: number; bytes: number; waiting: number; failed: { url: string; usedIn: string; reason: string }[] };
  redirects: { items: number; categories: number; taken: number; list: { from: string; to: string }[] };
  changed: string[];
  unreadable: string[];
  steps: { key: string; state: StepState; detail: { done: number; total: number } | null }[];
  /** How far into the current step, 0 to 100, and its start, for "about N minutes left". */
  percent: number;
  stepStartedAt: string | null;
}

const REDIRECTS_SHOWN = 4;
const FAILED_IMAGES_SHOWN = 200;

const ORDER: ImportStep[] = ["items", "comments", "images", "redirects", "publish", "finished"];

function stepState(current: ImportStep, step: ImportStep, finished: boolean): StepState {
  if (finished) return "done";
  const at = ORDER.indexOf(current);
  const index = ORDER.indexOf(step);
  return index < at ? "done" : index === at ? "running" : "waiting";
}

export async function importReport(db: D1Database, row: ImportRow): Promise<ImportReport> {
  const found = JSON.parse(row.found_json) as ImportFound;
  const choices = row.choices_json ? (JSON.parse(row.choices_json) as ImportChoices) : null;
  const progress = JSON.parse(row.progress_json) as Partial<ImportProgress>;
  const [items, images, failed, redirects, shown, changed, tags] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT COUNT(*) AS total, SUM(added) AS added, SUM(kind = 'post' AND added = 1) AS posts, SUM(kind = 'page' AND added = 1) AS pages, SUM(live) AS live, SUM(live AND kind = 'post') AS live_posts, SUM(live AND kind = 'page') AS live_pages, SUM(live AND published) AS published FROM import_items WHERE import_id = ?").bind(row.id),
    db.prepare("SELECT COUNT(*) AS total, SUM(state = 'copied') AS copied, SUM(state = 'waiting') AS waiting, COALESCE(SUM(bytes), 0) AS bytes FROM import_images WHERE import_id = ?").bind(row.id),
    db.prepare(`SELECT url, used_in, state FROM import_images WHERE import_id = ? AND state NOT IN ('copied', 'waiting') ORDER BY state, url LIMIT ${FAILED_IMAGES_SHOWN}`).bind(row.id),
    db.prepare("SELECT SUM(kind = 'item' AND state = 'added') AS items, SUM(kind = 'category' AND state = 'added') AS categories, SUM(state = 'taken') AS taken FROM import_redirects WHERE import_id = ?").bind(row.id),
    db.prepare(`SELECT from_written, to_path FROM import_redirects WHERE import_id = ? AND state = 'added' ORDER BY kind DESC, from_path LIMIT ${REDIRECTS_SHOWN}`).bind(row.id),
    db.prepare("SELECT title, changed, unreadable FROM import_items WHERE import_id = ? AND (changed = 1 OR unreadable = 1) ORDER BY seq").bind(row.id),
    db.prepare("SELECT COUNT(DISTINCT t.id) AS n FROM import_items i JOIN entry_terms et ON et.entry_id = i.entry_id JOIN terms t ON t.id = et.term_id AND t.kind = 'tag' WHERE i.import_id = ?").bind(row.id),
  ]);
  const one = (result: D1Result<Record<string, unknown>> | undefined, field: string): number => Number(result?.results[0]?.[field] ?? 0);
  const finished = row.status === "done" || row.status === "stopped" || row.status === "failed";
  const total = one(items, "total");
  const step = row.step;
  const stepDetail: Record<string, { done: number; total: number } | null> = {
    items: { done: one(items, "added"), total },
    comments: { done: progress.commentsAdded ?? 0, total: found.comments },
    images: { done: one(images, "total") - one(images, "waiting"), total: one(images, "total") },
    redirects: null,
    publish: { done: one(items, "published"), total: one(items, "live") },
  };
  const current = stepDetail[step];
  const keys = ["items", "tags", ...(choices?.importComments ? ["comments"] : []), ...(choices?.copyImages ? ["images"] : []), "redirects", "publish"];
  return {
    items: { posts: one(items, "posts"), pages: one(items, "pages"), total, added: one(items, "added"), live: one(items, "live"), livePosts: one(items, "live_posts"), livePages: one(items, "live_pages") },
    tags: one(tags, "n"),
    tagsTrimmed: progress.tagsTrimmed ?? 0,
    sections: { existing: new Set(Object.values(progress.sectionPaths ?? {})).size - (progress.newSections?.length ?? 0), created: progress.newSections?.length ?? 0 },
    comments: progress.commentsAdded ?? 0,
    images: { total: one(images, "total"), copied: one(images, "copied"), bytes: one(images, "bytes"), waiting: one(images, "waiting"), failed: (failed?.results ?? []).map((image) => ({ url: String(image.url), usedIn: String(image.used_in), reason: String(image.state) })) },
    redirects: {
      items: one(redirects, "items"),
      categories: one(redirects, "categories"),
      taken: one(redirects, "taken"),
      list: (shown?.results ?? []).map((redirect) => ({ from: String(redirect.from_written), to: String(redirect.to_path) })),
    },
    changed: (changed?.results ?? []).filter((item) => item.changed).map((item) => String(item.title)),
    unreadable: (changed?.results ?? []).filter((item) => item.unreadable).map((item) => String(item.title)),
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
