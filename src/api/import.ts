// Integrations › Import (ImportUpload to ImportDone mockups). The owner uploads an export file; it is
// read once, here, and what Kaku will add waits in R2 until Start import. The run itself happens on
// the kaku-checks queue (src/import/run.ts); these routes start, stop and show it. Importing is the
// owner's alone, like every other integration: it adds people's content and redirects site-wide.

import { type ApiContext, auditFor, requireCapability, requireRecentSignIn, requireStillSignedIn } from "./context";
import { IMPORT_LIMITS } from "../config";
import { readSettings } from "../db/settings";
import { badRequest, conflict, json, notFound, readJson, tooMany } from "../http/respond";
import { asBody, bool, oneOf } from "../http/validate";
import type { Router } from "../http/router";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { MediaError } from "../media/sniff";
import { readCapped } from "../media/store";
import { IMPORT_SOURCES, type ImportSource } from "../import/model";
import { defaultSections, foundIn, type ImportChoices, type ImportFound, NEW_SECTION, sectionOptions, withoutLeftOut } from "../import/plan";
import { ImportFileError, prepareExport, readExport, SOURCE_FILE_LABEL } from "../import/prepare";
import { withoutEarlierImports } from "../import/repeats";
import { importReport, type ImportRow, redirectsCsv } from "../import/report";
import { claimSectionStatements, initialProgress, queueImport, resolveSections, sectionClaimOwner, STALLED_AFTER_MS } from "../import/run";
import { forgetReadyImport, storePrepared } from "../import/store";
import { ownValue, setOwn } from "../lib/own";

const ROW_COLUMNS = "id, source, file_name, file_bytes, status, found_json, choices_json, step, progress_json, error, created_at, started_at, finished_at";
const ACTIVE = "('ready', 'running', 'stopping')";
const FILE_NAME_CHARS = 200;

async function importRow(context: ApiContext, id: string | undefined): Promise<ImportRow> {
  const row = await context.env.DB.prepare(`SELECT ${ROW_COLUMNS} FROM imports WHERE id = ?`).bind(id ?? "").first<ImportRow>();
  if (!row) throw notFound("That import is gone.");
  return row;
}

/** The import the Integrations card leads back to: one being prepared or running, if any. */
async function activeImport(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const row = await context.env.DB.prepare(`SELECT id, source, status FROM imports WHERE status IN ${ACTIVE} ORDER BY created_at DESC LIMIT 1`).first<{ id: string; source: string; status: string }>();
  return json({ import: row ?? null });
}

