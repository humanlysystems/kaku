// The media library: upload, sized copies, list, alt text, where a file is used, trash and restore.

import { containsSql, startsWithSql } from "../db/search";
import type { ApiContext } from "./context";
import type { SqlCondition } from "../db/audit";
import { auditFor, requireCapability, requireStillSignedIn } from "./context";
import { MEDIA_LIMITS } from "../config";
import { can } from "../auth/permissions";
import { readBody } from "../content/body";
import { getEntry } from "../content/entries";
import { noteLabel } from "../content/note";
import { badRequest, conflict, forbidden, json, notFound, readJson, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, text } from "../http/validate";
import { rateLimit } from "../limiter";
import { randomId } from "../lib/crypto";
import { slugify } from "../lib/paths";
import { nowIso } from "../lib/time";
import { recordOp, sendJob } from "../publisher/ops";
import { checkNextPictures, picturesToCheck } from "../media/repair";
import { MediaError } from "../media/sniff";
import { keyPrefix, type MediaRow, originalKey, readCapped, storeUpload, storeVariant } from "../media/store";
import { assertMayEdit } from "./entries";

const PAGE_SIZE = 40;
/** Images that still need alt text; PDFs have none to give. */
const MISSING_ALT = "(m.mime LIKE 'image/%' AND TRIM(m.alt) = '')";

const asMediaError = (error: unknown): never => {
  if (error instanceof MediaError) throw badRequest(error.message);
  throw error;
};

/** Where an upload goes: the library, the home page, project icons, or one entry's own folder. */
async function uploadPrefix(context: ApiContext, place: string, entryId: string): Promise<string> {
  if (place === "library") return keyPrefix({ kind: "library" });
  // The home page and project icons belong to people who may change pages and projects.
  if (place === "home" || place === "projects") requireCapability(context, "pages_projects");
  if (place === "home") return keyPrefix({ kind: "home" });
  if (place === "projects") return keyPrefix({ kind: "projects" });
  if (place !== "entry") throw badRequest("Unknown upload place.");
  const entry = await getEntry(context.env.DB, entryId);
  if (!entry) throw notFound();
  assertMayEdit(context.session!, entry);
  return keyPrefix({ kind: "entry", type: entry.type, slug: entry.slug });
}

async function upload(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "upload_media");
  if (!(await rateLimit(context.env, "upload", [{ ip: context.ip }, { email: session.user.email }]))) throw tooMany();
  const declared = Number(context.request.headers.get("Content-Length") ?? "0");
  if (declared > MEDIA_LIMITS.maxBytes) throw badRequest(`Files may be at most ${MEDIA_LIMITS.maxBytes / 1024 / 1024} MB.`);
  const params = context.url.searchParams;
  const filename = (params.get("filename") ?? "file").slice(0, 200);
  const place = () => uploadPrefix(context, params.get("place") ?? "library", params.get("entry") ?? "");
  // Asked before the file so a refusal does not wait for it, and again once it has arrived.
  await place();
  const bytes = await readCapped(context.request.body, undefined, context.request.headers.get("Content-Length")).catch(asMediaError);
  await requireStillSignedIn(context);
  const prefix = await place();
  const row = await storeUpload(context.env, bytes, filename, prefix, session.user.id).catch(asMediaError);
  await auditFor(context, { action: "media_uploaded", target: row.id, outcome: "done" }).run();
  return json({ media: present(row) }, 201);
}

/** The file, when the person may change it. */
async function mediaToChange(context: ApiContext, id: string | undefined): Promise<MediaRow> {
  const session = requireCapability(context, "upload_media");
  const media = await findMedia(context, id);
  if (media.uploaded_by !== session.user.id && !can(session.user.role, "delete_any_media")) throw forbidden();
  return media;
}

