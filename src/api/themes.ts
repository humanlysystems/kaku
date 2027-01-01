// Uploaded themes in Appearance › Themes (AppearanceThemesMine, ThemeUploadPasskey, ThemeUploadCheckFailed,
// ThemeUploadCheckPassed and ThemeUploadedDetail mockups; docs/design.md, "Uploading a theme").
// Owners and editors see the list. Only owners upload, install, roll back, delete and switch scripts,
// each with a sign-in in the last 10 minutes: an uploaded theme's scripts run on the site's own origin,
// where they could act for a signed-in owner.

import type { ApiContext } from "./context";
import { auditFor, requireCapability, requireRecentSignIn, requireStillSignedIn } from "./context";
import { THEME_UPLOAD_LIMITS } from "../config";
import { holdSettings, replaceSettingsStatement, uploadedFontFamilies } from "../db/settings";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { MediaError } from "../media/sniff";
import { readCapped } from "../media/store";
import { recordOp, sendJob } from "../publisher/ops";
import { settingsChange } from "../publisher/site-changes";
import type { ThemeManifest } from "../render/types";
import { badRequest, conflict, json, notFound, readJson, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, bool, text } from "../http/validate";
import { fitAppearance, fitSectionLayouts } from "../../themes/manifests";
import { checkThemeZip, passedCheck, type ThemeCheck, uncheckedTheme } from "../theme-upload/check";
import { fileSource, parseUploadedThemeKey, uploadedThemeKey, type UploadedThemeRef, versionFolder, zipKey } from "../theme-upload/keys";
import { deletePrefix, manifestOf, refOf, scriptsOf, storeCheckedVersion, themeById, type ThemeRow, VERSION_COLUMNS, versionById, type VersionRow, ZIP_NAME_METADATA } from "../theme-upload/store";

/** A version as the admin shows it. */
interface VersionView {
  id: string;
  key: string;
  name: string;
  version: string;
  author: string;
  manifest: ThemeManifest;
  scripts: { path: string; bytes: number }[];
  screenshot: string | null;
  fileCount: number;
  bytes: number;
  uploadedAt: string;
  uploadedBy: string;
}

interface ThemeView {
  id: string;
  name: string;
  scriptsEnabled: boolean;
  current: VersionView;
  /** Installed versions, newest first. */
  versions: VersionView[];
}

const ZIP_NAME_CHARS = 200;
const JSON_BODY_BYTES = 4 * 1024;
const MB = 1024 * 1024;

function versionView(row: VersionRow, people: ReadonlyMap<string, string>): VersionView {
  const manifest = manifestOf(row);
  const ref = refOf(row);
  return {
    id: row.id,
    key: uploadedThemeKey(ref),
    name: row.name,
    version: row.version,
    author: manifest.author,
    manifest,
    scripts: scriptsOf(row),
    screenshot: row.has_screenshot ? fileSource(ref, "screenshot.png") : null,
    fileCount: row.file_count,
    bytes: row.bytes,
    uploadedAt: row.uploaded_at,
    uploadedBy: people.get(row.uploaded_by) ?? "",
  };
}

async function peopleNames(db: D1Database, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const unique = [...new Set(ids)];
  const { results } = await db.prepare(`SELECT id, name FROM users WHERE id IN (${unique.map(() => "?").join(", ")})`).bind(...unique).all<{ id: string; name: string }>();
  return new Map(results.map((row) => [row.id, row.name]));
}

async function themeViews(db: D1Database): Promise<ThemeView[]> {
  const [themes, versions] = await db.batch([
    db.prepare("SELECT * FROM uploaded_themes ORDER BY name COLLATE NOCASE"),
    db.prepare(`SELECT ${VERSION_COLUMNS} FROM uploaded_theme_versions WHERE status = 'installed' ORDER BY uploaded_at DESC`),
  ]);
  const versionRows = (versions?.results ?? []) as VersionRow[];
  const people = await peopleNames(db, versionRows.map((row) => row.uploaded_by));
  return ((themes?.results ?? []) as ThemeRow[]).flatMap((theme) => {
    const own = versionRows.filter((row) => row.theme_id === theme.id).map((row) => versionView(row, people));
    const current = own.find((version) => version.id === theme.current_version_id);
    return current ? [{ id: theme.id, name: theme.name, scriptsEnabled: theme.scripts_enabled === 1, current, versions: own }] : [];
  });
}