/** Receives an export file, reads it and keeps what will be imported. The file itself is not kept. */
async function upload(context: ApiContext): Promise<Response> {
  // An import publishes posts and adds site-wide redirects, so it asks for a recent sign-in, as theme
  // changes and connecting an integration do.
  requireCapability(context, "settings");
  const session = requireRecentSignIn(context);
  if (!(await rateLimit(context.env, "upload", [{ ip: context.ip }, { email: session.user.email }]))) throw tooMany();
  const source = context.url.searchParams.get("source") ?? "";
  if (!(IMPORT_SOURCES as readonly string[]).includes(source)) throw badRequest("Choose where the file comes from.");
  const declared = Number(context.request.headers.get("Content-Length") ?? "0");
  const capMessage = `Export files may be at most ${IMPORT_LIMITS.fileBytes / 1024 / 1024} MB.`;
  if (declared > IMPORT_LIMITS.fileBytes) throw badRequest(capMessage);
  const running = await context.env.DB.prepare(`SELECT 1 FROM imports WHERE status IN ('running', 'stopping') LIMIT 1`).first();
  if (running) throw conflict("An import is already running. Wait until it finishes, or stop it, before importing another file.");
  const bytes = await readCapped(context.request.body, IMPORT_LIMITS.fileBytes).catch((error: unknown) => {
    throw error instanceof MediaError ? badRequest(error.message === "The upload was empty." ? "The file was empty." : capMessage) : error;
  });
  await requireStillSignedIn(context);
  // The upload may have taken minutes; the recent sign-in is checked again now that it has arrived.
  requireRecentSignIn(context);
  const fileName = (context.url.searchParams.get("filename") ?? "export").slice(0, FILE_NAME_CHARS);
  let parsed;
  try {
    parsed = await readExport(source as ImportSource, bytes);
  } catch (error) {
    if (error instanceof ImportFileError) throw badRequest(error.message);
    throw error;
  }
  if (parsed.items.length === 0) throw badRequest("Kaku found no posts or pages in this file.");
  if (parsed.items.length > IMPORT_LIMITS.items) throw badRequest(`This file holds ${parsed.items.length} posts and pages; Kaku imports at most ${IMPORT_LIMITS.items} from one file.`);
  const fresh = await withoutEarlierImports(context.env.DB, parsed);
  if (fresh.parsed.items.length === 0) throw badRequest("Everything in this file is already on your site from an earlier import.");
  const { prepared, packed } = prepareExport(fresh.parsed);
  const id = randomId();
  await storePrepared(context.env, id, prepared, packed);
  const found = foundIn(prepared, { name: fileName, bytes: bytes.byteLength, label: SOURCE_FILE_LABEL[source as ImportSource] }, fresh);
  const now = nowIso();
  const db = context.env.DB;
  // A file uploaded and never started is replaced by the next one.
  const { results: replaced } = await db.prepare("SELECT id FROM imports WHERE status = 'ready'").all<{ id: string }>();
  for (const old of replaced) await forgetReadyImport(context.env, old.id);
  const statements = [
    db.prepare("INSERT INTO imports (id, source, file_name, file_bytes, status, found_json, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?)").bind(id, source, fileName, bytes.byteLength, JSON.stringify(found), session.user.id, now, now),
    ...prepared.items.map((item, seq) =>
      db.prepare("INSERT INTO import_items (import_id, seq, kind, title, old_paths_json, changed, unreadable, drafted, photo_wall, source_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, seq, item.kind, item.title || "(untitled)", JSON.stringify(item.oldPaths), item.changed ? 1 : 0, item.unreadable ? 1 : 0, item.drafted ?? null, item.photoWall ? 1 : 0, fresh.refs[seq] ?? null),
    ),
    auditFor(context, { action: "import_uploaded", target: id, outcome: "done" }),
  ];
  // D1 takes a limited number of statements per batch; items go in slices of a hundred.
  for (let start = 0; start < statements.length; start += 100) await db.batch(statements.slice(start, start + 100));
  return json({ id }, 201);
}

/** Everything a screen of the import needs: what was found, the choices it offers, and how the run stands. */
async function showImport(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const row = await importRow(context, params.id);
  const found = withoutLeftOut(JSON.parse(row.found_json) as ImportFound, row.choices_json ? (JSON.parse(row.choices_json) as ImportChoices) : null);
  const db = context.env.DB;
  const sections = (await readSettings(db, "reading")).sections;
  const { results: users } = await db.prepare("SELECT id, name FROM users WHERE disabled_at IS NULL ORDER BY name").all<{ id: string; name: string }>();
  const options =
    row.status === "ready"
      ? { sections: sectionOptions(found, sections), defaultSections: defaultSections(found, sections), users: users.map((user) => ({ ...user, you: user.id === session.user.id })) }
      : null;
  const report = row.status === "ready" ? null : await importReport(db, row);
  return json({
    import: { id: row.id, source: row.source, status: row.status, fileName: row.file_name, fileBytes: row.file_bytes, step: row.step, error: row.error, createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at },
    found,
    options,
    report,
    pollMs: IMPORT_LIMITS.pollMs,
  });
}

/** The owner's choices, checked against the file's own categories and authors and the site's sections and people. */
async function readChoices(context: ApiContext, found: ImportFound): Promise<ImportChoices> {
  const body = asBody(await readJson(context.request));
  const db = context.env.DB;
  const sectionPaths = new Set((await readSettings(db, "reading")).sections.filter((section) => section.type === "post").map((section) => section.path));
  const sentSections = asBody(body.sections ?? {});
  const sections: Record<string, string> = {};
  for (const category of found.categories) {
    const choice = ownValue(sentSections, category.name);
    if (typeof choice !== "string" || !(sectionPaths.has(choice) || choice === `${NEW_SECTION}${category.name}` || (choice.startsWith(NEW_SECTION) && found.categories.some((other) => choice === `${NEW_SECTION}${other.name}`)))) {
      throw badRequest(`Choose a section for ${category.name || "posts without a category"}.`, { field: "sections" });
    }
    setOwn(sections, category.name, choice);
  }
  const userIds = new Set((await db.prepare("SELECT id FROM users WHERE disabled_at IS NULL").all<{ id: string }>()).results.map((user) => user.id));
  const sentAuthors = asBody(body.authors ?? {});
  const authors: Record<string, string> = {};
  for (const author of found.authors) {
    const choice = ownValue(sentAuthors, author.key);
    if (typeof choice !== "string" || !userIds.has(choice)) throw badRequest(`Choose a Kaku user for ${author.name}.`, { field: "authors" });
    setOwn(authors, author.key, choice);
  }
  const leaveOut = body.leaveOut ?? [];
  if (!Array.isArray(leaveOut) || !leaveOut.every((seq) => found.mayBeHere?.some((item) => item.seq === seq))) throw badRequest("Choose what to do with each item that may already be here.", { field: "leaveOut" });
  if (new Set(leaveOut).size === found.posts.published + found.posts.drafts + found.pages.published + found.pages.drafts) throw badRequest("You left out everything in this file. Import at least one item, or choose Cancel.", { field: "leaveOut" });
  return { leaveOut: [...new Set(leaveOut as number[])], sections, authors, copyImages: bool(body, "copyImages", true), importComments: bool(body, "importComments", true), status: oneOf(body, "status", ["keep", "drafts"] as const) };
}

async function startImport(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const session = requireRecentSignIn(context);
  const row = await importRow(context, params.id);
  if (row.status !== "ready") throw conflict("This import has already started.");
  const choices = await readChoices(context, JSON.parse(row.found_json) as ImportFound);
  const adminPath = (await readSettings(context.env.DB, "security")).adminPath;
  const { sectionPaths, newSections } = await resolveSections(context.env.DB, adminPath, choices);
  const now = nowIso();
  const db = context.env.DB;
  // The new sections' paths are claimed in the same batch, so no entry or redirect takes one while the
  // import runs; the claims go when the sections are committed or the import ends.
  const [started] = await db.batch([
    db
      .prepare("UPDATE imports SET status = 'running', choices_json = ?, step = 'items', progress_json = ?, started_at = ?, updated_at = ? WHERE id = ? AND status = 'ready' AND NOT EXISTS (SELECT 1 FROM imports WHERE status IN ('running', 'stopping'))")
      .bind(JSON.stringify(choices), JSON.stringify(initialProgress(sectionPaths, newSections)), now, now, row.id),
    ...claimSectionStatements(db, row.id, newSections),
  ]);
  if (!started?.meta.changes) throw conflict("Another import is running. Wait until it finishes, then start this one.");
  const claimed = await db.prepare("SELECT COUNT(*) AS n FROM path_owners WHERE owner_kind = 'section' AND owner_id = ?").bind(sectionClaimOwner(row.id)).first<{ n: number }>();
  if ((claimed?.n ?? 0) < newSections.length) {
    // Another owner took a new section's address between reading and claiming it: back to ready, so Start can work out free paths again.
    await db.batch([
      db.prepare("DELETE FROM path_owners WHERE owner_kind = 'section' AND owner_id = ?").bind(sectionClaimOwner(row.id)),
      db.prepare("UPDATE imports SET status = 'ready', choices_json = NULL, started_at = NULL, updated_at = ? WHERE id = ? AND status = 'running' AND lease_id IS NULL").bind(nowIso(), row.id),
    ]);
    throw conflict("An address a new section needs was taken just now. Choose Start import again.");
  }
  await auditFor(context, { action: "import_started", target: row.id, outcome: "done", userId: session.user.id }).run();
  await queueImport(context.env, row.id);
  return json({ ok: true });
}

/** Stop: the next queue message ends the run, keeping what is already imported. */
async function stopImport(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const row = await importRow(context, params.id);
  if (row.status !== "running") throw conflict("This import is not running.");
  await context.env.DB.prepare("UPDATE imports SET status = 'stopping', updated_at = ? WHERE id = ? AND status = 'running'").bind(nowIso(), row.id).run();
  await auditFor(context, { action: "import_stopped", target: row.id, outcome: "done" }).run();
  await queueImport(context.env, row.id);
  return json({ ok: true });
}

/** Cancel on the upload and preview screens: the file is forgotten and nothing was added. */
async function cancelImport(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const row = await importRow(context, params.id);
  if (row.status !== "ready" || !(await forgetReadyImport(context.env, row.id))) throw conflict("This import has already started. Stop it instead.");
  return json({ ok: true });
}

/** The progress screen polls this; it also restarts a run whose queue message was lost. */
async function pollImport(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const row = await context.env.DB.prepare("SELECT id, status, lease_until, updated_at FROM imports WHERE id = ?").bind(params.id ?? "").first<{ id: string; status: string; lease_until: string | null; updated_at: string }>();
  if (!row) throw notFound("That import is gone.");
  const quietMs = Date.now() - Date.parse(row.updated_at);
  const leaseOver = !row.lease_until || Date.parse(row.lease_until) < Date.now();
  if ((row.status === "running" || row.status === "stopping") && leaseOver && quietMs > STALLED_AFTER_MS) await queueImport(context.env, row.id);
  return showImport(context, params);
}

/** Try again: the images that were not copied are fetched once more, and the posts using them updated. */
async function retryImages(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const session = requireRecentSignIn(context);
  const row = await importRow(context, params.id);
  if (row.status === "failed") throw conflict("This import stopped after an error, so its images can’t be tried again.");
  if (row.status !== "done" && row.status !== "stopped") throw conflict("Wait until the import finishes.");
  const db = context.env.DB;
  const progressJson = JSON.stringify({ ...JSON.parse(row.progress_json), retry: true, retryBy: session.user.id, imagePhase: "copy", nextSeq: 0, failures: 0, stepStartedAt: nowIso() });
  const now = nowIso();
  // The same guard as startImport: one import runs at a time, checked in the statement that starts this one.
  // The images and the audit row follow only when that statement wrote this request's progress.
  const startedHere = { sql: "EXISTS (SELECT 1 FROM imports WHERE id = ? AND status = 'running' AND progress_json = ?)", bindings: [row.id, progressJson] };
  const [started] = await db.batch([
    db
      .prepare("UPDATE imports SET status = 'running', step = 'images', progress_json = ?, finished_at = NULL, updated_at = ? WHERE id = ? AND status IN ('done', 'stopped') AND NOT EXISTS (SELECT 1 FROM imports WHERE status IN ('running', 'stopping'))")
      .bind(progressJson, now, row.id),
    db.prepare(`UPDATE import_images SET state = 'waiting' WHERE import_id = ? AND state IN ('not_found', 'timeout', 'failed') AND ${startedHere.sql}`).bind(row.id, ...startedHere.bindings),
    auditFor(context, { action: "import_images_retried", target: row.id, outcome: "done", userId: session.user.id }, startedHere),
  ]);
  if (!started?.meta.changes) throw conflict("Another import is running. Try again when it finishes.");
  await queueImport(context.env, row.id);
  return json({ ok: true });
}

async function downloadRedirects(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const row = await importRow(context, params.id);
  return new Response(await redirectsCsv(context.env.DB, row.id), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="redirects-${row.id.slice(0, 8)}.csv"`, "Cache-Control": "no-store" },
  });
}

export function importRoutes(router: Router<ApiContext>): void {
  router.get("/imports/active", activeImport);
  router.post("/imports", upload);
  router.get("/imports/:id", pollImport);
  router.post("/imports/:id/start", startImport);
  router.post("/imports/:id/stop", stopImport);
  router.post("/imports/:id/retry-images", retryImages);
  router.delete("/imports/:id", cancelImport);
  router.get("/imports/:id/redirects.csv", downloadRedirects);
}