/** The file as it was uploaded, for whoever may change it: it can say where the photo was taken, which the public one does not. */
async function downloadOriginal(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const media = await mediaToChange(context, params.id);
  const object = await context.env.MEDIA.get(media.has_original ? originalKey(media.r2_key) : media.r2_key);
  if (!object) throw notFound();
  const extension = media.r2_key.split(".").at(-1)!;
  const name = slugify(media.filename.replace(/\.[A-Za-z0-9]{1,5}$/, ""), 60) || "file";
  return new Response(object.body, { headers: { "Content-Type": media.mime, "Content-Disposition": `attachment; filename="${name}.${extension}"` } });
}

async function uploadVariant(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "upload_media");
  await mediaToChange(context, params.id);
  const bytes = await readCapped(context.request.body, undefined, context.request.headers.get("Content-Length")).catch(asMediaError);
  await requireStillSignedIn(context);
  const media = await mediaToChange(context, params.id);
  const widths = await storeVariant(context.env, media, Number(params.width), bytes).catch(asMediaError);
  return json({ variants: widths });
}

async function findMedia(context: ApiContext, id: string | undefined): Promise<MediaRow> {
  const row = id ? await context.env.DB.prepare("SELECT * FROM media WHERE id = ?").bind(id).first<MediaRow>() : null;
  if (!row) throw notFound();
  return row;
}

/** The row as the admin sees it, with its public address and sized copies. */
const present = (row: MediaRow) => ({ ...row, url: `/${row.r2_key}`, variants: JSON.parse(row.variants_json) as number[], variants_json: undefined });

async function listMedia(context: ApiContext): Promise<Response> {
  requireCapability(context, "upload_media");
  const params = context.url.searchParams;
  const trash = params.get("trash") === "1";
  const folder = (params.get("folder") ?? "").slice(0, 200);
  const query = (params.get("q") ?? "").trim().slice(0, 100);
  const missingAlt = params.get("missingAlt") === "1";
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
  const conditions = [trash ? "m.trashed_at IS NOT NULL" : "m.trashed_at IS NULL"];
  const bindings: unknown[] = [];
  if (folder) conditions.push(`(m.folder = ? OR ${startsWithSql("m.folder")})`), bindings.push(folder, `${folder}/`);
  if (query) conditions.push(`(${containsSql("m.filename")} OR ${containsSql("m.alt")})`), bindings.push(query, query);
  if (missingAlt) conditions.push(MISSING_ALT);
  const where = conditions.join(" AND ");
  const [rows, total, folders, library] = await context.env.DB.batch<Record<string, unknown>>([
    context.env.DB.prepare(`SELECT m.*, (SELECT COUNT(*) FROM media_refs r WHERE r.media_id = m.id) AS uses FROM media m WHERE ${where} ORDER BY m.uploaded_at DESC LIMIT ? OFFSET ?`).bind(...bindings, PAGE_SIZE, (page - 1) * PAGE_SIZE),
    context.env.DB.prepare(`SELECT COUNT(*) AS n FROM media m WHERE ${where}`).bind(...bindings),
    context.env.DB.prepare("SELECT folder, COUNT(*) AS n FROM media WHERE trashed_at IS NULL GROUP BY folder ORDER BY folder"),
    // Library totals for the page header and the Missing alt text filter, whatever filter is on.
    context.env.DB.prepare(`SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(CASE WHEN ${MISSING_ALT} THEN 1 ELSE 0 END), 0) AS missingAlt FROM media m WHERE m.trashed_at IS NULL`),
  ]);
  const totals = library?.results[0] ?? {};
  return json({
    media: (rows?.results ?? []).map((row) => ({ ...present(row as unknown as MediaRow), uses: row.uses })),
    total: Number(total?.results[0]?.n ?? 0),
    page,
    pageSize: PAGE_SIZE,
    folders: folders?.results ?? [],
    library: { files: Number(totals.files ?? 0), bytes: Number(totals.bytes ?? 0), missingAlt: Number(totals.missingAlt ?? 0) },
  });
}

