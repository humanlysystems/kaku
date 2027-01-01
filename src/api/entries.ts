// Posts, notes, pages and projects: list, create, read, save (autosave), revisions and
// restore. Publishing is in src/api/publish.ts, the trash in src/api/trash.ts. Each action accepts only the fields the caller's
// role may set (docs/design.md, "Data model").

import { containsSql } from "../db/search";
import type { ApiContext } from "./context";
import { auditFor, requestMeta, requireCapability, requireSession } from "./context";
import { ENTRY_LIMITS, GALLERY_LIMITS, NOTE_LIMITS, POST_FORMATS, PROJECT_LIMITS } from "../config";
import { can } from "../auth/permissions";
import type { Session } from "../auth/sessions";
import { checkSlug } from "../content/paths";
import { checkedBody, GALLERY_LAYOUTS, isGalleryImages, MEDIA_ADDRESS_MAX_CHARS, readBody } from "../content/body";
import { reorderProjects } from "../content/project-order";
import { normalisedText, noteLabel, noteProblem } from "../content/note";
import { createDraft, type EntryRow, type EntryLabels, type EntryType, entryLabels, fillMissingNoteText, frozenCopies, getEntry, LIVE_PATH_SQL, neverSavedSql, projectIconId, saveWorkingCopy, type WorkingCopy } from "../content/entries";
import { trashedStatus } from "../content/trash";
import { readSettings } from "../db/settings";
import { badRequest, conflict, forbidden, json, notFound, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, type Body, int, oneOf, stringList, text } from "../http/validate";
import { safeUrl } from "../lib/html";
import { sendJob } from "../publisher/ops";
import { isValidSlug } from "../lib/paths";
import { nowIso } from "../lib/time";
import { isInLibrary } from "../media/store";

export const ENTRY_TYPES = ["post", "note", "page", "project"] as const satisfies readonly EntryType[];
/** The kinds of entry that take tags; pages have none (docs/design.md, "Data model"). */
const TAGGED_TYPES: readonly EntryType[] = ["post", "note", "project"];
/** The kinds an author writes; pages and projects need the pages_projects capability. */
const AUTHOR_TYPES: readonly EntryType[] = ["post", "note"];
const STATUSES = ["all", "draft", "scheduled", "published"] as const;
/** The Pinned chip of Posts (PostsPinned mockup): a filter beside the statuses, not a status of its own. */
const PINNED_FILTER = "pinned";
/** The Trash chip: the entries every other filter leaves out. */
const TRASH_FILTER = "trash";
const PAGE_SIZE = 20;
/** The row counts an admin list may ask for (docs/design.md, "Admin at /ctrl"); others get PAGE_SIZE. */
const PAGE_SIZES = [10, 25, 50, 100] as const;
export const SAVE_BODY_BYTES = 1_200_000;

/** JSON writes one character as at most six (a control character becomes \u0000), so this bounds a text's stored size. */
const JSON_CHARS_PER_CHARACTER = 6;
/** One gallery photo as JSON: the keys and punctuation of {"src":"","alt":"","caption":""}, and a comma. */
const GALLERY_IMAGE_JSON_OVERHEAD = 33;
/** The "gallery" key and the layout around the photos: "gallery":{"layout":"feature","images":[]}. */
const GALLERY_JSON_OVERHEAD = 64;
/** The longest gallery that passes isGalleryImages, as stored in fields_json. */
const GALLERY_JSON_MAX_CHARS =
  GALLERY_JSON_OVERHEAD + GALLERY_LIMITS.images * (GALLERY_IMAGE_JSON_OVERHEAD + MEDIA_ADDRESS_MAX_CHARS + JSON_CHARS_PER_CHARACTER * (GALLERY_LIMITS.altChars + GALLERY_LIMITS.captionChars));
/** Every field other than a project's gallery: card fields, details and the Publish step's switches. */
const OTHER_FIELDS_JSON_MAX_CHARS = 20_000;
/** fields_json's limit: the other fields' room plus the largest gallery, so any valid gallery saves. */
export const FIELDS_JSON_MAX_CHARS = OTHER_FIELDS_JSON_MAX_CHARS + GALLERY_JSON_MAX_CHARS;

/** Throws unless the session may work on entries of this type at all. */
export function assertTypeAllowed(session: Session, type: EntryType): void {
  if (!AUTHOR_TYPES.includes(type) && !can(session.user.role, "pages_projects")) throw forbidden();
}

