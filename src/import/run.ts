// The import's background run (ImportProgress mockup), on the kaku-checks queue. Each message does
// one small unit of the current step, saves where it got to, and queues the next, so no message comes
// near a Worker's limits and a lost or failed message loses nothing: the next one, or a poll from the
// progress screen, carries on from the saved progress. One message works at a time, under a lease.
//
// Steps: posts and pages (with tags and sections), comments, copying images (then pointing bodies at
// the copies), redirects from old addresses, and publishing. Items go in through the same functions
// as the editor (createDraft, saveWorkingCopy, publishNow), so an import obeys every rule a save and a
// publish obey. Nothing is published, and no redirect or new section reaches visitors, until the
// publish step. That step first holds the Publisher (src/publisher/holds.ts), so no wake or cron run
// makes part of the import live early, and the hold is released with the run's last write.

import { startsWithSql } from "../db/search";
import { FORMS, IMPORT_LIMITS, MENU_LIMITS } from "../config";
import { createDraft, entryLabels, type EntryRow, getEntry, LIVE_PATH_SQL, saveWorkingCopy, type WorkingCopy } from "../content/entries";
import { checkSlug } from "../content/paths";
import { publishNow } from "../content/publish";
import { auditStatement, type SqlCondition } from "../db/audit";
import { holdSettings, isSettingsConflict, readSettings, replaceMenuStatement, replaceSettingsStatement, type Section } from "../db/settings";
import { emailHash, nameHash } from "../forms/common";
import { randomId, sha256Hex } from "../lib/crypto";
import { safeUrl } from "../lib/html";
import { isReservedPath, isUnderPath, normalizePath, PathError, tagPath } from "../lib/paths";
import { slugHolders, termSlug } from "../lib/term-slugs";
import { nowIso } from "../lib/time";
import { holdPublishingStatement, RELEASE_HOLD_SQL } from "../publisher/holds";
import { recordOp, sendJob } from "../publisher/ops";
import { menusChange, settingsChange } from "../publisher/site-changes";
import { PRIVACY_PATH } from "../render/privacy";
import type { MenuLink } from "../render/types";
import { settleImages } from "./images";
import { copyImage, imageFileName, storeImage } from "./media";
import { GHOST_PLACEHOLDER, type ImportedMenuLink, type ImportedTerm, PACKED_PREFIX, type PreparedItem } from "./model";
import { firstCategory, type ImportChoices, NEW_SECTION, newSectionPath, sectionBasePath } from "./plan";
import { REDIRECT_RECORDED_SQL } from "./report";
import { republishImages } from "./republish";
import { deletePrepared, type ImportMeta, readChunk, readMeta, readPacked } from "./store";
import { ownValue, setOwn } from "../lib/own";

export const IMPORT_STEPS = ["items", "comments", "images", "redirects", "publish"] as const;
/** import_items.published once the publish step has dealt with an item. */
const ITEM_LIVE = 1;
const ITEM_LEFT_ALONE = 2;
export type ImportStep = (typeof IMPORT_STEPS)[number] | "finished";

export interface ImportProgress {
  /** The next chunk of items (posts and pages, then comments). */
  chunk: number;
  /** The section each category goes to, worked out at Start import; new sections are listed apart. */
  sectionPaths: Record<string, string>;
  newSections: { name: string; path: string }[];
  /** Posts that had more than five tags and kept their first five. */
  tagsTrimmed: number;
  /** Comments stored, counted from the comment rows on the imported entries. */
  commentsAdded: number;
  /** Comments left out because their text was empty, or because the import already held IMPORT_LIMITS.comments. */
  commentsEmpty: number;
  commentsOverLimit: number;
  imagePhase: "copy" | "rewrite";
  /** The next item, by seq, for the rewrite, redirect and publish passes. */
  nextSeq: number;
  categoriesRedirected: boolean;
  sectionsPublished: boolean;
  /** Missing on runs that started before menus were imported: those count it as not yet done. */
  menuPublished?: boolean;
  redirectOpsDone: number;
  /** A job id to nudge the Publisher with once everything is recorded. */
  jobId: string | null;
  /** Set by Try again: only the images that failed are copied again, then their items republished. */
  retry: boolean;
  /** Who chose Try again: the live copies it republishes are theirs, not the first run's starter's. */
  retryBy?: string | null;
  failures: number;
  stepStartedAt: string;
}

