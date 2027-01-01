// Entries' working copies: posts, notes, pages and projects. A save is one D1 batch whose first statement
// updates the entry only if its version still matches and stamps a new random save id; every later
// statement runs only where the entry carries that save id, so a stale save changes no row at all.

import { DAY_MS, ENTRY_LIMITS, KEEP, MEDIA_LIMITS, NOTE_LIMITS, NOTES_PATH } from "../config";
import { randomId } from "../lib/crypto";
import { slugHolders, type SlugHolders, type TermKind, termSlug } from "../lib/term-slugs";
import { placeholderSlug } from "../lib/paths";
import { isoBefore, nowIso } from "../lib/time";
import { readBody } from "./body";
import { noteText } from "./note";
import { moveClaimStatements, releaseWorkingStatements } from "./paths";
import type { Guard } from "../publisher/ops";

export type EntryType = "post" | "note" | "page" | "project";

/** Notes live under /notes; posts, pages and projects share the flat space at the top of the site. */
export const entryPath = (type: EntryType, slug: string): string => (type === "note" ? `${NOTES_PATH}/${slug}` : `/${slug}`);

const SHORT_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A note's short id: random lowercase letters and digits, such as k3f9a2. */
export function shortId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(NOTE_LIMITS.shortIdChars));
  // 256 is not a multiple of 36, so the first few letters come up slightly more often; an address
  // needs to be unlikely to repeat, not uniform.
  return Array.from(bytes, (byte) => SHORT_ID_ALPHABET[byte % SHORT_ID_ALPHABET.length]).join("");
}

export interface WorkingCopy {
  title: string;
  subtitle: string;
  body_json: string;
  excerpt: string;
  cover_media_id: string | null;
  seo_title: string;
  seo_description: string;
  preview_title: string;
  preview_description: string;
  fields_json: string;
  slug: string;
  section: string | null;
  pinned: number;
}

