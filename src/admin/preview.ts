// The draft preview at <admin>/preview/:entryId: the entry's working copy drawn by the live theme
// with the live settings, through the same render code as the Publisher. It is opened in a new tab
// from the editor, so every answer is a small HTML page rather than the API's JSON.
//
// The theme preview at <admin>/theme-preview/:theme/<site path>: one published page of the site drawn
// by any bundled or uploaded theme, with the settings a switch to that theme would save. Appearance shows it in a
// frame, and its links stay inside the preview.

import { OWNER_PASSKEY_GRACE_MS } from "../config";
import { assertMayEdit } from "../api/entries";
import { type Capability, can } from "../auth/permissions";
import { mustAddPasskey, readSession, type Session } from "../auth/sessions";
import { type EntryRow, getEntry } from "../content/entries";
import { publicationData } from "../content/publish";
import { PREVIEW_HEADERS, THEME_PREVIEW_HEADERS } from "../http/headers";
import { HttpError, htmlResponse } from "../http/respond";
import { html } from "../lib/html";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { assetLoader, readBuildInput } from "../publisher/build";
import { previewStylesheets, renderEntryPreview, renderPagePreview } from "../render/site";
import { THEME_NAMES, type ThemeKey } from "../db/settings";
import { manifestFor, settingsInTheme } from "../../themes/manifests";
import type { ThemeManifest } from "../render/types";
import { isUploadedThemeKey } from "../theme-upload/keys";
import { previewableThemeKeys, uploadedManifest } from "../theme-upload/store";
import type { BuildInput } from "../render/input";

export const PREVIEW_SEGMENT = "/preview/";

/** The entry id when `path` is a preview address under the admin, otherwise null. */
export function previewEntryId(path: string, adminPath: string): string | null {
  const prefix = `${adminPath}${PREVIEW_SEGMENT}`;
  if (!path.startsWith(prefix)) return null;
  const id = path.slice(prefix.length);
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

const messagePage = (status: number, title: string, text: string, link?: { href: string; label: string }): Response =>
  htmlResponse(
    html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><h1>${title}</h1><p>${text}</p>${link ? html`<p><a href="${link.href}">${link.label}</a></p>` : ""}</html>`,
    status,
    PREVIEW_HEADERS,
  );

/** Where the preview's stylesheets live: under the admin, so only a signed-in person reaches them. */
export const previewStylesheetPrefix = (adminPath: string): string => `${adminPath}/preview-styles/`;

/** True for a preview stylesheet address: the prefix, a 20-character content hash and .css. */
export const isPreviewStylesheet = (path: string, adminPath: string): boolean =>
  path.startsWith(previewStylesheetPrefix(adminPath)) && /^[0-9a-f]{20}\.css$/.test(path.slice(previewStylesheetPrefix(adminPath).length));

/** The person previewing, or the page that says why they cannot. Theme previews need menus_theme. */
async function previewer(request: Request, env: Env, adminPath: string, capability: Capability = "write_own"): Promise<Session | Response> {
  const session = await readSession(env.DB, request);
  if (!session) return messagePage(401, "Sign in to preview", "Previews show unpublished text, so they need a sign-in.", { href: adminPath, label: "Sign in" });
  if (mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS) || !can(session.user.role, capability)) return messagePage(403, "No preview", "You do not have permission to preview this.");
  return session;
}

export const THEME_PREVIEW_SEGMENT = "/theme-preview/";

/** The longest site address the theme preview draws; site addresses are far shorter. */
const MAX_PREVIEW_PATH = 512;

/** The theme and site address when `path` is a theme preview address under the admin, otherwise null. */
export function themePreviewTarget(path: string, adminPath: string): { theme: ThemeKey; sitePath: string } | null {
  const prefix = `${adminPath}${THEME_PREVIEW_SEGMENT}`;
  if (!path.startsWith(prefix)) return null;
  const rest = path.slice(prefix.length);
  const slash = rest.indexOf("/");
  const name = slash === -1 ? rest : rest.slice(0, slash);
  const sitePath = slash === -1 ? "/" : rest.slice(slash).replace(/(.)\/+$/, "$1");
  if (!((THEME_NAMES as readonly string[]).includes(name) || isUploadedThemeKey(name)) || sitePath.length > MAX_PREVIEW_PATH) return null;
  return { theme: name as ThemeKey, sitePath };
}

/**
 * The build input for a preview, with every uploaded theme's scripts off. Previews are served on the
 * admin's own origin under the admin path, where a theme script could call the admin API as the
 * signed-in person, so they never carry theme scripts, whatever the theme's switch says.
 */
const previewInput = async (env: Env): Promise<BuildInput> => ({ ...(await readBuildInput(env)), uploadedThemeScripts: [] });

/** The build input as the site would be after a switch to `theme`, whose theme.json is `manifest`. */
const inputInTheme = (input: BuildInput, theme: ThemeKey, manifest: ThemeManifest = manifestFor(theme)): BuildInput => ({ ...input, settings: settingsInTheme(input.settings, theme, manifest) });

/** The manifest of a theme to preview: a bundled one, or any stored version of an uploaded one, installed or only checked. */
const previewManifest = async (db: D1Database, theme: ThemeKey): Promise<ThemeManifest | null> => (isUploadedThemeKey(theme) ? uploadedManifest(db, theme) : manifestFor(theme));

/**
 * Points each link to another page of the site at the same page in the preview, so clicking around
 * stays in the theme being previewed. Links to files (an address with an extension), media, Kaku's
 * own assets and the admin are left alone, and so are links to other sites.
 */
export function keepLinksInPreview(page: string, adminPath: string, theme: ThemeKey): string {
  const prefix = `${adminPath}${THEME_PREVIEW_SEGMENT}${theme}`;
  return page.replace(/(<a\b[^>]*?\shref=")(\/(?!\/)[^"]*)"/g, (match, start: string, target: string) => {
    const address = target.split(/[?#]/, 1)[0] ?? "";
    const isFile = /\.[a-z0-9]{1,8}$/i.test(address.slice(address.lastIndexOf("/")));
    if (isFile || address === adminPath || address.startsWith(`${adminPath}/`) || address.startsWith("/media/") || address.startsWith("/_kaku/")) return match;
    return `${start}${prefix}${target === "/" ? "" : target}"`;
  });
}