export const initialProgress = (sectionPaths: Record<string, string>, newSections: ImportProgress["newSections"]): ImportProgress => ({
  chunk: 0, sectionPaths, newSections, tagsTrimmed: 0, commentsAdded: 0, commentsEmpty: 0, commentsOverLimit: 0, imagePhase: "copy", nextSeq: 0, categoriesRedirected: false, sectionsPublished: false, menuPublished: false, redirectOpsDone: 0, jobId: null, retry: false, failures: 0, stepStartedAt: nowIso(),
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
/** A running import no message has touched for this long, with no lease, lost its queue message. */
export const STALLED_AFTER_MS = 60_000;
const MAX_FAILURES = 5;
const RETRY_DELAY_SECONDS = 30;

/**
 * Queues the next unit of an import. A failed send is logged and loses nothing: the cron's
 * redispatchStalledImports, or the progress screen's next poll, queues the import again.
 */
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

/**
 * The updated time for an imported item going live for the first time: its original date, as for a first
 * publish with a past date, while nobody has edited it since the import saved it. An edited item, or one
 * dated in the future, takes the real time.
 */
function unchangedSince(entry: EntryRow, savedVersion: number | null): string | null {
  return entry.version === savedVersion && entry.published_at !== null && entry.published_at <= nowIso() ? entry.published_at : null;
}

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
  const userId = (item.authorKey && ownValue(choices.authors, item.authorKey)) || run.created_by;
  const section = item.kind === "post" ? (ownValue(progress.sectionPaths, firstCategory(item.categories)) ?? null) : null;
  // A message that failed after making the draft left its id here; the draft is filled in, not made twice.
  const entryId = existing?.entry_id ?? (await createDraft(db, item.kind, userId, section));
  if (!existing?.entry_id) await db.prepare("UPDATE import_items SET entry_id = ? WHERE import_id = ? AND seq = ?").bind(entryId, run.id, seq).run();
  const entry = await getEntry(db, entryId);
  if (!entry) throw new Error("A draft the import made is missing.");
  const slug = await freeSlug(context, item.slug, entryId, seq);
  const { tags, trimmed } = item.kind === "post" ? tagsFor(item) : { tags: [], trimmed: false };
  if (trimmed) progress.tagsTrimmed++;
  // Without copying, no image can point at Media, and the public site shows no picture from elsewhere.
  const body = choices.copyImages ? item.body : (settleImages(item.body, new Map()) ?? item.body);
  const copy: WorkingCopy = { ...entry, title: item.title, excerpt: item.excerpt, body_json: body, slug, section };
  // The recorded version moves with the import's save, in its batch. On a retry it moves only if it still
  // matches the entry, so an edit someone made between a landed save and a failed checkpoint stays an edit.
  const recordVersion = (guard: string, guardValues: readonly [string, string]) => [
    db.prepare(`UPDATE import_items SET saved_version = ? WHERE import_id = ? AND seq = ? AND (saved_version IS NULL OR saved_version = ?) AND ${guard}`).bind(entry.version + 1, run.id, seq, entry.version, ...guardValues),
  ];
  const saved = await saveWorkingCopy(db, entry, copy, { tags, category: null }, entry.version, { ...saveMeta(run), alongside: recordVersion });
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
  // An item the owner left out keeps its row, without an entry, so every later step passes over it.
  for (const [index, item] of items.entries()) if (!context.choices.leaveOut?.includes(first + index)) await addItem(context, item, first + index);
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
    if (!text) {
      progress.commentsEmpty++;
      continue;
    }
    // Statements not yet sent count against the limit too; only stored rows count towards commentsAdded.
    if (progress.commentsAdded + statements.length >= IMPORT_LIMITS.comments) {
      progress.commentsOverLimit++;
      continue;
    }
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
  }
  if (statements.length === 0) return;
  await env.DB.batch(statements);
  // Counted from the stored rows, not from what this message tried: a comment a repeated message already
  // stored is not inserted twice, and one stored by a message that failed before saving its progress
  // still counts. The imported entries are drafts until the publish step, so only the import comments on them.
  progress.commentsAdded = (await env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE entry_id IN (SELECT entry_id FROM import_items WHERE import_id = ? AND entry_id IS NOT NULL)").bind(run.id).first<{ n: number }>())?.n ?? 0;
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
  if (url.startsWith(GHOST_PLACEHOLDER)) result = { ok: false, reason: "no_origin" } as const;
  else if (url.startsWith(PACKED_PREFIX)) {
    const key = meta?.packedImages[url];
    const bytes = key ? await readPacked(env, key) : null;
    result = bytes ? await storeImage(env, bytes, imageFileName(url), run.created_by) : ({ ok: false, reason: "not_found" } as const);
  } else result = await copyImage(env, url, run.created_by);
  await env.DB.prepare("UPDATE import_images SET state = ?, media_url = ?, bytes = ? WHERE import_id = ? AND url = ?")
    .bind(result.ok ? "copied" : result.reason, result.ok ? `/${result.media.r2_key}` : null, result.ok ? result.media.bytes : 0, run.id, url)
    .run();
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
  // Try again may republish entries, so it holds the Publisher before it records anything.
  if (progress.retry) await holdPublishingStatement(env.DB, run.id).run();
  const { results: copied } = await env.DB.prepare("SELECT url, media_url FROM import_images WHERE import_id = ? AND state = 'copied'").bind(run.id).all<{ url: string; media_url: string }>();
  const copies = new Map(copied.map((row) => [row.url, row.media_url]));
  const { results: items } = await env.DB.prepare("SELECT seq, entry_id FROM import_items WHERE import_id = ? AND added = 1 AND seq >= ? ORDER BY seq LIMIT ?").bind(run.id, progress.nextSeq, IMPORT_LIMITS.itemsPerTask).all<{ seq: number; entry_id: string }>();
  for (const item of items) await settleEntryImages(context, item.entry_id, copies);
  if (items.length > 0) {
    progress.nextSeq = items.at(-1)!.seq + 1;
    return "images";
  }
  progress.nextSeq = 0;
  return progress.retry ? "publish" : "redirects";
}

/**
 * Settles one imported entry's images: its working copy is saved with them, keeping whatever else it
 * holds, and on Try again its live copy is republished with them where it is still published.
 * Someone editing the entry at the same moment wins: their save keeps the old addresses.
 */
async function settleEntryImages(context: RunContext, entryId: string, copies: ReadonlyMap<string, string>): Promise<void> {
  const { env, run, progress } = context;
  const entry = await getEntry(env.DB, entryId);
  if (!entry) return;
  const item = await env.DB.prepare("SELECT photo_wall FROM import_items WHERE import_id = ? AND entry_id = ?").bind(run.id, entryId).first<{ photo_wall: number }>();
  const options = { gatherGalleries: item?.photo_wall === 1 };
  const body = settleImages(entry.body_json, copies, options);
  if (body !== null) {
    // The import's own save leaves the item untouched by people, so its recorded version moves with this
    // save, in the same batch so a stop in between cannot leave it behind; an item someone already edited
    // keeps the older version and so counts as edited.
    const keepVersion = (guard: string, guardValues: readonly [string, string]) => [
      env.DB.prepare(`UPDATE import_items SET saved_version = ? WHERE import_id = ? AND entry_id = ? AND saved_version = ? AND ${guard}`).bind(entry.version + 1, run.id, entry.id, entry.version, ...guardValues),
    ];
    await saveWorkingCopy(env.DB, entry, { ...entry, body_json: body }, await entryLabels(env.DB, entry.id), entry.version, { ...saveMeta(run), alongside: keepVersion });
  }
  if (!progress.retry) return;
  // Progress written before retryBy existed falls back to the starter, as Try again did then.
  const republished = await republishImages(env.DB, entry, copies, progress.retryBy ?? run.created_by, options);
  progress.jobId = republished.jobId ?? progress.jobId;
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
      const to = ownValue(progress.sectionPaths, category.name);
      if (category.oldPath && to) await addImportRedirect(context, category.oldPath, to, "category", sections);
    }
    progress.categoriesRedirected = true;
  }
  progress.nextSeq = 0;
  return "publish";
}