/** Throws unless the session may change this entry: its own post, or anyone's with edit_others. */
export function assertMayEdit(session: Session, entry: EntryRow): void {
  assertTypeAllowed(session, entry.type);
  if (entry.created_by !== session.user.id && !can(session.user.role, "edit_others")) throw forbidden();
}

async function loadEditable(context: ApiContext, id: string | undefined): Promise<{ session: Session; entry: EntryRow }> {
  const session = requireCapability(context, "write_own");
  const entry = id ? await getEntry(context.env.DB, id) : null;
  if (!entry) throw notFound();
  assertMayEdit(session, entry);
  return { session, entry };
}

/**
 * A search finds an entry by the address its row shows, and by a newer one that is saved and not published. The
 * slash every address starts with is left out. A note's address is only its own id, so notes compare the slug.
 */
const ADDRESS_MATCHES_SQL = `${containsSql("e.slug")} OR ${containsSql(`substr(${LIVE_PATH_SQL}, 2)`)}`;

async function listEntries(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const params = context.url.searchParams;
  const type = (ENTRY_TYPES as readonly string[]).includes(params.get("type") ?? "") ? (params.get("type") as EntryType) : "post";
  assertTypeAllowed(session, type);
  const pinnedOnly = AUTHOR_TYPES.includes(type) && params.get("status") === PINNED_FILTER;
  const status = (STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as (typeof STATUSES)[number]) : "all";
  const query = (params.get("q") ?? "").trim().slice(0, 100);
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
  const requestedSize = Number.parseInt(params.get("perPage") ?? "", 10);
  const pageSize = (PAGE_SIZES as readonly number[]).includes(requestedSize) ? requestedSize : PAGE_SIZE;
  const inTrash = params.get("status") === TRASH_FILTER;
  const conditions = ["e.type = ?", `e.deleted_at IS ${inTrash ? "NOT NULL" : "NULL"}`, `NOT ${neverSavedSql("e")}`];
  const bindings: unknown[] = [type];
  // Changes to a live post can wait for a time as well: that post is under Published and under Scheduled.
  if (status === "scheduled") conditions.push("e.scheduled_publication_id IS NOT NULL");
  else if (status !== "all") conditions.push("e.status = ?"), bindings.push(status);
  if (pinnedOnly) conditions.push("e.pinned = 1");
  const category = (params.get("category") ?? "").slice(0, 60);
  if (category) conditions.push("EXISTS (SELECT 1 FROM entry_terms et JOIN terms t ON t.id = et.term_id WHERE et.entry_id = e.id AND t.kind = 'category' AND t.slug = ?)"), bindings.push(category);
  const section = (params.get("section") ?? "").slice(0, 120);
  if (section) conditions.push("e.section = ?"), bindings.push(section);
  // A note has no title, so its search looks in its plain text (note_text, written on each save from
  // noteText), where a phrase is whole across bold and links and the document's own words are absent.
  if (query && type === "note") await fillMissingNoteText(context.env.DB);
  if (query && type === "note") conditions.push(`(${containsSql("e.note_text")} OR ${containsSql("e.slug")})`), bindings.push(normalisedText(query), query);
  else if (query) conditions.push(`(${containsSql("e.title")} OR ${ADDRESS_MATCHES_SQL})`), bindings.push(query, ...Array<string>(2).fill(query.replace(/^\/+/, "") || query));
  // Authors see only their own entries.
  if (!can(session.user.role, "edit_others")) conditions.push("e.created_by = ?"), bindings.push(session.user.id);
  const where = conditions.join(" AND ");
  const ownOnly = can(session.user.role, "edit_others") ? "" : "AND e.created_by = ?2";
  // Notes list drafts first, then the rest newest first (Notes mockup); a pinned note keeps its place by date here.
  // By the date each row shows: an entry taken off the site keeps its publication date for when it is published again.
  // Under Scheduled all of them go by the time they wait for, live ones too.
  const shownDate = status === "scheduled" ? "e.scheduled_for" : "COALESCE(CASE e.status WHEN 'published' THEN e.published_at WHEN 'scheduled' THEN e.scheduled_for END, e.updated_at)";
  const order = inTrash ? "e.deleted_at DESC, e.id" : type === "post" ? `${shownDate} DESC` : type === "note" ? `e.status = 'draft' DESC, ${shownDate} DESC` : "e.menu_order, e.title";
  const asOf = nowIso();
  const [rows, total, counts] = await context.env.DB.batch<Record<string, unknown>>([
    context.env.DB.prepare(
      `SELECT e.id, e.type, e.title, e.slug, e.public_path, ${LIVE_PATH_SQL} AS live_path, e.section, e.status, e.pinned, e.menu_order, e.published_at, e.scheduled_for, e.updated_at, e.deleted_at, e.trashed_from, e.fields_json, e.version, u.name AS author,
         (SELECT '/' || m.r2_key FROM media m WHERE m.id = json_extract(e.fields_json, '$.iconMediaId') AND m.trashed_at IS NULL) AS icon_url,
         (SELECT t.name FROM entry_terms et JOIN terms t ON t.id = et.term_id WHERE et.entry_id = e.id AND t.kind = 'category') AS category,
         (SELECT json_group_array(name) FROM (SELECT t.name FROM entry_terms et JOIN terms t ON t.id = et.term_id WHERE et.entry_id = e.id AND t.kind = 'tag' ORDER BY t.name)) AS tags_json,
         CASE WHEN e.type = 'note' THEN e.body_json ELSE '' END AS note_body
       FROM entries e LEFT JOIN users u ON u.id = e.created_by WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).bind(...bindings, pageSize, (page - 1) * pageSize),
    context.env.DB.prepare(`SELECT COUNT(*) AS n FROM entries e WHERE ${where}`).bind(...bindings),
    // Pinned and scheduled overlap the other statuses, so All is a count of its own.
    context.env.DB.prepare(
      `SELECT status, COUNT(*) AS n FROM entries e WHERE e.type = ?1 AND e.status <> 'scheduled' AND e.deleted_at IS NULL AND NOT ${neverSavedSql("e")} ${ownOnly} GROUP BY status
       UNION ALL SELECT 'all', COUNT(*) FROM entries e WHERE e.type = ?1 AND e.deleted_at IS NULL AND NOT ${neverSavedSql("e")} ${ownOnly}
       UNION ALL SELECT 'scheduled', COUNT(*) FROM entries e WHERE e.type = ?1 AND e.scheduled_publication_id IS NOT NULL AND e.deleted_at IS NULL ${ownOnly}
       UNION ALL SELECT 'pinned', COUNT(*) FROM entries e WHERE e.type = ?1 AND e.type IN ('post', 'note') AND e.pinned = 1 AND e.deleted_at IS NULL ${ownOnly}
       UNION ALL SELECT 'trash', COUNT(*) FROM entries e WHERE e.type = ?1 AND e.deleted_at IS NOT NULL ${ownOnly}`,
    ).bind(
      ...(can(session.user.role, "edit_others") ? [type] : [type, session.user.id]),
    ),
  ]);
  return json({ entries: (rows?.results ?? []).map(listedEntry), total: Number(total?.results[0]?.n ?? 0), page, pageSize, asOf, counts: Object.fromEntries((counts?.results ?? []).map((row) => [row.status, row.n])) });
}

/** A list row as the admin reads it: tags as a list, and a note's text as one line in place of a title. */
function listedEntry({ tags_json, note_body, trashed_from, ...row }: Record<string, unknown>): Record<string, unknown> {
  const tags = JSON.parse(String(tags_json ?? "[]")) as string[];
  return { ...row, tags, ...(row.deleted_at ? { was: trashedStatus(trashed_from as string | null) } : {}), ...(row.type === "note" ? { label: note_body ? noteLabel(readBody(String(note_body))) : "" } : {}) };
}

async function createEntry(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const body = asBody(await readJson(context.request, 4_000));
  const type = oneOf(body, "type", ENTRY_TYPES, "post");
  assertTypeAllowed(session, type);
  const sections = (await readSettings(context.env.DB, "reading")).sections;
  const section = type === "post" ? (sections.find((candidate) => candidate.type === "post")?.path ?? null) : null;
  const id = await createDraft(context.env.DB, type, session.user.id, section);
  await auditFor(context, { action: "entry_created", target: id, outcome: "done" }).run();
  // The writer can open the empty document without a second HTTP round trip.
  if (new URL(context.request.url).searchParams.get("open") === "1") {
    const entry = await getEntry(context.env.DB, id);
    return json({ id, entry, tags: [], category: null, revisionCount: 0 }, 201);
  }
  return json({ id }, 201);
}

async function readEntry(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { entry } = await loadEditable(context, params.id);
  const revisions = await context.env.DB.prepare("SELECT COUNT(*) AS n FROM entry_revisions WHERE entry_id = ?").bind(entry.id).first<{ n: number }>();
  return json({ entry, ...(await entryLabels(context.env.DB, entry.id)), ...(await frozenCopies(context.env.DB, entry)), revisionCount: revisions?.n ?? 0 });
}

const postSectionPaths = async (db: D1Database): Promise<string[]> => (await readSettings(db, "reading")).sections.filter((item) => item.type === "post").map((item) => item.path);

function postSection(body: Body, allowed: string[]): string {
  const section = text(body, "section", { max: 120 });
  if (!allowed.includes(section)) throw badRequest("Pick one of the site's post sections.", { field: "section" });
  return section;
}

/** A project's links go onto public pages, so each address must be one a page may link to. */
function checkProjectLinks(fields: Body): void {
  if (fields.links === undefined) return;
  if (!Array.isArray(fields.links)) throw badRequest("links must be a list.", { field: "links" });
  for (const link of fields.links) {
    const url = asBody(link).url;
    if (typeof url !== "string" || !safeUrl(url)) throw badRequest(`${String(url)} is not an address a project can link to.`, { field: "links" });
  }
}

/** A project's details and photos (ProjectEditorPortfolio mockup) reach its public page, so each is checked here. */
function checkProjectDetails(fields: Body): void {
  if (fields.year !== undefined && fields.year !== "" && !(typeof fields.year === "string" && /^\d{4}$/.test(fields.year))) throw badRequest("Write the year as four digits, such as 2026.", { field: "year" });
  if (fields.kind !== undefined) text(fields, "kind", { max: PROJECT_LIMITS.kindChars, optional: true });
  if (fields.client !== undefined) text(fields, "client", { max: PROJECT_LIMITS.clientChars, optional: true });
  if (fields.role !== undefined) text(fields, "role", { max: PROJECT_LIMITS.roleChars, optional: true });
  if (fields.gallery === undefined || fields.gallery === null) return;
  const gallery = asBody(fields.gallery);
  oneOf(gallery, "layout", GALLERY_LAYOUTS);
  try {
    isGalleryImages(gallery.images);
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : "The photos are not a gallery.", { field: "gallery" });
  }
}

/** The Publish step's cover caption, share and contents list switches reach the public page, so each is checked here. */
function checkPublishFields(fields: Body): void {
  if (fields.format !== undefined) oneOf(fields, "format", POST_FORMATS);
  if (fields.coverCaption !== undefined) text(fields, "coverCaption", { max: ENTRY_LIMITS.coverCaptionChars, optional: true });
  if (fields.share !== undefined && typeof fields.share !== "boolean") throw badRequest("share must be true or false.", { field: "share" });
  if (fields.contents !== undefined && typeof fields.contents !== "boolean") throw badRequest("contents must be true or false.", { field: "contents" });
}

/** The body from the request, refused unless it is a document the editor could have written. */
function entryBody(body: Body): string {
  const sent = text(body, "body_json", { max: ENTRY_LIMITS.bodyChars, optional: true, trim: false });
  try {
    return checkedBody(sent);
  } catch {
    // Every failure here is a malformed document, which only a client other than the editor sends.
    throw badRequest("The text is not in the editor's format.", { field: "body_json" });
  }
}

/** A note's body: a body document that holds only what a note may, in at most NOTE_LIMITS.chars characters. */
function noteBody(body: Body): string {
  const stored = entryBody(body);
  if (stored === "") return stored;
  const problem = noteProblem(readBody(stored));
  if (problem) throw badRequest(problem, { field: "body_json", limit: NOTE_LIMITS.chars });
  return stored;
}

/** Builds the next working copy from the request: fields the role may not set keep their stored value. */
function nextWorkingCopy(session: Session, entry: EntryRow, body: Body, postSections: string[]): WorkingCopy {
  if (entry.type === "project" && body.fields !== undefined) checkProjectLinks(asBody(body.fields));
  if (entry.type === "project" && body.fields !== undefined) checkProjectDetails(asBody(body.fields));
  if (body.fields !== undefined) checkPublishFields(asBody(body.fields));
  const fields = body.fields === undefined ? entry.fields_json : JSON.stringify(asBody(body.fields));
  if (fields.length > FIELDS_JSON_MAX_CHARS) throw badRequest("fields is too large.", { field: "fields" });
  // A note keeps the short id it was made with, and has no title (docs/design.md, "Notes").
  const slug = body.slug === undefined || entry.type === "note" ? entry.slug : text(body, "slug", { max: ENTRY_LIMITS.slugChars, min: 1 }).toLowerCase();
  if (!isValidSlug(slug)) throw badRequest("Use lowercase letters, digits and single hyphens in the address.", { field: "slug" });
  const optionalText = (field: keyof WorkingCopy, max: number): string =>
    body[field] === undefined ? (entry[field] as string) : text(body, field, { max, optional: true });
  const editorOnly = can(session.user.role, "edit_others");
  return {
    title: entry.type === "note" ? "" : optionalText("title", ENTRY_LIMITS.titleChars),
    // A note is its text alone: no subtitle and no cover (docs/design.md, "Notes").
    subtitle: entry.type === "note" ? "" : optionalText("subtitle", ENTRY_LIMITS.titleChars),
    body_json: body.body_json === undefined ? entry.body_json : entry.type === "note" ? noteBody(body) : entryBody(body),
    excerpt: optionalText("excerpt", ENTRY_LIMITS.excerptChars),
    cover_media_id: entry.type === "note" ? null : body.cover_media_id === undefined ? entry.cover_media_id : body.cover_media_id === null ? null : text(body, "cover_media_id", { max: 64 }),
    seo_title: optionalText("seo_title", ENTRY_LIMITS.seoTitleChars),
    seo_description: optionalText("seo_description", ENTRY_LIMITS.seoDescriptionChars),
    preview_title: optionalText("preview_title", ENTRY_LIMITS.seoTitleChars),
    preview_description: optionalText("preview_description", ENTRY_LIMITS.seoDescriptionChars),
    fields_json: fields,
    slug,
    section: entry.type === "post" && body.section !== undefined ? postSection(body, postSections) : entry.section,
    // An author cannot pin a post.
    pinned: editorOnly && body.pinned !== undefined ? (body.pinned === true ? 1 : 0) : entry.pinned,
  };
}

/** Tags and category from the request; either one left out keeps its stored value. Posts, notes and projects take tags; only posts have a category. */
async function nextLabels(db: D1Database, entry: EntryRow, body: Body): Promise<EntryLabels> {
  if (!TAGGED_TYPES.includes(entry.type)) return { tags: [], category: null };
  const current = body.tags === undefined || (entry.type === "post" && body.category === undefined)
    ? await entryLabels(db, entry.id) : { tags: [], category: null };
  const tags = body.tags === undefined ? current.tags : stringList(body, "tags", { maxItems: ENTRY_LIMITS.tagsPerPost, maxLength: 60 }).map((tag) => tag.trim()).filter(Boolean);
  if (entry.type !== "post") return { tags, category: null };
  const category = body.category === undefined ? current.category : body.category === null ? null : text(body, "category", { max: 60, optional: true }) || null;
  return { tags, category };
}

async function listTerms(context: ApiContext): Promise<Response> {
  requireCapability(context, "write_own");
  const kind = context.url.searchParams.get("kind") === "tag" ? "tag" : "category";
  const { results } = await context.env.DB.prepare("SELECT t.id, t.name, t.slug, (SELECT COUNT(*) FROM entry_terms et WHERE et.term_id = t.id) AS uses FROM terms t WHERE t.kind = ? ORDER BY t.name LIMIT 500").bind(kind).all();
  return json({ terms: results });
}

/** Kinds used on projects before, most used first, for the Kind field's suggestions. */
async function projectKinds(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  assertTypeAllowed(session, "project");
  const { results } = await context.env.DB.prepare(
    "SELECT kind FROM (SELECT trim(json_extract(fields_json, '$.kind')) AS kind FROM entries WHERE type = 'project' AND deleted_at IS NULL) WHERE kind IS NOT NULL AND kind != '' GROUP BY kind ORDER BY COUNT(*) DESC, kind LIMIT ?",
  )
    .bind(PROJECT_LIMITS.kindSuggestions)
    .all<{ kind: string }>();
  return json({ kinds: results.map((row) => row.kind) });
}

async function saveEntry(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { session, entry } = await loadEditable(context, params.id);
  const body = asBody(await readJson(context.request, SAVE_BODY_BYTES));
  const [postSections, labels] = await Promise.all([postSectionPaths(context.env.DB), nextLabels(context.env.DB, entry, body)]);
  const expectedVersion = int(body, "version", { min: 1, max: Number.MAX_SAFE_INTEGER }) ?? 0;
  const next = nextWorkingCopy(session, entry, body, postSections);
  if (next.slug !== entry.slug) {
    const check = await checkSlug(context.env.DB, next.slug, entry.id, context.adminPath);
    if (!check.ok) throw conflict(check.reason, { field: "slug", suggestion: check.suggestion });
  }
  const pictures = picturesToCheck(entry, next);
  await refuseMissingPictures(context.env.DB, pictures);
  const result = await saveWorkingCopy(context.env.DB, entry, next, labels, expectedVersion, { userId: session.user.id, ...requestMeta(context), action: "entry_saved", mediaInLibrary: pictures.map((picture) => picture.id) });
  if (!result.ok) {
    // The batch also fails when a picked file was trashed after the check above.
    await refuseMissingPictures(context.env.DB, pictures);
    const current = await getEntry(context.env.DB, entry.id);
    throw conflict("Someone saved a newer version.", { code: "stale_version", version: current?.version, updatedBy: current?.updated_by, updatedAt: current?.updated_at });
  }
  return json({ version: result.version, updatedAt: new Date().toISOString() });
}

async function listRevisions(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { entry } = await loadEditable(context, params.id);
  const { results } = await context.env.DB.prepare(
    "SELECT r.id, r.version, r.saved_at, u.name AS saved_by_name, length(r.snapshot_json) AS size FROM entry_revisions r LEFT JOIN users u ON u.id = r.saved_by WHERE r.entry_id = ? ORDER BY r.saved_at DESC, r.version DESC",
  )
    .bind(entry.id)
    .all();
  return json({ revisions: results });
}

async function readRevision(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { entry } = await loadEditable(context, params.id);
  const row = await context.env.DB.prepare("SELECT id, version, snapshot_json, saved_at FROM entry_revisions WHERE id = ? AND entry_id = ?").bind(params.revisionId, entry.id).first<{ snapshot_json: string }>();
  if (!row) throw notFound();
  return json({ revision: { ...row, snapshot_json: undefined, snapshot: JSON.parse(row.snapshot_json) as unknown } });
}

interface PictureCheck {
  id: string;
  message: string;
  field: string;
}

/**
 * The files a save must find in Media: the cover on every save, and a project icon only when it
 * changes, as profile photos are, so an icon trashed later does not block other edits.
 */
function picturesToCheck(entry: EntryRow, next: WorkingCopy): PictureCheck[] {
  const checks: PictureCheck[] = [];
  if (next.cover_media_id) checks.push({ id: next.cover_media_id, message: "That cover image is not in Media.", field: "cover_media_id" });
  const icon = entry.type === "project" ? projectIconId(next.fields_json) : null;
  if (icon && icon !== projectIconId(entry.fields_json)) checks.push({ id: icon, message: "That icon is not in Media.", field: "iconMediaId" });
  return checks;
}

async function refuseMissingPictures(db: D1Database, checks: readonly PictureCheck[]): Promise<void> {
  for (const check of checks) if (!(await isInLibrary(db, check.id))) throw badRequest(check.message, { field: check.field });
}

/**
 * A restored revision may name a cover or icon that has since left Media. The restore keeps the
 * entry's current one instead, as it keeps the current address when the old one is taken.
 */
async function keepCurrentPicturesIfGone(db: D1Database, entry: EntryRow, next: WorkingCopy): Promise<void> {
  if (next.cover_media_id && next.cover_media_id !== entry.cover_media_id && !(await isInLibrary(db, next.cover_media_id))) next.cover_media_id = entry.cover_media_id;
  const icon = entry.type === "project" ? projectIconId(next.fields_json) : null;
  const currentIcon = projectIconId(entry.fields_json);
  if (icon && icon !== currentIcon && !(await isInLibrary(db, icon))) next.fields_json = JSON.stringify({ ...(JSON.parse(next.fields_json) as Record<string, unknown>), iconMediaId: currentIcon });
}

async function restoreRevision(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { session, entry } = await loadEditable(context, params.id);
  const body = asBody(await readJson(context.request, 2_000));
  const expectedVersion = int(body, "version", { min: 1, max: Number.MAX_SAFE_INTEGER }) ?? 0;
  const row = await context.env.DB.prepare("SELECT snapshot_json FROM entry_revisions WHERE id = ? AND entry_id = ?").bind(params.revisionId, entry.id).first<{ snapshot_json: string }>();
  if (!row) throw notFound();
  const snapshot = asBody(JSON.parse(row.snapshot_json));
  // A restore goes through the same field rules and checks as a save, so an old snapshot cannot
  // bring back a value the caller may not set.
  // Snapshots keep `pinned` as the stored 0 or 1, while the request rules take a boolean.
  const pinned = snapshot.pinned === undefined ? undefined : snapshot.pinned === true || snapshot.pinned === 1;
  const next = nextWorkingCopy(session, entry, { ...snapshot, pinned, section: undefined, fields: snapshot.fields_json === undefined ? undefined : JSON.parse(String(snapshot.fields_json)) }, []);
  if (next.slug !== entry.slug && !(await checkSlug(context.env.DB, next.slug, entry.id, context.adminPath)).ok) next.slug = entry.slug;
  await keepCurrentPicturesIfGone(context.env.DB, entry, next);
  const labels: EntryLabels = {
    tags: TAGGED_TYPES.includes(entry.type) && Array.isArray(snapshot.tags) ? (snapshot.tags as unknown[]).filter((tag): tag is string => typeof tag === "string").slice(0, ENTRY_LIMITS.tagsPerPost) : [],
    category: entry.type === "post" && typeof snapshot.category === "string" ? snapshot.category.slice(0, 60) : null,
  };
  const pictures = picturesToCheck(entry, next);
  const result = await saveWorkingCopy(context.env.DB, entry, next, labels, expectedVersion, { userId: session.user.id, ...requestMeta(context), action: "entry_restored", mediaInLibrary: pictures.map((picture) => picture.id) });
  if (!result.ok) {
    // The batch also fails when a picked file was trashed after the check above.
    await refuseMissingPictures(context.env.DB, pictures);
    throw conflict("Someone saved a newer version.", { code: "stale_version" });
  }
  return json({ version: result.version });
}

async function slugCheck(context: ApiContext): Promise<Response> {
  requireSession(context);
  const slug = (context.url.searchParams.get("slug") ?? "").slice(0, ENTRY_LIMITS.slugChars);
  const entryId = (context.url.searchParams.get("entry") ?? "").slice(0, 64);
  return json(await checkSlug(context.env.DB, slug, entryId, context.adminPath));
}

/** A list of project ids: 32 characters and the JSON around them, for more projects than a build can hold. */
const ORDER_BODY_BYTES = 400_000;
const ORDER_MAX_PROJECTS = 5_000;

/** Stores the whole order of the projects, unless it changed since the caller read `was`. */
async function orderProjects(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "pages_projects");
  const body = asBody(await readJson(context.request, ORDER_BODY_BYTES));
  const [ids, was] = ["ids", "was"].map((field) => stringList(body, field, { maxItems: ORDER_MAX_PROJECTS, maxLength: 64 })) as [string[], string[]];
  const members = new Set(ids);
  if (members.size !== ids.length || ids.length !== was.length || !was.every((id) => members.has(id))) throw badRequest("Send every project once.", { field: "ids" });
  const order = await reorderProjects(context.env.DB, ids, was, session.user.id, (onlyIf) => auditFor(context, { action: "projects_reordered", outcome: "done" }, onlyIf));
  if (!order.ok) throw conflict("The projects changed since this list was opened, so the new order was not saved.", { code: "stale_order" });
  await sendJob(context.env, order.jobId);
  return json({ ok: true });
}

export function entryRoutes(router: Router<ApiContext>): void {
  router.get("/entries", listEntries);
  // Before /entries/:id, which matches it too.
  router.put("/entries/order", orderProjects);
  router.post("/entries", createEntry);
  router.get("/entries/:id", readEntry);
  router.put("/entries/:id", saveEntry);
  router.get("/entries/:id/revisions", listRevisions);
  router.get("/entries/:id/revisions/:revisionId", readRevision);
  router.post("/entries/:id/revisions/:revisionId/restore", restoreRevision);
  router.get("/slug-check", slugCheck);
  router.get("/terms", listTerms);
  router.get("/project-kinds", projectKinds);
}