export async function serveThemePreview(request: Request, env: Env, adminPath: string, target: { theme: ThemeKey; sitePath: string }): Promise<Response> {
  const session = await previewer(request, env, adminPath, "menus_theme");
  if (session instanceof Response) return session;
  // Each page reads the whole build input and renders the site's pages, like the draft preview.
  if (!(await rateLimit(env, "preview", [{ user: session.user.id }]))) return messagePage(429, "Too many previews", "Too many previews in the last hour. Wait a while and try again.");
  const manifest = await previewManifest(env.DB, target.theme);
  if (!manifest) return messagePage(404, "Not found", "This theme is not on the site. It may have been deleted.");
  const page = await renderPagePreview(inputInTheme(await previewInput(env), target.theme, manifest), target.sitePath, previewStylesheetPrefix(adminPath), assetLoader(env));
  return new Response(request.method === "HEAD" ? null : keepLinksInPreview(page.body, adminPath, target.theme), { status: page.found ? 200 : 404, headers: { ...THEME_PREVIEW_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
}

/** The byline a publication of this entry carries: the name of the person who created it. */
const entryAuthorName = async (db: D1Database, entry: EntryRow): Promise<string> =>
  (await db.prepare("SELECT name FROM users WHERE id = ?").bind(entry.created_by).first<{ name: string }>())?.name ?? "";

export async function servePreview(request: Request, env: Env, adminPath: string, entryId: string): Promise<Response> {
  const session = await previewer(request, env, adminPath);
  if (session instanceof Response) return session;
  // Each preview reads the whole build input and renders a page, so one person cannot run it without bound.
  if (!(await rateLimit(env, "preview", [{ user: session.user.id }]))) return messagePage(429, "Too many previews", "Too many previews in the last hour. Wait a while and try again.");
  const entry = await getEntry(env.DB, entryId);
  if (!entry) return messagePage(404, "Not found", "There is no entry with this address. It may have been moved to trash.");
  try {
    assertMayEdit(session, entry);
  } catch (error) {
    if (error instanceof HttpError) return messagePage(403, "No preview", "You do not have permission to preview this.");
    throw error;
  }
  // The build input carries the published settings, menus, entries and comments, plus the current
  // media, so a cover uploaded since the last publish shows too.
  const input = await previewInput(env);
  const now = nowIso();
  const working = await publicationData(env.DB, entry, await entryAuthorName(env.DB, entry), entry.published_at ?? entry.scheduled_for ?? now, now);
  const page = await renderEntryPreview(input, { ...working, publicationId: `preview:${entry.id}` }, previewStylesheetPrefix(adminPath), assetLoader(env));
  return new Response(page.body, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": page.contentType } });
}

/**
 * One of the preview's two stylesheets, rendered on request from the same settings the preview page
 * reads. A name that matches neither (the theme or appearance changed since the page was drawn)
 * answers 404, and reloading the preview links the current ones.
 */
export async function servePreviewStylesheet(request: Request, env: Env, adminPath: string, path: string): Promise<Response> {
  const session = await previewer(request, env, adminPath);
  if (session instanceof Response) return session;
  // The draft preview links the live theme's sheets, the theme preview any theme's, uploaded ones included.
  const input = await previewInput(env);
  const loader = assetLoader(env);
  const uploaded = await previewableThemeKeys(env.DB);
  let css: string | undefined;
  for (const candidate of [input, ...THEME_NAMES.map((theme) => inputInTheme(input, theme)), ...uploaded.map(({ key, manifest }) => inputInTheme(input, key, manifest))]) {
    css = (await previewStylesheets(candidate, previewStylesheetPrefix(adminPath), loader)).get(path);
    if (css !== undefined) break;
  }
  if (css === undefined) return messagePage(404, "Not found", "This stylesheet is no longer current. Reload the preview.");
  return new Response(request.method === "HEAD" ? null : css, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/css; charset=utf-8" } });
}