/** The owner id under which an import claims its new sections' addresses in path_owners from Start import on. */
export const sectionClaimOwner = (importId: string): string => `import:${importId}`;

/** Gives back the addresses the import claimed for new sections. */
const releaseClaimsStatement = (db: D1Database, importId: string): D1PreparedStatement => db.prepare("DELETE FROM path_owners WHERE owner_kind = 'section' AND owner_id = ?").bind(sectionClaimOwner(importId));

/**
 * The condition the new sections are committed under: each address is still claimed by this import,
 * so no entry, redirect or other owner took it since Start import. A refused commit throws (the
 * settings row takes no NULL) and the step is tried again, then the import stops with an error.
 */
function claimsHeld(importId: string, paths: readonly string[]): SqlCondition {
  return { sql: `(SELECT COUNT(*) FROM path_owners WHERE owner_kind = 'section' AND owner_id = ? AND path IN (${paths.map(() => "?").join(", ")})) = ?`, bindings: [sectionClaimOwner(importId), ...paths, paths.length] };
}

/** Adds the new sections to Settings › Reading, published with the rest, and gives back their claims in the same batch. */
async function publishSections(context: RunContext): Promise<void> {
  const { env, run, progress } = context;
  const held = await holdSettings(env.DB, "reading");
  const template = held.value.sections.find((section) => section.type === "post");
  const added: Section[] = progress.newSections
    .filter((fresh) => !held.value.sections.some((section) => section.path === fresh.path))
    .map((fresh) => ({ path: fresh.path, name: fresh.name, type: "post", layout: template?.layout ?? "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true }));
  if (added.length === 0) return;
  // The address rules that live in code rather than in path_owners are checked again here, since the
  // admin address or the privacy page may have changed since Start import.
  const blocked = added.find((section) => isTakenSectionPath(section.path, context.adminPath, held.value.sections.map((existing) => existing.path)));
  if (blocked) throw new Error(`The new section address ${blocked.path} is no longer free.`);
  const next = { ...held.value, sections: [...held.value.sections, ...added] };
  const change = await settingsChange(env.DB, "reading", next, run.created_by);
  await env.DB.batch([replaceSettingsStatement(env.DB, "reading", held.stored, next, run.created_by, claimsHeld(run.id, added.map((section) => section.path))), ...change.statements, releaseClaimsStatement(env.DB, run.id)]);
  progress.jobId = change.jobId ?? progress.jobId;
}

/** A label cut to the menu's limit, counted as the settings check counts it, without splitting a character. */
function menuLabel(label: string): string {
  let result = "";
  for (const character of label.replace(/\s+/g, " ").trim()) {
    if (result.length + character.length > MENU_LIMITS.labelChars) break;
    result += character;
  }
  return result;
}

/** Where the old menu's links lead now; a link whose target is not on the site is missing. */
interface MenuPaths {
  /** By an item's seq. */
  items: ReadonlyMap<number, string>;
  /** By termName(). */
  terms: ReadonlyMap<string, string>;
}

/** WordPress treats a category's or tag's name the same in any case. */
const termName = ({ kind, name }: ImportedTerm): string => `${kind}:${name.toLowerCase()}`;

/** A menu link's address here, or null when it leads nowhere on this site or is one the menu cannot hold. */
function menuLinkUrl(link: ImportedMenuLink, paths: MenuPaths): string | null {
  if (link.itemSeq !== null) return paths.items.get(link.itemSeq) ?? null;
  if (link.term) return paths.terms.get(termName(link.term)) ?? null;
  return link.url !== null && link.url.length <= MENU_LIMITS.urlChars ? safeUrl(link.url) : null;
}

/**
 * The header menu's links for the old menu. A link to an item that is not published, to a list with no page,
 * or to an address the menu cannot hold, is left out; its children then stand in its place.
 */
function headerLinks(links: readonly ImportedMenuLink[], paths: MenuPaths, room: { left: number }): MenuLink[] {
  const result: MenuLink[] = [];
  for (const link of links) {
    if (room.left === 0) break;
    const url = menuLinkUrl(link, paths);
    const label = menuLabel(link.label);
    if (!url || !label) {
      result.push(...headerLinks(link.children, paths, room));
      continue;
    }
    room.left--;
    result.push({ label, url, children: headerLinks(link.children, paths, room) });
  }
  return result;
}

/** The menu's item links by seq, each to its entry's address when that entry is live, in one query. */
async function livePathsFor(context: RunContext, links: readonly ImportedMenuLink[]): Promise<Map<number, string>> {
  const seqs = new Set<number>();
  const collect = (list: readonly ImportedMenuLink[]): void => list.forEach((link) => (link.itemSeq !== null && seqs.add(link.itemSeq), collect(link.children)));
  collect(links);
  if (seqs.size === 0) return new Map();
  // A menu is read from at most MENU_LIMITS.links * 10 rows, so the seqs fit in one json_each list.
  const { results } = await context.env.DB.prepare(`SELECT i.seq, ${LIVE_PATH_SQL} AS path FROM import_items i JOIN entries e ON e.id = i.entry_id WHERE i.import_id = ? AND i.seq IN (SELECT value FROM json_each(?)) AND e.deleted_at IS NULL AND e.published_publication_id IS NOT NULL`).bind(context.run.id, JSON.stringify([...seqs])).all<{ seq: number; path: string }>();
  return new Map(results.map((row) => [row.seq, row.path] as const));
}

/**
 * The lists the menu's categories and tags opened, by termName(). A category's posts went to its section, or,
 * where it was never a post's first category, became a tag. A tag has a page only while a live entry carries it.
 */
async function termPathsFor(context: RunContext, links: readonly ImportedMenuLink[]): Promise<Map<string, string>> {
  const db = context.env.DB;
  const terms = new Map<string, ImportedTerm>();
  const collect = (list: readonly ImportedMenuLink[]): void => list.forEach((link) => (link.term && terms.set(termName(link.term), link.term), collect(link.children)));
  collect(links);
  if (terms.size === 0) return new Map();
  // A section the owner removed while the import ran has no page to link to.
  const sections = new Set((await readSettings(db, "reading")).sections.map((section) => section.path));
  const names = [...terms.values()].map(({ name }) => name);
  const holders = await slugHolders(db, "tag", names);
  const slugOf = (name: string): string => termSlug("tag", name, holders);
  const { results } = await db
    .prepare(
      `SELECT t.slug FROM terms t WHERE t.kind = 'tag' AND t.slug IN (SELECT value FROM json_each(?)) AND EXISTS (
         SELECT 1 FROM entry_terms et JOIN entries e ON e.id = et.entry_id JOIN entry_publications p ON p.id = e.published_publication_id, json_each(p.data_json, '$.tags') tag
         WHERE et.term_id = t.id AND e.deleted_at IS NULL AND tag.value = t.name)`,
    )
    .bind(JSON.stringify([...new Set(names.map(slugOf))]))
    .all<{ slug: string }>();
  const liveTags = new Set(results.map((row) => row.slug));
  const paths = new Map<string, string>();
  for (const [key, { kind, name }] of terms) {
    const section = kind === "category" ? ownValue(context.progress.sectionPaths, name) : undefined;
    const tag = slugOf(name);
    if (section !== undefined && sections.has(section)) paths.set(key, section);
    else if (liveTags.has(tag)) paths.set(key, tagPath(tag));
  }
  return paths;
}

/**
 * Fills the header menu with the old site's main menu, as WordPress's importer brings menus over. Kaku has one
 * header menu, so a menu the owner already made stays as it is and the old one is not brought in.
 */
async function publishMenu(context: RunContext): Promise<void> {
  const { env, run, progress } = context;
  const links = context.meta?.menu ?? [];
  if (links.length === 0) return;
  const stored = (await env.DB.prepare("SELECT items_json FROM menus WHERE location = 'header'").first<{ items_json: string }>())?.items_json ?? null;
  if (stored !== null && (JSON.parse(stored) as unknown[]).length > 0) return;
  const items = headerLinks(links, { items: await livePathsFor(context, links), terms: await termPathsFor(context, links) }, { left: MENU_LIMITS.links });
  if (items.length === 0) return;
  const change = await menusChange(env.DB, "header", items, run.created_by);
  // The save holds only while the menu is still as it was read: a menu the owner saved meanwhile wins.
  try {
    await env.DB.batch([
      replaceMenuStatement(env.DB, "header", stored, JSON.stringify(items), run.created_by),
      ...change.statements,
      // The same row a menu saved in Appearance › Menus writes, attributed to whoever started the import.
      auditStatement(env.DB, { userId: run.created_by, action: "menu_saved", target: "header", outcome: "done" }),
    ]);
  } catch (error) {
    // The owner saved a menu after it was read: theirs stays, and the import's step is done, not failed.
    if (isSettingsConflict(error)) return;
    throw error;
  }
  progress.jobId = change.jobId ?? progress.jobId;
}

async function publishStep(context: RunContext): Promise<ImportStep> {
  const { env, run, progress } = context;
  await holdPublishingStatement(env.DB, run.id).run();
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
  // Try again publishes nothing new: its rewrite step republished what was already live.
  const { results: items } = progress.retry
    ? { results: [] }
    : await env.DB.prepare("SELECT seq, entry_id, saved_version FROM import_items WHERE import_id = ? AND live = 1 AND published = 0 AND added = 1 ORDER BY seq LIMIT ?").bind(run.id, IMPORT_LIMITS.publishPerTask).all<{ seq: number; entry_id: string; saved_version: number | null }>();
  for (const item of items) {
    const entry = await getEntry(env.DB, item.entry_id);
    // Already live (an earlier try published it and stopped before marking it, or someone published it) or
    // scheduled by someone since: either way it has a publication and is left as it is. A schedule set after this read changes the
    // version, so publishNow's version check refuses instead.
    // One that was published or scheduled before and is not any more was taken off since: that stands, too. This is
    // read after the entry, so a publication made and taken back in between makes the version stale.
    const hadPublication = entry ? await env.DB.prepare("SELECT 1 FROM entry_publications WHERE entry_id = ? LIMIT 1").bind(entry.id).first() : null;
    const outcome = entry && !hadPublication ? await publishNow(env.DB, entry, entry.version, await actorFor(env.DB, run, entry), null, unchangedSince(entry, item.saved_version)) : null;
    if (outcome?.ok) progress.jobId = outcome.jobId ?? progress.jobId;
    // An entry someone has since deleted, edited or taken off is left as it is: done, but not live.
    const isLive = outcome?.ok || entry?.status === "published";
    await env.DB.prepare("UPDATE import_items SET published = ? WHERE import_id = ? AND seq = ?").bind(isLive ? ITEM_LIVE : ITEM_LEFT_ALONE, run.id, item.seq).run();
  }
  if (items.length > 0) return "publish";
  // The menu comes last, once every item that goes live has, so it links only to published entries.
  if (!progress.menuPublished && !progress.retry) {
    await publishMenu(context);
    progress.menuPublished = true;
    return "publish";
  }
  return "finished";
}

const STEP_RUNNERS: Record<(typeof IMPORT_STEPS)[number], (context: RunContext) => Promise<ImportStep>> = {
  items: itemsStep,
  comments: commentsStep,
  images: imagesStep,
  redirects: redirectsStep,
  publish: publishStep,
};

/** True once finish() ended the run: a runner whose lease went to another one ends nothing and changes nothing. */
const ENDED_SQL = "EXISTS (SELECT 1 FROM imports WHERE id = ? AND step = 'finished')";

/**
 * Takes away the redirects of a run that ended before it published them. The site never answers them, so
 * Settings › Reading would list redirects that do nothing, and importing the file again would find their
 * addresses taken. The import's own list keeps them for its Done screen.
 */
function dropUnpublishedRedirects(db: D1Database, id: string): D1PreparedStatement[] {
  const unpublished = `SELECT r.from_path FROM import_redirects r WHERE r.import_id = ? AND r.state = 'added' AND NOT ${REDIRECT_RECORDED_SQL}`;
  return [
    db.prepare(`DELETE FROM redirects WHERE source = 'import' AND from_path IN (${unpublished}) AND ${ENDED_SQL}`).bind(id, id),
    db.prepare(`DELETE FROM path_owners WHERE owner_kind = 'redirect' AND path IN (${unpublished}) AND NOT EXISTS (SELECT 1 FROM redirects WHERE from_path = path_owners.path) AND ${ENDED_SQL}`).bind(id, id),
  ];
}

/**
 * Ends the run. The Publisher's hold and any unused section claims go in the same batch as the status,
 * and the job is sent after it, so everything the import recorded goes live together, in one build.
 */
async function finish(env: Env, id: string, leaseId: string, status: "done" | "stopped" | "failed", progress: ImportProgress, error: string | null = null): Promise<void> {
  const now = nowIso();
  const db = env.DB;
  const [ended] = await db.batch([
    db.prepare("UPDATE imports SET status = ?, step = 'finished', progress_json = ?, error = ?, finished_at = ?, updated_at = ?, lease_id = NULL, lease_until = NULL WHERE id = ? AND lease_id = ?").bind(status, JSON.stringify(progress), error, now, now, id, leaseId),
    db.prepare(RELEASE_HOLD_SQL).bind(id, id),
    db.prepare(`DELETE FROM path_owners WHERE owner_kind = 'section' AND owner_id = ? AND ${ENDED_SQL}`).bind(sectionClaimOwner(id), id),
    // Try again leaves redirects alone: those of the first run were settled when it ended.
    ...(status !== "done" && !progress.retry ? dropUnpublishedRedirects(db, id) : []),
  ]);
  if (!ended?.meta.changes) return;
  await sendJob(env, progress.jobId);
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
    // What the failed unit counted is dropped with it: the next message does the unit again and counts it then.
    const kept = { ...(JSON.parse(run.progress_json) as ImportProgress), failures: progress.failures + 1 };
    console.error(JSON.stringify({ event: "import_task_failed", importId, step: run.step, failures: kept.failures, error: error instanceof Error ? error.message : "unknown" }));
    if (kept.failures >= MAX_FAILURES) return finish(env, importId, leaseId, "failed", kept, "The import stopped after repeated errors. What was imported is kept.");
    await env.DB.prepare("UPDATE imports SET progress_json = ?, lease_id = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND lease_id = ?").bind(JSON.stringify(kept), nowIso(), importId, leaseId).run();
    return queueImport(env, importId, RETRY_DELAY_SECONDS);
  }
  if (next === "finished") return finish(env, importId, leaseId, "done", progress);
  if (next !== run.step) progress.stepStartedAt = nowIso();
  progress.failures = 0;
  await env.DB.prepare("UPDATE imports SET step = ?, progress_json = ?, lease_id = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND lease_id = ?").bind(next, JSON.stringify(progress), nowIso(), importId, leaseId).run();
  await queueImport(env, importId);
}

/** True when a new section may not take `path`: a reserved or generated address, the privacy page, or an existing section. */
function isTakenSectionPath(path: string, adminPath: string, sectionPaths: readonly string[]): boolean {
  return isReservedPath(path, adminPath) || path === PRIVACY_PATH || sectionPaths.some((existing) => existing === path);
}

/**
 * The sections a run starts with: each category's chosen section, with new sections given free paths.
 * A path is free when no section, entry, redirect or other owner in path_owners has it, it is not
 * reserved, and it is not the privacy page. Start import then claims each new path in path_owners.
 */
export async function resolveSections(db: D1Database, adminPath: string, choices: ImportChoices): Promise<{ sectionPaths: Record<string, string>; newSections: ImportProgress["newSections"] }> {
  const sections = (await readSettings(db, "reading")).sections;
  const newSections: ImportProgress["newSections"] = [];
  const sectionPaths: Record<string, string> = {};
  for (const [category, choice] of Object.entries(choices.sections)) {
    if (!choice.startsWith(NEW_SECTION)) {
      setOwn(sectionPaths, category, choice);
      continue;
    }
    const name = choice.slice(NEW_SECTION.length);
    const already = newSections.find((section) => section.name === name);
    if (already) {
      setOwn(sectionPaths, category, already.path);
      continue;
    }
    // The same base path newSectionPath starts from, so every candidate it tries is in this set.
    const owned = new Set((await db.prepare(`SELECT path FROM path_owners WHERE path = ?1 OR ${startsWithSql("path", "?1 || '-'")}`).bind(sectionBasePath(name)).all<{ path: string }>()).results.map((row) => row.path));
    const taken = (candidate: string) => owned.has(candidate) || isTakenSectionPath(candidate, adminPath, sections.map((section) => section.path)) || newSections.some((section) => section.path === candidate);
    const path = newSectionPath(name, taken);
    newSections.push({ name, path });
    setOwn(sectionPaths, category, path);
  }
  return { sectionPaths, newSections };
}

/** Statements that claim the new sections' paths for the import, while it runs. */
export const claimSectionStatements = (db: D1Database, importId: string, newSections: ImportProgress["newSections"]): D1PreparedStatement[] =>
  newSections.map((section) => db.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) SELECT ?, 'exact', 'section', ? WHERE EXISTS (SELECT 1 FROM imports WHERE id = ? AND status = 'running') ON CONFLICT (path) DO NOTHING").bind(section.path, sectionClaimOwner(importId), importId));

/**
 * Queues every running import that no message is working on and that has not moved for a while: its
 * queue message was lost or its send failed. Run by the cron, so an import never waits for someone to
 * open its progress screen.
 */
export async function redispatchStalledImports(env: Env, now = Date.now()): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id FROM imports WHERE status IN ('running', 'stopping') AND (lease_until IS NULL OR lease_until < ?) AND updated_at < ?")
    .bind(new Date(now).toISOString(), new Date(now - STALLED_AFTER_MS).toISOString())
    .all<{ id: string }>();
  for (const { id } of results) await queueImport(env, id);
  return results.length;
}
