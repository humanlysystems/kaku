// The import's background run (ImportProgress mockup), on the kaku-checks queue. Each message does
// one small unit of the current step, saves where it got to, and queues the next, so no message comes
// near a Worker's limits and a lost or failed message loses nothing: the next one, or a poll from the
// progress screen, carries on from the saved progress. One message works at a time, under a lease.
//
// Steps: posts and pages (with tags and sections), comments, copying images (then pointing bodies at
// the copies), redirects from old addresses, and publishing. Items go in through the same functions
// as the editor (createDraft, saveWorkingCopy, publishNow), so an import obeys every rule a save and a
// publish obey. Nothing is published, and no redirect or new section reaches visitors, until the
// publish step, which records all of them together and sends one job at the end.

import { FORMS, IMPORT_LIMITS } from "../config";
import { createDraft, entryLabels, type EntryRow, getEntry, saveWorkingCopy, type WorkingCopy } from "../content/entries";
import { checkSlug } from "../content/paths";
import { publishNow } from "../content/publish";
import { holdSettings, readSettings, replaceSettingsStatement, type Section } from "../db/settings";
import { emailHash, nameHash } from "../forms/common";
import { randomId, sha256Hex } from "../lib/crypto";
import { isReservedPath, isUnderPath, normalizePath, PathError } from "../lib/paths";
import { nowIso } from "../lib/time";
import { recordOp, sendJob } from "../publisher/ops";
import { settingsChange } from "../publisher/site-changes";
import { copyImage, imageFileName, storeImage } from "./media";
import { PACKED_PREFIX, type PreparedItem } from "./model";
import { firstCategory, type ImportChoices, NEW_SECTION, newSectionPath } from "./plan";
import { deletePrepared, type ImportMeta, readChunk, readMeta, readPacked } from "./store";

export const IMPORT_STEPS = ["items", "comments", "images", "redirects", "publish"] as const;
export type ImportStep = (typeof IMPORT_STEPS)[number] | "finished";

export interface ImportProgress {
  /** The next chunk of items (posts and pages, then comments). */
  chunk: number;
  /** The section each category goes to, worked out at Start import; new sections are listed apart. */
  sectionPaths: Record<string, string>;
  newSections: { name: string; path: string }[];
  /** Posts that had more than five tags and kept their first five. */
  tagsTrimmed: number;
  commentsAdded: number;
  imagePhase: "copy" | "rewrite";
  /** The next item, by seq, for the rewrite, redirect and publish passes. */
  nextSeq: number;
  categoriesRedirected: boolean;
  sectionsPublished: boolean;
  redirectOpsDone: number;
  /** A job id to nudge the Publisher with once everything is recorded. */
  jobId: string | null;
  /** Set by Try again: only the images that failed are copied again, then their items republished. */
  retry: boolean;
  failures: number;
  stepStartedAt: string;
}

export const initialProgress = (sectionPaths: Record<string, string>, newSections: ImportProgress["newSections"]): ImportProgress => ({
  chunk: 0, sectionPaths, newSections, tagsTrimmed: 0, commentsAdded: 0, imagePhase: "copy", nextSeq: 0, categoriesRedirected: false, sectionsPublished: false, redirectOpsDone: 0, jobId: null, retry: false, failures: 0, stepStartedAt: nowIso(),
});

export interface ImportTaskMessage {
  task: "import";
  importId: string;
}

interface RunRow {
  id: string;
  status: string;
  step: ImportStep;
  progress_json: string;
  choices_json: string;
  created_by: string;
}

interface RunContext {
  env: Env;
  run: RunRow;
  progress: ImportProgress;
  choices: ImportChoices;
  /** Gone once the first run finishes; Try again copies remote images, which need none of it. */
  meta: ImportMeta | null;
  adminPath: string;
}

const LEASE_MS = 5 * 60_000;
const MAX_FAILURES = 5;
const RETRY_DELAY_SECONDS = 30;

/** Queues the next unit of an import. A failed send is picked up by the progress screen's next poll. */
export async function queueImport(env: Env, importId: string, delaySeconds = 0): Promise<void> {
  try {
    await env.CHECKS_QUEUE.send({ task: "import", importId } satisfies ImportTaskMessage, delaySeconds ? { delaySeconds } : undefined);
  } catch (error) {
    console.error(JSON.stringify({ event: "import_queue_send_failed", importId, error: error instanceof Error ? error.message : "unknown" }));
  }
}