const limitsView = () => ({ zipBytes: THEME_UPLOAD_LIMITS.zipBytes, files: THEME_UPLOAD_LIMITS.files, extensions: THEME_UPLOAD_LIMITS.extensions });

async function listThemes(context: ApiContext): Promise<Response> {
  requireCapability(context, "menus_theme");
  return json({ themes: await themeViews(context.env.DB), limits: limitsView() });
}

/** The owner-and-recent-sign-in rule every change here follows. */
function requireThemeOwner(context: ApiContext) {
  requireCapability(context, "upload_themes");
  return requireRecentSignIn(context);
}

/** Upload theme asks this first, so "Confirm it's you" comes before choosing a file (ThemeUploadPasskey mockup). */
async function uploadReady(context: ApiContext): Promise<Response> {
  requireThemeOwner(context);
  return json({ limits: limitsView() });
}

const TOO_LARGE = `A theme zip may be at most ${THEME_UPLOAD_LIMITS.zipBytes / MB} MB.`;

/** The zip's name for the check screen: its last path part, printable characters only. */
function zipName(context: ApiContext): string {
  const sent = (context.url.searchParams.get("filename") ?? "").split(/[\\/]/).pop() ?? "";
  return sent.replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, ZIP_NAME_CHARS) || "theme.zip";
}

/**
 * Checks an uploaded zip. The body is counted while it streams in and refused past the limit; the zip
 * is then unpacked and checked within the limits (src/theme-upload/check.ts). A zip that passes is
 * stored as a checked version, which Install makes current; one that fails leaves nothing behind.
 */
async function checkUpload(context: ApiContext): Promise<Response> {
  const session = requireThemeOwner(context);
  if (!(await rateLimit(context.env, "upload", [{ ip: context.ip }, { email: session.user.email }]))) throw tooMany();
  if (Number(context.request.headers.get("Content-Length") ?? "0") > THEME_UPLOAD_LIMITS.zipBytes) throw badRequest(TOO_LARGE);
  const zip = await readCapped(context.request.body, THEME_UPLOAD_LIMITS.zipBytes, context.request.headers.get("Content-Length")).catch((error: unknown) => {
    throw error instanceof MediaError ? badRequest(error.message === "The upload was empty." ? "Choose a theme zip." : TOO_LARGE) : error;
  });
  // The zip may have taken a while to arrive: check the person and the 10 minutes again before storing anything.
  await requireStillSignedIn(context);
  const { user } = requireThemeOwner(context);
  const name = zipName(context);
  const checked = await checkThemeZip(zip, name).catch((error: unknown) => {
    // A crash in the checker is Kaku's fault, not the theme's: log it and show a refused check
    // rather than a bare error, so the owner sees which upload failed and that nothing was kept.
    console.error(JSON.stringify({ event: "theme_check_crashed", error: error instanceof Error ? error.message : "unknown" }));
    return uncheckedTheme(zip, name);
  });
  if (!checked.bundle) {
    await auditFor(context, { action: "theme_checked", target: name.slice(0, 100), outcome: "refused" }).run();
    return json({ check: checked.check, zipName: name, version: null, newVersionOf: null } satisfies CheckResponse);
  }
  const row = await storeCheckedVersion(context.env, { ...checked, bundle: checked.bundle }, zip, name, user.id);
  await auditFor(context, { action: "theme_checked", target: row.id, outcome: "done" }).run();
  return json({ check: checked.check, zipName: name, version: versionView(row, new Map([[user.id, user.name]])), newVersionOf: await newVersionOf(context.env.DB, row) } satisfies CheckResponse);
}

interface CheckResponse {
  check: ThemeCheck;
  /** The zip's name as uploaded, for the Theme zip row. */
  zipName: string;
  version: VersionView | null;
  newVersionOf: { id: string; name: string; version: string } | null;
}

