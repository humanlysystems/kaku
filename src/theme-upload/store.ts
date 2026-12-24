// Where uploaded themes are kept: one D1 row per theme and per version (migrations/0019_themes.sql)
// and each version's files in R2 under themes/<theme>/<version>/ (./keys.ts). A version is stored
// only after its check passed, as status "checked"; Install makes it "installed" and current.

import { THEME_NAMES } from "../db/settings";
import type { ThemeManifest } from "../render/types";
import { manifestFor } from "../../themes/manifests";
import type { ThemeBundle } from "../theme-format/compile";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import type { CheckedTheme, ThemeScript } from "./check";
import { bundleKey, fileKey, fileSource, parseUploadedThemeKey, themeFolder, type UploadedThemeKey, type UploadedThemeRef, uploadedThemeKey, versionFolder, zipKey } from "./keys";

export interface ThemeRow {
  id: string;
  name: string;
  current_version_id: string;
  scripts_enabled: number;
  created_by: string;
  created_at: string;
}

export interface VersionRow {
  id: string;
  theme_id: string;
  name: string;
  version: string;
  manifest_json: string;
  scripts_json: string;
  has_screenshot: number;
  file_count: number;
  bytes: number;
  status: "checked" | "installed";
  uploaded_by: string;
  uploaded_at: string;
}

export const VERSION_COLUMNS = "id, theme_id, name, version, manifest_json, scripts_json, has_screenshot, file_count, bytes, status, uploaded_by, uploaded_at";

export const refOf = (row: Pick<VersionRow, "id" | "theme_id">): UploadedThemeRef => ({ themeId: row.theme_id, versionId: row.id });
export const manifestOf = (row: Pick<VersionRow, "manifest_json">): ThemeManifest => JSON.parse(row.manifest_json) as ThemeManifest;
export const scriptsOf = (row: Pick<VersionRow, "scripts_json">): ThemeScript[] => JSON.parse(row.scripts_json) as ThemeScript[];

export const themeByName = (db: D1Database, name: string): Promise<ThemeRow | null> => db.prepare("SELECT * FROM uploaded_themes WHERE name = ? COLLATE NOCASE").bind(name).first<ThemeRow>();
export const themeById = (db: D1Database, id: string): Promise<ThemeRow | null> => db.prepare("SELECT * FROM uploaded_themes WHERE id = ?").bind(id).first<ThemeRow>();
export const versionById = (db: D1Database, id: string): Promise<VersionRow | null> => db.prepare(`SELECT ${VERSION_COLUMNS} FROM uploaded_theme_versions WHERE id = ?`).bind(id).first<VersionRow>();

/**
 * The manifest of the version a setting value names, for checking appearance choices against it.
 * Null for a bundled theme's name and for a version that is gone.
 */
export async function uploadedManifest(db: D1Database, key: string): Promise<ThemeManifest | null> {
  const ref = parseUploadedThemeKey(key);
  if (!ref) return null;
  const row = await db.prepare("SELECT manifest_json FROM uploaded_theme_versions WHERE id = ? AND theme_id = ?").bind(ref.versionId, ref.themeId).first<Pick<VersionRow, "manifest_json">>();
  return row ? manifestOf(row) : null;
}

/** The manifest for any setting value: an uploaded version's from D1, else the bundled theme's (Minimal for an unknown name). */
export const manifestForKey = async (db: D1Database, key: string): Promise<ThemeManifest> => (await uploadedManifest(db, key)) ?? manifestFor(key);

/**
 * The manifest of a theme someone picks in Appearance: a bundled theme, or an installed uploaded theme
 * at its current version. Null for anything else, such as a version rolled back from or never installed.
 */
export async function pickableManifest(db: D1Database, key: string): Promise<ThemeManifest | null> {
  if ((THEME_NAMES as readonly string[]).includes(key)) return manifestFor(key);
  const ref = parseUploadedThemeKey(key);
  if (!ref) return null;
  const row = await db
    .prepare("SELECT v.manifest_json FROM uploaded_themes t JOIN uploaded_theme_versions v ON v.id = t.current_version_id WHERE t.id = ? AND v.id = ? AND v.status = 'installed'")
    .bind(ref.themeId, ref.versionId)
    .first<Pick<VersionRow, "manifest_json">>();
  return row ? manifestOf(row) : null;
}

/** The most uploaded versions whose preview stylesheets the preview looks through. */
const PREVIEWABLE_VERSIONS = 20;

/**
 * The uploaded versions a theme preview may be showing: each theme's current version and the
 * versions checked but not yet installed, newest first.
 */