export interface EntryRow extends WorkingCopy {
  /** A project's place in the list. Only src/content/project-order.ts and Make live move it, so a save of the text never does. */
  menu_order: number;
  id: string;
  type: EntryType;
  public_path: string;
  status: "draft" | "scheduled" | "published";
  published_publication_id: string | null;
  published_at: string | null;
  scheduled_publication_id: string | null;
  scheduled_for: string | null;
  schedule_revision: number;
  version: number;
  save_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export const WORKING_FIELDS = ["title", "subtitle", "body_json", "excerpt", "cover_media_id", "seo_title", "seo_description", "preview_title", "preview_description", "fields_json", "slug", "section", "pinned"] as const;

export const getEntry = (db: D1Database, id: string): Promise<EntryRow | null> =>
  db.prepare("SELECT * FROM entries WHERE id = ? AND deleted_at IS NULL").bind(id).first<EntryRow>();

/** A post's labels: up to 5 tags and at most one category, as in WordPress. */
export interface EntryLabels {
  tags: string[];
  category: string | null;
}

export async function entryLabels(db: D1Database, entryId: string): Promise<EntryLabels> {
  const { results } = await db.prepare("SELECT t.kind, t.name FROM entry_terms et JOIN terms t ON t.id = et.term_id WHERE et.entry_id = ? ORDER BY t.name").bind(entryId).all<{ kind: string; name: string }>();
  return { tags: results.filter((row) => row.kind === "tag").map((row) => row.name), category: results.find((row) => row.kind === "category")?.name ?? null };
}

/** Tries before a new note gives up on finding a free short id; with 36^6 ids a clash is already rare. */
const SHORT_ID_TRIES = 5;

/**
 * Creates an empty draft with a placeholder address of its own. A note gets its lasting address at
 * once, /notes/<short id>, since a note has no title to make one from and its address never changes.
 */
export async function createDraft(db: D1Database, type: EntryType, userId: string, section: string | null): Promise<string> {
  for (let attempt = 0; attempt < (type === "note" ? SHORT_ID_TRIES : 1); attempt++) {
    const id = randomId();
    const slug = type === "note" ? shortId() : placeholderSlug(id);
    const path = entryPath(type, slug);
    const now = nowIso();
    // The entry is written only if its claim on the path won, so two drafts never share an address.
    await db.batch([
      ...moveClaimStatements(db, id, null, path),
      db
        .prepare("INSERT INTO entries (id, type, public_path, section, slug, menu_order, save_id, created_by, created_at, updated_at, updated_by) SELECT ?, ?, ?, ?, ?, CASE ? WHEN 'project' THEN (SELECT COALESCE(MAX(menu_order) + 1, 0) FROM entries WHERE type = 'project' AND deleted_at IS NULL) ELSE 0 END, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM path_owners WHERE path = ? AND owner_kind = 'entry' AND owner_id = ?)")
        .bind(id, type, path, type === "post" ? section : null, slug, type, randomId(), userId, now, now, userId, path, id),
    ]);
    if (await db.prepare("SELECT 1 FROM entries WHERE id = ?").bind(id).first()) return id;
    await db.batch(releaseWorkingStatements(db, id, path));
  }
  throw new Error("No free note address was found.");
}

/**
 * True for an entry that was opened with New and never saved: nobody wrote anything, so no list or count shows it.
 * Every save raises the version. An import also starts at version 1, with an address of its own. A note is made by
 * its first save. The id's length here is the one in placeholderSlug. `entries` is the table's name in the query.
 */
export const neverSavedSql = (entries = "entries"): string => `(${entries}.version = 1 AND ${entries}.status = 'draft' AND ${entries}.type != 'note' AND ${entries}.slug = 'draft-' || substr(${entries}.id, 1, 8))`;

/** Deletes the entries nobody has saved within KEEP.unusedDraftDays, and frees their addresses. From the cron. */
export async function deleteUnusedDrafts(db: D1Database): Promise<void> {
  const before = isoBefore(KEEP.unusedDraftDays * DAY_MS);
  const unused = `SELECT id FROM entries WHERE ${neverSavedSql()} AND deleted_at IS NULL AND created_at < ?`;
  await db.batch([
    db.prepare(`DELETE FROM path_holds WHERE holder_kind = 'working' AND holder_id IN (${unused})`).bind(before),
    db.prepare(`DELETE FROM path_owners WHERE owner_kind = 'entry' AND owner_id IN (${unused}) AND NOT EXISTS (SELECT 1 FROM path_holds h WHERE h.path = path_owners.path)`).bind(before),
    db.prepare(`DELETE FROM entries WHERE id IN (${unused})`).bind(before),
  ]);
}

/** A project's icon lives in its fields, so it counts as a use of that file like a cover does. */
export function projectIconId(fieldsJson: string): string | null {
  try {
    const id = (JSON.parse(fieldsJson) as { iconMediaId?: unknown }).iconMediaId;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/** The key of every /media/ address in a body. */
function mediaKeysIn(body: string): string[] {
  const keys = new Set<string>();
  for (const match of body.matchAll(/\/media\/([A-Za-z0-9._\-/]{1,300})/g)) if (match[1]) keys.add(match[1]);
  return [...keys];
}

/** The original's key without its extension when a key names a sized copy, otherwise null. */
function variantStem(key: string): string | null {
  const match = /^(.+)-(\d+)\.webp$/.exec(key);
  return match && (MEDIA_LIMITS.variantWidths as readonly number[]).includes(Number(match[2])) ? match[1]! : null;
}

/** How many notes one statement batch fills; D1 runs a batch as one call. */
const NOTE_TEXT_FILL_BATCH = 50;

/** A stored body's note text, or none when it cannot be read; the note's next save writes it again. */
function storedNoteText(bodyJson: string): string {
  if (!bodyJson.trim()) return "";
  try {
    return noteText(readBody(bodyJson));
  } catch {
    return "";
  }
}

/**
 * Writes note_text for notes that have none yet: those saved before migration 0021 added the column.
 * It uses noteText itself, so the search finds them exactly as it finds a note saved since. A save that
 * lands first wins: it writes the column, and the update here only fills a column that is still NULL.
 * Once every note is filled, the check is a single lookup in a partial index.
 */
export async function fillMissingNoteText(db: D1Database): Promise<void> {
  for (;;) {
    const { results } = await db.prepare("SELECT id, body_json FROM entries WHERE type = 'note' AND note_text IS NULL LIMIT ?").bind(NOTE_TEXT_FILL_BATCH).all<{ id: string; body_json: string }>();
    if (results.length === 0) return;
    await db.batch(results.map((row) => db.prepare("UPDATE entries SET note_text = ? WHERE id = ? AND note_text IS NULL").bind(storedNoteText(row.body_json), row.id)));
  }
}

export interface SaveResult {
  ok: boolean;
  version: number;
}

export interface SaveMeta {
  userId: string;
  ipPrefix: string;
  userAgent: string;
  /** Audit action name: "entry_saved" for edits, "entry_restored" for a revision restore. */
  action: string;
  /**
   * Media ids the save newly points at. The entry update requires each to still be in the library,
   * so a file trashed between the caller's check and this batch makes the save fail instead.
   */
  mediaInLibrary?: readonly string[];
  /**
   * Statements that belong to this save, run in its batch. Each gets the save's guard (SQL that is true only
   * once this save has landed) and the values it binds, so it takes effect exactly when the save does.
   */
  alongside?: (guard: string, guardValues: readonly [string, string]) => D1PreparedStatement[];
}

/**
 * The address visitors reach the entry `e` at. `public_path` is the working copy's: a new one saved there is not
 * the page's until it is published. An entry that is not on the site gets that one.
 */
export const LIVE_PATH_SQL = `COALESCE((SELECT json_extract(live.data_json, '$.path') FROM entry_publications live WHERE live.id = e.published_publication_id), e.public_path)`;

/** A frozen copy of an entry: the one that is live, or the one a schedule holds. */
interface FrozenCopy {
  path: string;
  section: string | null;
  /** When the revision it was made from was saved; null when that is not known any more. */
  savedAt: string | null;
  /** The working copy was saved again after it was made, so it leaves those edits out. */
  editedSince: boolean;
}

/**
 * Every save writes a revision, so a revision newer than a publication means the working copy changed after
 * it. Publishing and saving stamp times from the same clock in one Worker. The entry's own `published_at` is
 * the date readers see, which the author may set, so it says nothing about this.
 */
async function frozenCopy(db: D1Database, entryId: string, publicationId: string | null): Promise<FrozenCopy | null> {
  if (!publicationId) return null;
  const row = await db
    .prepare(
      `SELECT json_extract(p.data_json, '$.path') AS path, json_extract(p.data_json, '$.section') AS section,
         COALESCE(json_extract(p.data_json, '$.saved_at'), (SELECT MAX(r.saved_at) FROM entry_revisions r WHERE r.entry_id = p.entry_id AND r.saved_at <= p.published_at)) AS copy_saved_at,
         EXISTS (SELECT 1 FROM entry_revisions r WHERE r.entry_id = p.entry_id AND r.saved_at > p.published_at) AS edited_since
       FROM entry_publications p WHERE p.id = ? AND p.entry_id = ?`,
    )
    .bind(publicationId, entryId)
    .first<{ path: string; section: string | null; copy_saved_at: string | null; edited_since: number }>();
  return row ? { path: row.path, section: row.section, savedAt: row.copy_saved_at, editedSince: row.edited_since === 1 } : null;
}

/** What the editor is told of the copies visitors see now and after a scheduled time. */
export async function frozenCopies(db: D1Database, entry: EntryRow): Promise<{ liveCopy: FrozenCopy | null; scheduledCopy: FrozenCopy | null }> {
  const [liveCopy, scheduledCopy] = await Promise.all([frozenCopy(db, entry.id, entry.published_publication_id), frozenCopy(db, entry.id, entry.scheduled_publication_id)]);
  return { liveCopy, scheduledCopy };
}

/**
 * Saves a working copy if `expectedVersion` is still current. Returns ok=false when someone else saved
 * first or the new address was taken in the meantime; nothing is written in either case.
 */
export async function saveWorkingCopy(db: D1Database, entry: EntryRow, next: WorkingCopy, labels: EntryLabels, expectedVersion: number, meta: SaveMeta): Promise<SaveResult> {
  const userId = meta.userId;
  const saveId = randomId();
  const now = nowIso();
  const newPath = entryPath(entry.type, next.slug);
  const guard = "EXISTS (SELECT 1 FROM entries WHERE id = ? AND save_id = ?)";
  const pathChanged = newPath !== entry.public_path;
  const mediaIds = meta.mediaInLibrary ?? [];
  const mediaSql = mediaIds.map(() => " AND EXISTS (SELECT 1 FROM media WHERE id = ? AND trashed_at IS NULL)").join("");
  const snapshot = JSON.stringify({ ...pick(next), ...labels });
  const labelSlugs = await labelSlugHolders(db, labels);
  const statements: D1PreparedStatement[] = [
    // Claim the new path first, so the entry update below can require owning it.
    ...(pathChanged ? [db.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'entry', ?) ON CONFLICT (path) DO NOTHING").bind(newPath, entry.id)] : []),
    db
      .prepare(
        `UPDATE entries SET title = ?, subtitle = ?, body_json = ?, note_text = ?, excerpt = ?, cover_media_id = ?, seo_title = ?, seo_description = ?, preview_title = ?, preview_description = ?,
           fields_json = ?, slug = ?, section = ?, pinned = ?, public_path = ?, version = version + 1, save_id = ?, updated_at = ?, updated_by = ?
         WHERE id = ? AND version = ? AND deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM path_owners WHERE path = ? AND owner_kind = 'entry' AND owner_id = ?)${mediaSql}`,
      )
      .bind(next.title, next.subtitle, next.body_json, entry.type === "note" && next.body_json.trim() ? noteText(readBody(next.body_json)) : "", next.excerpt, next.cover_media_id, next.seo_title, next.seo_description, next.preview_title, next.preview_description, next.fields_json, next.slug, next.section, next.pinned, newPath, saveId, now, userId, entry.id, expectedVersion, newPath, entry.id, ...mediaIds),
    ...(pathChanged ? pathMoveStatements(db, entry.id, guard, saveId) : []),
    db.prepare(`INSERT INTO entry_revisions (id, entry_id, version, snapshot_json, saved_by, saved_at) SELECT ?, ?, ?, ?, ?, ? WHERE ${guard}`).bind(randomId(), entry.id, expectedVersion + 1, snapshot, userId, now, entry.id, saveId),
    db.prepare(`DELETE FROM entry_revisions WHERE entry_id = ? AND ${guard} AND id NOT IN (SELECT id FROM entry_revisions WHERE entry_id = ? ORDER BY saved_at DESC, version DESC LIMIT ?)`).bind(entry.id, entry.id, saveId, entry.id, KEEP.revisionsPerEntry),
    ...labelStatements(db, entry.id, labels, labelSlugs, guard, saveId),
    ...mediaRefStatements(db, entry.id, next, guard, saveId),
    db
      .prepare(`INSERT INTO audit_log (id, user_id, action, target, outcome, ip_prefix, user_agent, at) SELECT ?, ?, ?, ?, 'done', ?, ?, ? WHERE ${guard}`)
      .bind(randomId(), userId, meta.action, entry.id, meta.ipPrefix, meta.userAgent, now, entry.id, saveId),
    ...(meta.alongside?.(guard, [entry.id, saveId]) ?? []),
  ];
  // Read the receipt inside the same transaction. Another tab may save the next revision immediately.
  const results = await db.batch<{ version: number }>([...statements,
    db.prepare("SELECT version FROM entries WHERE id = ? AND save_id = ?").bind(entry.id, saveId)]);
  const saved = results.at(-1)?.results[0];
  if (!saved && pathChanged) {
    // The claim insert ran before the guarded update; drop it if this entry did not end up there.
    await db.batch(releaseWorkingStatements(db, entry.id, newPath).slice(1));
  }
  return saved ? { ok: true, version: saved.version } : { ok: false, version: entry.version };
}

function pick(copy: WorkingCopy): WorkingCopy {
  const out = {} as Record<string, unknown>;
  for (const field of WORKING_FIELDS) out[field] = copy[field];
  return out as unknown as WorkingCopy;
}

/**
 * After a save that changed the address: hold the new path, and let go of the old one unless a
 * publication still holds it. Each runs only for the save that won.
 */
function pathMoveStatements(db: D1Database, entryId: string, guard: string, saveId: string): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO path_holds (path, holder_kind, holder_id) SELECT public_path, 'working', id FROM entries WHERE id = ? AND save_id = ? ON CONFLICT DO NOTHING`).bind(entryId, saveId),
    db.prepare(`DELETE FROM path_holds WHERE holder_kind = 'working' AND holder_id = ? AND ${guard} AND path != (SELECT public_path FROM entries WHERE id = ?)`).bind(entryId, entryId, saveId, entryId),
    db
      .prepare(`DELETE FROM path_owners WHERE owner_kind = 'entry' AND owner_id = ? AND ${guard} AND path != (SELECT public_path FROM entries WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM path_holds h WHERE h.path = path_owners.path)`)
      .bind(entryId, entryId, saveId, entryId),
  ];
}

/** The older tags and categories that hold a plain slug one of these labels would take. */
async function labelSlugHolders(db: D1Database, labels: EntryLabels): Promise<Record<TermKind, SlugHolders>> {
  const [tag, category] = await Promise.all([slugHolders(db, "tag", labels.tags), slugHolders(db, "category", labels.category ? [labels.category] : [])]);
  return { tag, category };
}

function labelStatements(db: D1Database, entryId: string, labels: EntryLabels, holders: Record<TermKind, SlugHolders>, guard: string, saveId: string): D1PreparedStatement[] {
  const statements = [db.prepare(`DELETE FROM entry_terms WHERE entry_id = ? AND ${guard}`).bind(entryId, entryId, saveId)];
  const terms: { kind: TermKind; name: string }[] = [...labels.tags.slice(0, ENTRY_LIMITS.tagsPerPost).map((name) => ({ kind: "tag" as const, name })), ...(labels.category ? [{ kind: "category" as const, name: labels.category }] : [])];
  for (const { kind, name } of terms) {
    const slug = termSlug(kind, name, holders[kind]);
    statements.push(
      db.prepare(`INSERT INTO terms (id, kind, slug, name) SELECT ?, ?, ?, ? WHERE ${guard} ON CONFLICT (kind, slug) DO NOTHING`).bind(randomId(), kind, slug, name, entryId, saveId),
      db.prepare(`INSERT INTO entry_terms (entry_id, term_id) SELECT ?, id FROM terms WHERE kind = ? AND slug = ? AND ${guard} ON CONFLICT DO NOTHING`).bind(entryId, kind, slug, entryId, saveId),
    );
  }
  return statements;
}

function mediaRefStatements(db: D1Database, entryId: string, copy: WorkingCopy, guard: string, saveId: string): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM media_refs WHERE ref_kind = 'working' AND ref_id = ? AND ${guard}`).bind(entryId, entryId, saveId),
    ...mediaRefInsertStatements(db, { kind: "working", id: entryId }, copy, { sql: guard, binds: [entryId, saveId] }),
  ];
}

/** The parts of a working copy or a publication that can point at media. */
export type MediaHolder = Pick<WorkingCopy, "body_json" | "fields_json" | "cover_media_id">;

/**
 * Inserts a reference from `ref` to every media file `holder` points at: its cover, a project's icon and
 * every /media/ address in its body and fields. Each statement runs only where `guard` holds, so a caller
 * can put them in the same batch as the write they belong to.
 */
export function mediaRefInsertStatements(db: D1Database, ref: { kind: "working" | "publication"; id: string }, holder: MediaHolder, guard: Guard): D1PreparedStatement[] {
  // A project's gallery lives in its fields, and each of its photos counts as a use like a photo in the body.
  const keys = mediaKeysIn(`${holder.body_json}\n${holder.fields_json}`);
  const statements = [
    // A file in use cannot be trashed, so a trashed one named here was linked after it left Media (an
    // icon in a post's fields, an old address pasted into a body): it gets no reference, which would
    // otherwise keep it out of the purge for good. Every statement below skips trashed files.
    db.prepare(`INSERT INTO media_refs (media_id, ref_kind, ref_id) SELECT id, ?, ? FROM media WHERE id IN (?, ?) AND trashed_at IS NULL AND ${guard.sql} ON CONFLICT DO NOTHING`).bind(ref.kind, ref.id, holder.cover_media_id ?? "", projectIconId(holder.fields_json) ?? "", ...guard.binds),
  ];
  // The keys travel as one JSON value: D1 allows 100 bound values per statement, and a photo essay
  // can link more files than that. Every linked file gets a reference, so none can be trashed.
  // A sized copy (`photo-x-600.webp`) has no row of its own; it counts as a use of its original,
  // whose key is the copy's stem plus any extension, found with an index range from "stem." to "stem/".
  if (keys.length > 0) {
    const stems = keys.map(variantStem).filter((stem): stem is string => stem !== null);
    statements.push(
      db
        .prepare(
          `INSERT INTO media_refs (media_id, ref_kind, ref_id) SELECT id, ?, ? FROM media WHERE trashed_at IS NULL AND (r2_key IN (SELECT value FROM json_each(?)) OR id IN (SELECT m.id FROM json_each(?) s JOIN media m ON m.r2_key > s.value || '.' AND m.r2_key < s.value || '/')) AND ${guard.sql} ON CONFLICT DO NOTHING`,
        )
        .bind(ref.kind, ref.id, JSON.stringify(keys.map((key) => `media/${key}`)), JSON.stringify(stems.map((stem) => `media/${stem}`)), ...guard.binds),
    );
  }
  return statements;
}