/** The installed theme a checked version would become the new version of, with its current version. */
async function newVersionOf(db: D1Database, row: VersionRow): Promise<CheckResponse["newVersionOf"]> {
  const theme = await themeById(db, row.theme_id);
  const current = theme ? await versionById(db, theme.current_version_id) : null;
  return theme && current ? { id: theme.id, name: theme.name, version: current.version } : null;
}

/**
 * The check screen again for a version that passed and waits to be installed, so coming back to the
 * upload screen (from Preview, or by its address) still offers Install. Rows and warnings are made
 * again from what was stored (passedCheck); the zip's size and name come from the stored zip.
 */
async function checkedVersion(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { user } = requireThemeOwner(context);
  const version = await versionById(context.env.DB, params.id ?? "");
  if (!version || version.status !== "checked") throw notFound("This upload is no longer waiting to be installed. Upload the zip again.");
  const zip = await context.env.MEDIA.head(zipKey(refOf(version)));
  if (!zip) throw notFound("This upload is no longer waiting to be installed. Upload the zip again.");
  const check = passedCheck({ manifest: manifestOf(version), scripts: scriptsOf(version), zipBytes: zip.size, fileCount: version.file_count, unpackedBytes: version.bytes, hasScreenshot: version.has_screenshot === 1 });
  const people = await peopleNames(context.env.DB, [version.uploaded_by, user.id]);
  return json({ check, zipName: zip.customMetadata?.[ZIP_NAME_METADATA] ?? "theme.zip", version: versionView(version, people), newVersionOf: await newVersionOf(context.env.DB, version) } satisfies CheckResponse);
}

/**
 * When the site uses `themeId`, the statements that move the appearance setting to version `ref` and
 * fit the sections to its layouts, plus the operation that rebuilds every page, as a theme change does.
 * The home page is left as it is: a new version of the same theme is not a theme switch.
 */
async function moveActiveTheme(context: ApiContext, themeId: string, ref: UploadedThemeRef, manifest: ThemeManifest, userId: string): Promise<{ statements: D1PreparedStatement[]; jobId: string | null }> {
  const held = await holdSettings(context.env.DB, "appearance");
  if (parseUploadedThemeKey(held.value.theme)?.themeId !== themeId) return { statements: [], jobId: null };
  const key = uploadedThemeKey(ref);
  const appearance = fitAppearance({ ...held.value, theme: key }, manifest, await uploadedFontFamilies(context.env.DB));
  const heldReading = await holdSettings(context.env.DB, "reading");
  const reading = { ...heldReading.value, sections: fitSectionLayouts(heldReading.value.sections, key, manifest) };
  const change = await settingsChange(context.env.DB, "appearance", appearance, userId, { reading });
  return {
    statements: [replaceSettingsStatement(context.env.DB, "appearance", held.stored, appearance, userId), replaceSettingsStatement(context.env.DB, "reading", heldReading.stored, reading, userId), ...change.statements],
    jobId: change.jobId,
  };
}

/** Installs a checked version: a new theme in My themes, or the current version of the theme with its name. */
async function installVersion(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { user } = requireThemeOwner(context);
  const db = context.env.DB;
  const version = await versionById(db, params.id ?? "");
  if (!version || version.status !== "checked") throw notFound("This upload is no longer waiting to be installed. Upload the zip again.");
  const theme = await themeById(db, version.theme_id);
  const sameName = await db.prepare("SELECT id FROM uploaded_themes WHERE name = ? COLLATE NOCASE").bind(version.name).first<{ id: string }>();
  if (sameName && sameName.id !== version.theme_id) throw conflict(`A theme called ${version.name} was installed meanwhile. Upload the zip again to add it as a new version.`);
  const taken = await db.prepare("SELECT 1 FROM uploaded_theme_versions WHERE theme_id = ? AND version = ? AND status = 'installed'").bind(version.theme_id, version.version).first();
  if (taken) throw conflict(`Version ${version.version} of ${version.name} is already installed. Raise the version in theme.json and upload again.`);
  const ref = refOf(version);
  const move = theme ? await moveActiveTheme(context, theme.id, ref, manifestOf(version), user.id) : { statements: [], jobId: null };
  await db.batch([
    theme
      ? // A new version's scripts are new code, so they stay off until the owner turns them on again.
        db.prepare("UPDATE uploaded_themes SET current_version_id = ?, scripts_enabled = 0 WHERE id = ?").bind(version.id, theme.id)
      : db.prepare("INSERT INTO uploaded_themes (id, name, current_version_id, scripts_enabled, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?)").bind(version.theme_id, version.name, version.id, user.id, nowIso()),
    db.prepare("UPDATE uploaded_theme_versions SET status = 'installed' WHERE id = ? AND status = 'checked'").bind(version.id),
    ...move.statements,
    auditFor(context, { action: "theme_installed", target: version.id, outcome: "done" }),
  ]);
  await sendJob(context.env, move.jobId);
  return json({ themes: await themeViews(db) });
}