export async function previewableThemeKeys(db: D1Database): Promise<{ key: UploadedThemeKey; manifest: ThemeManifest }[]> {
  const { results } = await db
    .prepare("SELECT v.id, v.theme_id, v.manifest_json FROM uploaded_theme_versions v WHERE v.status = 'checked' OR v.id IN (SELECT current_version_id FROM uploaded_themes) ORDER BY v.uploaded_at DESC LIMIT ?")
    .bind(PREVIEWABLE_VERSIONS)
    .all<Pick<VersionRow, "id" | "theme_id" | "manifest_json">>();
  return results.map((row) => ({ key: uploadedThemeKey(refOf(row)), manifest: manifestOf(row) }));
}

/** The bundle with each asset pointing at where Kaku serves this version's copy. */
function servedBundle(bundle: ThemeBundle, ref: UploadedThemeRef): ThemeBundle {
  const assets = Object.fromEntries(Object.entries(bundle.assets).map(([path, asset]) => [path, { ...asset, source: fileSource(ref, `assets/${path}`) }]));
  return { ...bundle, assets };
}

/** The files a version keeps: what pages and the admin load (assets, scripts, the screenshot), never templates. */
const keptFiles = (files: ReadonlyMap<string, Uint8Array>): [string, Uint8Array][] => [...files].filter(([path]) => path.startsWith("assets/") || path === "screenshot.png");

/**
 * Stores a version whose check passed. The theme is the uploaded theme with the same name, or a new
 * one; the theme row itself is written only on Install. The files go to R2 first, then the row, as
 * media uploads do, and are removed again if the row is refused.
 */
export async function storeCheckedVersion(env: Env, checked: CheckedTheme & { bundle: ThemeBundle }, zip: Uint8Array, userId: string): Promise<VersionRow> {
  const { check, bundle, files } = checked;
  const existing = await themeByName(env.DB, bundle.manifest.name);
  const ref: UploadedThemeRef = { themeId: existing?.id ?? randomId(), versionId: randomId() };
  const kept = keptFiles(files);
  const keys = [zipKey(ref), bundleKey(ref), ...kept.map(([path]) => fileKey(ref, path))];
  await env.MEDIA.put(zipKey(ref), zip, { httpMetadata: { contentType: "application/zip" } });
  await env.MEDIA.put(bundleKey(ref), JSON.stringify(servedBundle(bundle, ref)), { httpMetadata: { contentType: "application/json" } });
  for (const [path, bytes] of kept) await env.MEDIA.put(fileKey(ref, path), bytes);
  const row: VersionRow = {
    id: ref.versionId,
    theme_id: ref.themeId,
    name: bundle.manifest.name,
    version: bundle.manifest.version,
    manifest_json: JSON.stringify(bundle.manifest),
    scripts_json: JSON.stringify(check.scripts),
    has_screenshot: check.hasScreenshot ? 1 : 0,
    file_count: check.fileCount,
    bytes: check.unpackedBytes,
    status: "checked",
    uploaded_by: userId,
    uploaded_at: nowIso(),
  };
  try {
    await env.DB.prepare(`INSERT INTO uploaded_theme_versions (${VERSION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(row.id, row.theme_id, row.name, row.version, row.manifest_json, row.scripts_json, row.has_screenshot, row.file_count, row.bytes, row.status, row.uploaded_by, row.uploaded_at)
      .run();
  } catch (error) {
    await env.MEDIA.delete(keys);
    throw error;
  }
  return row;
}

/** Deletes every R2 object under a prefix, a page at a time. */
export async function deletePrefix(env: Env, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix, ...(cursor ? { cursor } : {}) });
    if (page.objects.length > 0) await env.MEDIA.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export const deleteThemeFiles = (env: Env, themeId: string): Promise<void> => deletePrefix(env, themeFolder(themeId));

/**
 * Removes versions that passed the check but were never installed, with their files. Run by the daily
 * clean-up; a theme whose only versions were never installed has no theme row to remove.
 */
export async function removeStaleCheckedVersions(env: Env, olderThan: string): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id, theme_id FROM uploaded_theme_versions WHERE status = 'checked' AND uploaded_at < ? LIMIT 50").bind(olderThan).all<Pick<VersionRow, "id" | "theme_id">>();
  for (const row of results) {
    await deletePrefix(env, versionFolder(refOf(row)));
    await env.DB.prepare("DELETE FROM uploaded_theme_versions WHERE id = ? AND status = 'checked'").bind(row.id).run();
  }
  return results.length;
}