async function readMedia(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "upload_media");
  const media = await findMedia(context, params.id);
  // Authors cannot open other people's drafts, so they do not see those titles here either.
  const seesAll = can(session.user.role, "edit_others") ? 1 : 0;
  const { results } = await context.env.DB.prepare(
    `SELECT r.ref_kind, r.ref_id, e.title, e.type, CASE WHEN e.type = 'note' THEN e.body_json END AS note_body FROM media_refs r LEFT JOIN entries e ON e.id = r.ref_id AND r.ref_kind IN ('working', 'publication')
     WHERE r.media_id = ? AND (? = 1 OR e.created_by = ?) ORDER BY r.ref_kind LIMIT 100`,
  )
    .bind(media.id, seesAll, session.user.id)
    .all<{ ref_kind: string; ref_id: string; title: string | null; type: string | null; note_body: string | null }>();
  // A note has no title, so it is named by its text, as the Notes list names it.
  const usedIn = results.map(({ note_body, ...ref }) => (note_body?.trim() ? { ...ref, title: noteLabel(readBody(note_body)) } : ref));
  return json({ media: present(media), usedIn });
}

/**
 * What must hold for alt text that failed to be stored and is sent again: the file still has a text the
 * sender knows of. `was` lists them, with those of saves whose answer was lost. Without it anything goes.
 */
function altStillOneOf(mediaId: string, was: unknown): SqlCondition {
  if (was === undefined) return { sql: "1", bindings: [] };
  if (!Array.isArray(was) || was.length > MEDIA_LIMITS.altTextsKnown) throw badRequest(`was must be a list of at most ${MEDIA_LIMITS.altTextsKnown} texts.`, { field: "was" });
  const known = was.map((one: unknown) => text({ was: one }, "was", { max: 500, optional: true }));
  return { sql: "EXISTS (SELECT 1 FROM media WHERE id = ? AND alt IN (SELECT value FROM json_each(?)))", bindings: [mediaId, JSON.stringify(known)] };
}

/** True for a file that a published entry, a profile, the site icon or the share picture shows. */
const SHOWN_TO_VISITORS_SQL = `(EXISTS (SELECT 1 FROM media_refs r WHERE r.media_id = ?1 AND (r.ref_kind = 'setting' OR (r.ref_kind = 'publication' AND r.ref_id IN (SELECT published_publication_id FROM entries))))
  OR EXISTS (SELECT 1 FROM settings WHERE (key = 'general' AND json_extract(value_json, '$.iconMediaId') = ?1) OR (key = 'seo' AND json_extract(value_json, '$.shareImageMediaId') = ?1)))`;

async function updateMedia(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "upload_media");
  const media = await findMedia(context, params.id);
  if (media.uploaded_by !== session.user.id && !can(session.user.role, "delete_any_media")) throw forbidden();
  const body = asBody(await readJson(context.request, 40_000));
  const alt = text(body, "alt", { max: 500, optional: true });
  const unchanged = altStillOneOf(media.id, body.was);
  const isShown = alt !== media.alt && (await context.env.DB.prepare(`SELECT ${SHOWN_TO_VISITORS_SQL} AS shown`).bind(media.id).first<number>("shown")) === 1;
  const recorded = isShown ? recordOp(context.env.DB, { kind: "media", mediaId: media.id }, `media:${randomId()}`, session.user.id, { sql: unchanged.sql, binds: unchanged.bindings }) : null;
  // The log and the operation come first: they look at what the update changes.
  const results = await context.env.DB.batch([
    ...(alt === media.alt ? [] : [auditFor(context, { action: "media_alt_updated", target: media.id, outcome: "done" }, unchanged)]),
    ...(recorded?.statements ?? []),
    context.env.DB.prepare(`UPDATE media SET alt = ? WHERE id = ? AND ${unchanged.sql}`).bind(alt, media.id, ...unchanged.bindings),
  ]);
  if (!results.at(-1)?.meta.changes) throw conflict("Someone else changed this alt text in the meantime.");
  await sendJob(context.env, recorded?.jobId ?? null);
  return json({ ok: true });
}