/** Shown when the theme moved to another version after the owner opened its page. */
const THEME_CHANGED = "This theme changed. Reload to see its current version.";

async function ownedTheme(db: D1Database, id: string): Promise<ThemeRow> {
  const theme = await themeById(db, id);
  if (!theme) throw notFound("This theme is no longer on the site.");
  return theme;
}

/** Makes an earlier installed version current; when the site uses the theme, every page is rebuilt with it. */
async function rollBack(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { user } = requireThemeOwner(context);
  const db = context.env.DB;
  const theme = await ownedTheme(db, params.id ?? "");
  const versionId = text(asBody(await readJson(context.request, JSON_BODY_BYTES)), "versionId", { max: 64 });
  const version = await versionById(db, versionId);
  if (!version || version.theme_id !== theme.id || version.status !== "installed") throw notFound("That version is no longer kept.");
  if (version.id === theme.current_version_id) return json({ themes: await themeViews(db) });
  const move = await moveActiveTheme(context, theme.id, refOf(version), manifestOf(version), user.id);
  await db.batch([
    // Another version's scripts are other code: they stay off until the owner turns them on for it.
    db.prepare("UPDATE uploaded_themes SET current_version_id = ?, scripts_enabled = 0 WHERE id = ? AND current_version_id = ?").bind(version.id, theme.id, theme.current_version_id),
    ...move.statements,
    auditFor(context, { action: "theme_rolled_back", target: version.id, outcome: "done" }),
  ]);
  await sendJob(context.env, move.jobId);
  return json({ themes: await themeViews(db) });
}

/**
 * Turns an uploaded theme's scripts on or off. While the site uses the theme every page is rebuilt,
 * since builds read the switch fresh (src/publisher/build.ts). Turning scripts on lets theme code run
 * for signed-in owners, so it asks for a recent sign-in like the other changes here.
 */
async function setScripts(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { user } = requireThemeOwner(context);
  const db = context.env.DB;
  const theme = await ownedTheme(db, params.id ?? "");
  const body = asBody(await readJson(context.request, JSON_BODY_BYTES));
  const enabled = bool(body, "enabled");
  // The version the owner saw on the theme's page. The switch is a decision about that version's
  // code, so it only lands while that version is still current: a new version installed in the
  // meantime keeps its scripts off until someone reviews it.
  const versionId = text(body, "versionId", { max: 64 });
  if (theme.current_version_id !== versionId) throw conflict(THEME_CHANGED);
  const appearance = await holdSettings(db, "appearance");
  const active = parseUploadedThemeKey(appearance.value.theme)?.themeId === theme.id;
  const stillReviewed = "EXISTS (SELECT 1 FROM uploaded_themes WHERE id = ? AND current_version_id = ?)";
  // Runs before the UPDATE, so it sees the stored switch: a rebuild only when the guarded row really flips.
  const rebuild = active ? recordOp(db, { kind: "rebuild" }, `theme-scripts:${randomId()}`, user.id, { sql: `${stillReviewed} AND EXISTS (SELECT 1 FROM uploaded_themes WHERE id = ? AND scripts_enabled <> ?)`, binds: [theme.id, versionId, theme.id, enabled ? 1 : 0] }) : { statements: [], jobId: null };
  const results = await db.batch([
    ...rebuild.statements,
    db.prepare("UPDATE uploaded_themes SET scripts_enabled = ? WHERE id = ? AND current_version_id = ?").bind(enabled ? 1 : 0, theme.id, versionId),
    auditFor(context, { action: enabled ? "theme_scripts_on" : "theme_scripts_off", target: theme.id, outcome: "done" }, { sql: stillReviewed, bindings: [theme.id, versionId] }),
  ]);
  if (!results[rebuild.statements.length]?.meta.changes) throw conflict(THEME_CHANGED);
  await sendJob(context.env, rebuild.jobId);
  return json({ themes: await themeViews(db) });
}