const actorFor = async (db: D1Database, run: RunRow, entry: EntryRow) => ({
  userId: run.created_by,
  // The byline is the entry's author, as the old site showed it, not the owner who ran the import.
  userName: (await db.prepare("SELECT name FROM users WHERE id = ?").bind(entry.created_by).first<{ name: string }>())?.name ?? "",
  ipPrefix: "",
  userAgent: "Kaku import",
});

const saveMeta = (run: RunRow) => ({ userId: run.created_by, ipPrefix: "", userAgent: "Kaku import", action: "entry_imported" });

/** A free slug for an imported item, kept clear of the paths new sections will take. */
async function freeSlug(context: RunContext, wanted: string, entryId: string, seq: number): Promise<string> {
  const reserved = new Set(context.progress.newSections.map((section) => section.path));
  let slug = wanted || `untitled-${seq + 1}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const check = await checkSlug(context.env.DB, slug, entryId, context.adminPath);
    const candidate = check.ok ? slug : check.suggestion;
    if (candidate && !reserved.has(`/${candidate}`)) return candidate;
    slug = `${candidate || slug}-${seq + 1}`;
  }
  return `imported-${entryId.slice(0, 8)}`;
}

/** Tags for a post: its own, then its other categories, at most five, as the mockup says. */
function tagsFor(item: PreparedItem): { tags: string[]; trimmed: boolean } {
  const seen = new Set<string>();
  const all = [...item.tags, ...item.categories.slice(1)].filter((tag) => {
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { tags: all.slice(0, 5), trimmed: all.length > 5 };
}

async function addItem(context: RunContext, item: PreparedItem, seq: number): Promise<void> {
  const { env, run, progress, choices } = context;
  const db = env.DB;
  const existing = await db.prepare("SELECT entry_id, added FROM import_items WHERE import_id = ? AND seq = ?").bind(run.id, seq).first<{ entry_id: string | null; added: number }>();
  if (existing?.added) return;
  const userId = (item.authorKey && choices.authors[item.authorKey]) || run.created_by;
  const section = item.kind === "post" ? (progress.sectionPaths[firstCategory(item.categories)] ?? null) : null;
  // A message that failed after making the draft left its id here; the draft is filled in, not made twice.
  const entryId = existing?.entry_id ?? (await createDraft(db, item.kind, userId, section));
  if (!existing?.entry_id) await db.prepare("UPDATE import_items SET entry_id = ? WHERE import_id = ? AND seq = ?").bind(entryId, run.id, seq).run();
  const entry = await getEntry(db, entryId);
  if (!entry) throw new Error("A draft the import made is missing.");
  const slug = await freeSlug(context, item.slug, entryId, seq);
  const { tags, trimmed } = item.kind === "post" ? tagsFor(item) : { tags: [], trimmed: false };
  if (trimmed) progress.tagsTrimmed++;
  const copy: WorkingCopy = { ...entry, title: item.title, excerpt: item.excerpt, body_json: item.body, slug, section };
  const saved = await saveWorkingCopy(db, entry, copy, { tags, category: null }, entry.version, saveMeta(run));
  if (!saved.ok) throw new Error("An imported item could not be saved.");
  const live = item.status === "published" && choices.status === "keep";
  const statements = [
    db.prepare("UPDATE import_items SET live = ?, added = 1 WHERE import_id = ? AND seq = ?").bind(live ? 1 : 0, run.id, seq),
    // The original date stays with the entry, so its publication, now or later, carries it.
    ...(item.status === "published" ? [db.prepare("UPDATE entries SET published_at = ? WHERE id = ? AND published_publication_id IS NULL").bind(item.date, entryId)] : []),
  ];
  if (choices.copyImages) {
    for (const url of item.images) {
      statements.push(
        db
          .prepare("INSERT INTO import_images (import_id, url, used_in, state) SELECT ?, ?, ?, CASE WHEN (SELECT COUNT(*) FROM import_images WHERE import_id = ?) >= ? THEN 'over_limit' ELSE 'waiting' END ON CONFLICT DO NOTHING")
          .bind(run.id, url, item.title, run.id, IMPORT_LIMITS.images),
      );
    }
  }
  await db.batch(statements);
}

async function itemsStep(context: RunContext): Promise<ImportStep> {
  const items = await readChunk(context.env, context.run.id, context.progress.chunk);
  if (items.length === 0) {
    context.progress.chunk = 0;
    return context.choices.importComments ? "comments" : context.choices.copyImages ? "images" : "redirects";
  }
  const first = context.progress.chunk * IMPORT_LIMITS.itemsPerTask;
  for (const [index, item] of items.entries()) await addItem(context, item, first + index);
  context.progress.chunk++;
  return "items";
}

/** A stable id per imported comment, so a repeated message adds each comment once. */
const commentId = async (importId: string, itemKey: string, commentKey: string): Promise<string> => (await sha256Hex(new TextEncoder().encode(`${importId}\n${itemKey}\n${commentKey}`))).slice(0, 32);

async function addComments(context: RunContext, item: PreparedItem, entryId: string, maxDepth: number): Promise<void> {
  const { env, run, progress } = context;
  const placed = new Map<string, { id: string; depth: number; parentId: string | null }>();
  const byId = new Map<string, { id: string; depth: number; parentId: string | null }>();
  const statements: D1PreparedStatement[] = [];
  const ordered = [...item.comments].sort((left, right) => left.date.localeCompare(right.date));
  for (const comment of ordered) {
    const text = comment.text.slice(0, FORMS.bodyChars).trim();
    if (!text || progress.commentsAdded >= IMPORT_LIMITS.comments) continue;
    const id = await commentId(run.id, item.key, comment.key);
    // A reply deeper than the site's threading allows hangs under the deepest comment it may.
    let parent = comment.parentKey ? placed.get(comment.parentKey) : undefined;
    while (parent && parent.depth + 1 > maxDepth) parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    const depth = parent ? parent.depth + 1 : 0;
    const node = { id, depth, parentId: parent?.id ?? null };
    placed.set(comment.key, node);
    byId.set(id, node);
    const email = comment.email.trim().slice(0, FORMS.emailChars);
    const name = (comment.name.trim() || "Anonymous").slice(0, FORMS.nameChars);
    statements.push(
      env.DB.prepare("INSERT INTO comments (id, entry_id, parent_id, depth, name, email, email_hash, name_hash, body, user_id, status, spam_score, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'approved', NULL, ?, '') ON CONFLICT (id) DO NOTHING").bind(
        id,
        entryId,
        parent?.id ?? null,
        depth,
        name,
        email || null,
        email ? await emailHash(env, email) : null,
        await nameHash(env, name),
        text,
        comment.date,
      ),
    );
    progress.commentsAdded++;
  }
  if (statements.length > 0) await env.DB.batch(statements);
}

async function commentsStep(context: RunContext): Promise<ImportStep> {
  const items = await readChunk(context.env, context.run.id, context.progress.chunk);
  if (items.length === 0) {
    context.progress.chunk = 0;
    return context.choices.copyImages ? "images" : "redirects";
  }
  const nest = (await readSettings(context.env.DB, "reading")).comments.nestDepth;
  const maxDepth = nest >= 2 ? nest - 1 : 0;
  const first = context.progress.chunk * IMPORT_LIMITS.itemsPerTask;
  for (const [index, item] of items.entries()) {
    if (item.kind !== "post" || item.comments.length === 0) continue;
    const row = await context.env.DB.prepare("SELECT entry_id FROM import_items WHERE import_id = ? AND seq = ?").bind(context.run.id, first + index).first<{ entry_id: string | null }>();
    if (row?.entry_id) await addComments(context, item, row.entry_id, maxDepth);
  }
  context.progress.chunk++;
  return "comments";
}

async function copyOne(context: RunContext, url: string): Promise<void> {
  const { env, run, meta } = context;
  let result;
  if (url.startsWith(PACKED_PREFIX)) {
    const key = meta?.packedImages[url];
    const bytes = key ? await readPacked(env, key) : null;
    result = bytes ? await storeImage(env, bytes, imageFileName(url), run.created_by) : ({ ok: false, reason: "not_found" } as const);
  } else result = await copyImage(env, url, run.created_by);
  await env.DB.prepare("UPDATE import_images SET state = ?, media_url = ?, bytes = ? WHERE import_id = ? AND url = ?")
    .bind(result.ok ? "copied" : result.reason, result.ok ? `/${result.media.r2_key}` : null, result.ok ? result.media.bytes : 0, run.id, url)
    .run();
}

/** Points image blocks at their copies in Media; returns the new body, or null when nothing changed. */
export function rewriteImages(body: string, copies: ReadonlyMap<string, string>): string | null {
  if (!body) return null;
  let changed = false;
  const walk = (node: { type?: string; attrs?: Record<string, unknown>; content?: unknown[] }): void => {
    if (node.type === "image" && typeof node.attrs?.src === "string" && copies.has(node.attrs.src)) {
      node.attrs.src = copies.get(node.attrs.src);
      changed = true;
    }
    for (const child of node.content ?? []) walk(child as typeof node);
  };
  const document = JSON.parse(body) as Parameters<typeof walk>[0];
  walk(document);
  return changed ? JSON.stringify(document) : null;
}

async function imagesStep(context: RunContext): Promise<ImportStep> {
  const { env, run, progress } = context;
  if (progress.imagePhase === "copy") {
    const { results } = await env.DB.prepare("SELECT url FROM import_images WHERE import_id = ? AND state = 'waiting' ORDER BY url LIMIT ?").bind(run.id, IMPORT_LIMITS.imagesPerTask).all<{ url: string }>();
    // One at a time: each may wait the full time limit, and the old site is spared a burst.
    for (const { url } of results) await copyOne(context, url);
    if (results.length > 0) return "images";
    progress.imagePhase = "rewrite";
    progress.nextSeq = 0;
  }
  const { results: copied } = await env.DB.prepare("SELECT url, media_url FROM import_images WHERE import_id = ? AND state = 'copied'").bind(run.id).all<{ url: string; media_url: string }>();
  const copies = new Map(copied.map((row) => [row.url, row.media_url]));
  const { results: items } = await env.DB.prepare("SELECT seq, entry_id FROM import_items WHERE import_id = ? AND added = 1 AND seq >= ? ORDER BY seq LIMIT ?").bind(run.id, progress.nextSeq, IMPORT_LIMITS.itemsPerTask).all<{ seq: number; entry_id: string }>();
  for (const item of items) {
    const entry = await getEntry(env.DB, item.entry_id);
    const body = entry ? rewriteImages(entry.body_json, copies) : null;
    if (!entry || body === null) continue;
    const saved = await saveWorkingCopy(env.DB, entry, { ...entry, body_json: body }, await entryLabels(env.DB, entry.id), entry.version, saveMeta(run));
    // Someone may be editing the imported draft already; their text wins and keeps the old addresses.
    if (saved.ok) await env.DB.prepare("UPDATE import_items SET published = 0 WHERE import_id = ? AND seq = ?").bind(run.id, item.seq).run();
  }
  if (items.length > 0) {
    progress.nextSeq = items.at(-1)!.seq + 1;
    return "images";
  }
  progress.nextSeq = 0;
  return progress.retry ? "publish" : "redirects";
}

/** Why an old address cannot redirect, or null when it may. Mirrors the checks of Settings › Reading › Redirects. */
function blockedOldAddress(context: RunContext, from: string, sections: readonly Pick<Section, "path">[]): boolean {
  return from === "/" || isReservedPath(from, context.adminPath) || sections.some((section) => isUnderPath(from, section.path)) || context.progress.newSections.some((section) => isUnderPath(from, section.path));
}

async function addImportRedirect(context: RunContext, written: string, to: string, kind: "item" | "category", sections: readonly Pick<Section, "path">[]): Promise<void> {
  const { env, run } = context;
  let from: string;
  try {
    from = normalizePath(written);
  } catch (error) {
    if (error instanceof PathError) return;
    throw error;
  }
  if (from === to) return;
  const db = env.DB;
  if (blockedOldAddress(context, from, sections)) {
    await db.prepare("INSERT INTO import_redirects (import_id, from_path, from_written, to_path, kind, state) VALUES (?, ?, ?, ?, ?, 'taken') ON CONFLICT DO NOTHING").bind(run.id, from, written, to, kind).run();
    return;
  }
  const now = nowIso();
  await db.batch([
    db.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'redirect', ?) ON CONFLICT (path) DO NOTHING").bind(from, from),
    db
      .prepare("INSERT INTO redirects (from_path, match, to_url, code, source, created_at) SELECT ?, 'exact', ?, 301, 'import', ? WHERE EXISTS (SELECT 1 FROM path_owners WHERE path = ? AND owner_kind = 'redirect' AND owner_id = ?) AND NOT EXISTS (SELECT 1 FROM redirects WHERE from_path = ?)")
      .bind(from, to, now, from, from, from),
    db
      .prepare("INSERT INTO import_redirects (import_id, from_path, from_written, to_path, kind, state) SELECT ?, ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM redirects WHERE from_path = ? AND to_url = ? AND source = 'import' AND created_at = ?) THEN 'added' ELSE 'taken' END ON CONFLICT DO NOTHING")
      .bind(run.id, from, written, to, kind, from, to, now),
  ]);
}

async function redirectsStep(context: RunContext): Promise<ImportStep> {
  const { env, run, progress } = context;
  const sections = (await readSettings(env.DB, "reading")).sections;
  const { results: items } = await env.DB.prepare("SELECT seq, entry_id, old_paths_json FROM import_items WHERE import_id = ? AND added = 1 AND seq >= ? ORDER BY seq LIMIT ?").bind(run.id, progress.nextSeq, IMPORT_LIMITS.redirectsPerTask).all<{ seq: number; entry_id: string; old_paths_json: string }>();
  for (const item of items) {
    const entry = await env.DB.prepare("SELECT public_path FROM entries WHERE id = ? AND deleted_at IS NULL").bind(item.entry_id).first<{ public_path: string }>();
    if (!entry) continue;
    for (const old of JSON.parse(item.old_paths_json) as string[]) await addImportRedirect(context, old, entry.public_path, "item", sections);
  }
  if (items.length > 0) {
    progress.nextSeq = items.at(-1)!.seq + 1;
    return "redirects";
  }
  if (!progress.categoriesRedirected) {
    for (const category of context.meta?.categories ?? []) {
      const to = progress.sectionPaths[category.name];
      if (category.oldPath && to) await addImportRedirect(context, category.oldPath, to, "category", sections);
    }
    progress.categoriesRedirected = true;
  }
  progress.nextSeq = 0;
  return "publish";
}

/** Adds the new sections to Settings › Reading, published with the rest. */
async function publishSections(context: RunContext): Promise<void> {
  const { env, run, progress } = context;
  const held = await holdSettings(env.DB, "reading");
  const template = held.value.sections.find((section) => section.type === "post");
  const added: Section[] = progress.newSections
    .filter((fresh) => !held.value.sections.some((section) => section.path === fresh.path))
    .map((fresh) => ({ path: fresh.path, name: fresh.name, type: "post", layout: template?.layout ?? "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true }));
  if (added.length === 0) return;
  const next = { ...held.value, sections: [...held.value.sections, ...added] };
  const change = await settingsChange(env.DB, "reading", next, run.created_by);
  await env.DB.batch([replaceSettingsStatement(env.DB, "reading", held.stored, next, run.created_by), ...change.statements]);
  progress.jobId = change.jobId ?? progress.jobId;
}

async function publishStep(context: RunContext): Promise<ImportStep> {
  const { env, run, progress } = context;
  if (!progress.sectionsPublished) {
    await publishSections(context);
    progress.sectionsPublished = true;
    return "publish";
  }
  if (!progress.retry) {
    const { results: redirects } = await env.DB.prepare("SELECT from_path, to_path FROM import_redirects WHERE import_id = ? AND state = 'added' ORDER BY from_path LIMIT ? OFFSET ?").bind(run.id, IMPORT_LIMITS.redirectsPerTask, progress.redirectOpsDone).all<{ from_path: string; to_path: string }>();
    if (redirects.length > 0) {
      const recorded = redirects.map((redirect) => recordOp(env.DB, { kind: "redirect", from: redirect.from_path, to: redirect.to_path }, `import:${run.id}:redirect:${redirect.from_path}`, run.created_by));
      await env.DB.batch(recorded.flatMap((op) => op.statements));
      progress.redirectOpsDone += redirects.length;
      progress.jobId = recorded.at(-1)?.jobId ?? progress.jobId;
      return "publish";
    }
  }
  const { results: items } = await env.DB.prepare("SELECT seq, entry_id FROM import_items WHERE import_id = ? AND live = 1 AND published = 0 AND added = 1 ORDER BY seq LIMIT ?").bind(run.id, IMPORT_LIMITS.publishPerTask).all<{ seq: number; entry_id: string }>();
  for (const item of items) {
    const entry = await getEntry(env.DB, item.entry_id);
    const outcome = entry ? await publishNow(env.DB, entry, entry.version, await actorFor(env.DB, run, entry)) : null;
    if (outcome?.ok) progress.jobId = outcome.jobId ?? progress.jobId;
    // An entry someone has since deleted or edited is left as it is; it counts as done either way.
    await env.DB.prepare("UPDATE import_items SET published = 1 WHERE import_id = ? AND seq = ?").bind(run.id, item.seq).run();
  }
  if (items.length > 0) return "publish";
  await sendJob(env, progress.jobId);
  return "finished";
}

const STEP_RUNNERS: Record<(typeof IMPORT_STEPS)[number], (context: RunContext) => Promise<ImportStep>> = {
  items: itemsStep,
  comments: commentsStep,
  images: imagesStep,
  redirects: redirectsStep,
  publish: publishStep,
};

async function finish(env: Env, id: string, leaseId: string, status: "done" | "stopped" | "failed", progress: ImportProgress, error: string | null = null): Promise<void> {
  const now = nowIso();
  await env.DB.prepare("UPDATE imports SET status = ?, step = 'finished', progress_json = ?, error = ?, finished_at = ?, updated_at = ?, lease_id = NULL, lease_until = NULL WHERE id = ? AND lease_id = ?").bind(status, JSON.stringify(progress), error, now, now, id, leaseId).run();
  await deletePrepared(env, id);
}

/** Does one unit of an import's work and queues the next. Called for each queue message. */
export async function runImportTask(env: Env, importId: string): Promise<void> {
  const leaseId = randomId();
  const now = Date.now();
  const run = await env.DB.prepare(
    "UPDATE imports SET lease_id = ?, lease_until = ? WHERE id = ? AND status IN ('running', 'stopping') AND (lease_until IS NULL OR lease_until < ?) RETURNING id, status, step, progress_json, choices_json, created_by",
  )
    .bind(leaseId, new Date(now + LEASE_MS).toISOString(), importId, new Date(now).toISOString())
    .first<RunRow>();
  if (!run) return;
  const progress = JSON.parse(run.progress_json) as ImportProgress;
  if (run.status === "stopping") return finish(env, importId, leaseId, "stopped", progress);
  const meta = await readMeta(env, importId);
  if ((!meta && !progress.retry) || run.step === "finished") return finish(env, importId, leaseId, "failed", progress, "The imported file is no longer stored.");
  const context: RunContext = { env, run, progress, choices: JSON.parse(run.choices_json) as ImportChoices, meta, adminPath: (await readSettings(env.DB, "security")).adminPath };
  let next: ImportStep;
  try {
    next = await STEP_RUNNERS[run.step](context);
  } catch (error) {
    progress.failures++;
    console.error(JSON.stringify({ event: "import_task_failed", importId, step: run.step, failures: progress.failures, error: error instanceof Error ? error.message : "unknown" }));
    if (progress.failures >= MAX_FAILURES) return finish(env, importId, leaseId, "failed", progress, "The import stopped after repeated errors. What was imported is kept.");
    await env.DB.prepare("UPDATE imports SET progress_json = ?, lease_id = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND lease_id = ?").bind(JSON.stringify(progress), nowIso(), importId, leaseId).run();
    return queueImport(env, importId, RETRY_DELAY_SECONDS);
  }
  if (next === "finished") return finish(env, importId, leaseId, "done", progress);
  if (next !== run.step) progress.stepStartedAt = nowIso();
  progress.failures = 0;
  await env.DB.prepare("UPDATE imports SET step = ?, progress_json = ?, lease_id = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND lease_id = ?").bind(next, JSON.stringify(progress), nowIso(), importId, leaseId).run();
  await queueImport(env, importId);
}

/** The sections a run starts with: each category's chosen section, with new sections given free paths. */
export async function resolveSections(db: D1Database, adminPath: string, choices: ImportChoices): Promise<{ sectionPaths: Record<string, string>; newSections: ImportProgress["newSections"] }> {
  const sections = (await readSettings(db, "reading")).sections;
  const newSections: ImportProgress["newSections"] = [];
  const sectionPaths: Record<string, string> = {};
  for (const [category, choice] of Object.entries(choices.sections)) {
    if (!choice.startsWith(NEW_SECTION)) {
      sectionPaths[category] = choice;
      continue;
    }
    const name = choice.slice(NEW_SECTION.length);
    const already = newSections.find((section) => section.name === name);
    if (already) {
      sectionPaths[category] = already.path;
      continue;
    }
    const owned = new Set((await db.prepare("SELECT path FROM path_owners WHERE path LIKE ?").bind(`/${name.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 20)}%`).all<{ path: string }>()).results.map((row) => row.path));
    const path = newSectionPath(name, (candidate) => owned.has(candidate) || isReservedPath(candidate, adminPath) || sections.some((section) => section.path === candidate) || newSections.some((section) => section.path === candidate));
    newSections.push({ name, path });
    sectionPaths[category] = path;
  }
  return { sectionPaths, newSections };
}