async function trashMedia(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "upload_media");
  const media = await findMedia(context, params.id);
  if (media.uploaded_by !== session.user.id && !can(session.user.role, "delete_any_media")) throw forbidden();
  // The use check and the trash mark are one statement, so a file cannot be trashed between a new
  // reference being written and this check.
  // The site icon and the default share image are files in use too (docs/design.md, "Media").
  const trashed = await context.env.DB.prepare(
    `UPDATE media SET trashed_at = ? WHERE id = ? AND trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM media_refs WHERE media_id = ?)
       AND NOT EXISTS (SELECT 1 FROM settings WHERE (key = 'general' AND json_extract(value_json, '$.iconMediaId') = ?) OR (key = 'seo' AND json_extract(value_json, '$.shareImageMediaId') = ?))
     RETURNING id`,
  )
    .bind(nowIso(), media.id, media.id, media.id, media.id)
    .first();
  if (!trashed) throw conflict("This file is still in use, in a post, page, project or note, a profile, the site icon, the share image or an earlier site version.");
  await auditFor(context, { action: "media_trashed", target: media.id, outcome: "done" }).run();
  return json({ ok: true });
}

async function restoreMedia(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "upload_media");
  const media = await findMedia(context, params.id);
  if (media.uploaded_by !== session.user.id && !can(session.user.role, "delete_any_media")) throw forbidden();
  // A link saved while the file was in the trash added no reference (mediaRefInsertStatements), so the
  // restore writes the references now, for every working copy and publication that names the file. The
  // match is on the key without its extension, which also covers sized copies; holding one entry too many
  // only delays a purge, while holding one too few would let a file in use be trashed.
  // Every statement after the first runs only while the row is there and out of the trash, so a restore
  // that loses to the purge writes nothing and answers 404.
  const stem = media.r2_key.replace(/\.[a-z0-9]+$/, "");
  const live = "EXISTS (SELECT 1 FROM media WHERE id = ? AND trashed_at IS NULL)";
  const [restored] = await context.env.DB.batch([
    context.env.DB.prepare("UPDATE media SET trashed_at = NULL WHERE id = ? RETURNING id").bind(media.id),
    context.env.DB.prepare(
      `INSERT INTO media_refs (media_id, ref_kind, ref_id) SELECT ?, 'working', id FROM entries
       WHERE deleted_at IS NULL AND (cover_media_id = ? OR instr(fields_json, ?) > 0 OR instr(body_json, ?) > 0 OR instr(fields_json, ?) > 0) AND ${live} ON CONFLICT DO NOTHING`,
    ).bind(media.id, media.id, media.id, stem, stem, media.id),
    context.env.DB.prepare(`INSERT INTO media_refs (media_id, ref_kind, ref_id) SELECT ?, 'publication', id FROM entry_publications WHERE (instr(data_json, ?) > 0 OR instr(data_json, ?) > 0) AND ${live} ON CONFLICT DO NOTHING`).bind(media.id, media.id, stem, media.id),
    auditFor(context, { action: "media_restored", target: media.id, outcome: "done" }, { sql: live, bindings: [media.id] }),
  ]);
  if (!restored?.results.length) throw notFound();
  return json({ ok: true });
}

async function readPictureCheck(context: ApiContext): Promise<Response> {
  requireCapability(context, "delete_any_media");
  return json({ left: await picturesToCheck(context.env.DB) });
}

/** Checks the next few older pictures. The admin asks again until none is left. */
async function checkPictures(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "delete_any_media");
  const { jobId, ...check } = await checkNextPictures(context.env, session.user.id);
  await sendJob(context.env, jobId);
  return json(check);
}

export function mediaRoutes(router: Router<ApiContext>): void {
  router.post("/media", upload);
  router.get("/media", listMedia);
  router.get("/media/check", readPictureCheck);
  router.post("/media/check", checkPictures);
  router.get("/media/:id", readMedia);
  router.put("/media/:id", updateMedia);
  router.delete("/media/:id", trashMedia);
  router.post("/media/:id/restore", restoreMedia);
  router.get("/media/:id/original", downloadOriginal);
  router.post("/media/:id/variants/:width", uploadVariant);
}