/**
 * Deletes a theme: it leaves the Themes list at once, with every version. The theme in use cannot be
 * deleted. A kept site version may have been built with one of its installed versions, and Make live
 * on it draws pages with that version's bundle and assets again, so those files stay: each installed
 * version waits in removed_theme_versions, and the Publisher's clean-up deletes its files once no kept
 * site version uses it, as it does for removed fonts. Making such a site version live puts the theme back in
 * My themes (src/publisher/restore.ts), so its zip stays for Download too. Versions never installed go now.
 */
async function deleteTheme(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const { user } = requireThemeOwner(context);
  const db = context.env.DB;
  const theme = await ownedTheme(db, params.id ?? "");
  const appearance = await holdSettings(db, "appearance");
  if (parseUploadedThemeKey(appearance.value.theme)?.themeId === theme.id) throw conflict(`${theme.name} is the active theme, so it can’t be deleted. Switch to another theme in Themes first.`);
  // The appearance row must still be the one read above, so a switch to this theme at the same moment refuses the delete.
  const { results: versions } = await db.prepare("SELECT id, theme_id, status FROM uploaded_theme_versions WHERE theme_id = ?").bind(theme.id).all<Pick<VersionRow, "id" | "theme_id" | "status">>();
  await db.batch([
    replaceSettingsStatement(db, "appearance", appearance.stored, appearance.value, user.id),
    db.prepare("INSERT INTO removed_theme_versions (id, theme_id, removed_at) SELECT id, theme_id, ? FROM uploaded_theme_versions WHERE theme_id = ? AND status = 'installed' ON CONFLICT DO NOTHING").bind(nowIso(), theme.id),
    db.prepare("DELETE FROM uploaded_theme_versions WHERE theme_id = ?").bind(theme.id),
    db.prepare("DELETE FROM uploaded_themes WHERE id = ?").bind(theme.id),
    auditFor(context, { action: "theme_deleted", target: theme.id, outcome: "done" }),
  ]);
  // A failed delete here leaves files with no row, which the daily removeOrphanThemeFiles finds.
  for (const version of versions) if (version.status !== "installed") await deletePrefix(context.env, versionFolder(refOf(version)));
  return json({ themes: await themeViews(db) });
}

/** The zip of one installed version, as the owner uploaded it. */
async function downloadVersion(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "upload_themes");
  const version = await versionById(context.env.DB, params.id ?? "");
  if (!version || version.status !== "installed") throw notFound();
  const object = await context.env.MEDIA.get(zipKey(refOf(version)));
  if (!object) throw notFound();
  const filename = `${version.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "theme"}-${version.version}.zip`;
  return new Response(object.body, { headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${filename}"` } });
}

/** One stored version, checked or installed, for the preview of a theme that waits to be installed. */
async function getVersion(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "menus_theme");
  const version = await versionById(context.env.DB, params.id ?? "");
  if (!version) throw notFound("This theme is not on the site. It may have been deleted.");
  return json({ version: versionView(version, await peopleNames(context.env.DB, [version.uploaded_by])) });
}

export function themeRoutes(router: Router<ApiContext>): void {
  router.get("/appearance/themes", listThemes);
  router.post("/appearance/themes/upload-ready", uploadReady);
  router.post("/appearance/themes/check", checkUpload);
  router.post("/appearance/themes/versions/:id/install", installVersion);
  router.get("/appearance/themes/versions/:id", getVersion);
  router.get("/appearance/themes/versions/:id/download", downloadVersion);
  router.get("/appearance/themes/versions/:id/check", checkedVersion);
  router.post("/appearance/themes/:id/rollback", rollBack);
  router.put("/appearance/themes/:id/scripts", setScripts);
  router.delete("/appearance/themes/:id", deleteTheme);
}
