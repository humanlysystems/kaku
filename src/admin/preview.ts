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
import { previewLogOutPath } from "./preview-log-out";
import { PREVIEW_HEADERS, THEME_PREVIEW_HEADERS } from "../http/headers";
import { HttpError, htmlResponse } from "../http/respond";
import { html } from "../lib/html";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { assetLoader, readBuildInput } from "../publisher/build";
import { previewStylesheets, renderEntryPreview, renderPagePreview } from "../render/site";
import { readAppearanceDraft } from "../db/appearance-drafts";
import { readThemeChoices, THEME_NAMES, type ThemeKey, uploadedFontFamilies } from "../db/settings";
import { manifestFor, settingsInTheme } from "../../themes/manifests";
import type { ThemeManifest } from "../render/types";
import { isUploadedThemeKey, themeChoicesKey } from "../theme-upload/keys";
import { manifestForKey, uploadedManifest } from "../theme-upload/store";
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

/**
 * Where the preview's stylesheets live: under the admin, so only a signed-in person reaches them. A
 * theme preview's address names its theme, so answering it renders that theme and no other.
 */
export const previewStylesheetPrefix = (adminPath: string, theme?: ThemeKey): string => `${adminPath}/preview-styles/${theme ? `${theme}/` : ""}`;

/** The theme a preview stylesheet address names (null for the live theme, in a draft preview), or null when `path` is not one. */
export function previewStylesheetTarget(path: string, adminPath: string): { theme: ThemeKey | null } | null {
  const prefix = previewStylesheetPrefix(adminPath);
  const match = path.startsWith(prefix) ? /^(?:([a-z0-9-]+)\/)?[0-9a-f]{20}\.css$/.exec(path.slice(prefix.length)) : null;
  if (!match) return null;
  const name = match[1];
  if (name === undefined) return { theme: null };
  return isThemeKey(name) ? { theme: name } : null;
}

/** The person previewing, or the page that says why they cannot. Theme previews need menus_theme. */
async function previewer(request: Request, env: Env, adminPath: string, capability: Capability = "write_own"): Promise<Session | Response> {
  const session = await readSession(env.DB, request);
  if (!session) return messagePage(401, "Sign in to preview", "Previews show unpublished text, so they need a sign-in.", { href: adminPath, label: "Sign in" });
  if (mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS) || !can(session.user.role, capability)) return messagePage(403, "No preview", "You do not have permission to preview this.");
  return session;
}

export const THEME_PREVIEW_SEGMENT = "/theme-preview/";

const isThemeKey = (name: string): name is ThemeKey => (THEME_NAMES as readonly string[]).includes(name) || isUploadedThemeKey(name);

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
  if (!isThemeKey(name) || sitePath.length > MAX_PREVIEW_PATH) return null;
  return { theme: name, sitePath };
}

/**
 * The build input for a preview, with every uploaded theme's scripts off. Previews are served on the
 * admin's own origin under the admin path, where a theme script could call the admin API as the
 * signed-in person, so they never carry theme scripts, whatever the theme's switch says.
 */
const previewInput = async (env: Env): Promise<BuildInput> => ({ ...(await readBuildInput(env)), uploadedThemeScripts: [] });

/**
 * The build input as the site would be after a switch to `theme`, whose theme.json is `manifest`, with
 * the unsaved changes `userId` has made in that theme.
 */
async function inputInTheme(db: D1Database, input: BuildInput, theme: ThemeKey, manifest: ThemeManifest, userId: string): Promise<BuildInput> {
  const [from, choices, uploadedFonts, draft] = await Promise.all([manifestForKey(db, input.settings.appearance.theme), readThemeChoices(db), uploadedFontFamilies(db), readAppearanceDraft(db, userId)]);
  const change = { from, to: manifest, kept: choices[themeChoicesKey(theme)], uploadedFonts };
  const settings = settingsInTheme(input.settings, theme, change);
  if (draft?.appearance.theme !== theme) return { ...input, settings };
  const looks = new Map(draft.sections.map((look) => [look.path, look]));
  const sections = settings.reading.sections.map((section) => ({ ...section, ...looks.get(section.path) }));
  return { ...input, menus: draft.menus, settings: { ...settings, appearance: draft.appearance, reading: { ...settings.reading, sections } } };
}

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
  const page = await renderPagePreview(await inputInTheme(env.DB, await previewInput(env), target.theme, manifest, session.user.id), target.sitePath, previewStylesheetPrefix(adminPath, target.theme), assetLoader(env));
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
  const page = await renderEntryPreview(input, { ...working, publicationId: `preview:${entry.id}` }, previewStylesheetPrefix(adminPath), assetLoader(env), [previewLogOutPath(adminPath)]);
  return new Response(page.body, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": page.contentType } });
}

/**
 * One of the preview's two stylesheets, rendered on request from the same settings the preview page
 * reads: the live theme's for a draft preview, `theme`'s for a theme preview. A name that matches
 * neither sheet (the appearance changed since the page was drawn) answers 404, and reloading the
 * preview links the current ones.
 */
export async function servePreviewStylesheet(request: Request, env: Env, adminPath: string, path: string, theme: ThemeKey | null): Promise<Response> {
  const session = await previewer(request, env, adminPath);
  if (session instanceof Response) return session;
  const live = await previewInput(env);
  const manifest = theme && (await previewManifest(env.DB, theme));
  const input = theme && manifest ? await inputInTheme(env.DB, live, theme, manifest, session.user.id) : live;
  const css = (await previewStylesheets(input, previewStylesheetPrefix(adminPath, theme ?? undefined), assetLoader(env))).get(path);
  if (css === undefined) return messagePage(404, "Not found", "This stylesheet is no longer current. Reload the preview.");
  return new Response(request.method === "HEAD" ? null : css, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/css; charset=utf-8" } });
}
