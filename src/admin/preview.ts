import { previews } from "../lib/render-capacity";
import { readerHead } from "../publisher/reader-index";
import { readerPage } from "../publisher/reader-page";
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
import { assetLoader, draftMedia, readPreviewInput, readStyleInput } from "../publisher/build";
import { drawPreview, previewStylesheets, renderEntryPreview, renderPagePreview } from "../render/site";
import { type AppearanceDraft, type DraftRef, readAppearanceDraft } from "../db/appearance-drafts";
import { THEME_NAMES, type ThemeKey } from "../db/settings";
import { livePointer } from "../publisher/pointer";
import { matchPath, readContent } from "../publisher/serve";
import { pageInput } from "../publisher/snapshot";
import { changesInTheme } from "../publisher/look";
import { manifestFor } from "../../themes/manifests";
import type { ThemeManifest } from "../render/types";
import { isUploadedThemeKey } from "../theme-upload/keys";
import { uploadedManifest } from "../theme-upload/store";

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

/** What a theme preview draws: a theme, with the unsaved changes of one draft when there is one. */
export interface PreviewLook {
  theme: ThemeKey;
  draft?: DraftRef;
}

/** The look as preview addresses carry it: `night`, or `night@<draft>.<revision>`. */
const lookName = ({ theme, draft }: PreviewLook): string => (draft ? `${theme}@${draft.id}.${draft.revision}` : theme);

function lookNamed(name: string): PreviewLook | null {
  const match = /^([a-z0-9-]+)(?:@([0-9a-f]{32})\.([1-9][0-9]{0,8}))?$/.exec(name);
  if (!match || !isThemeKey(match[1]!)) return null;
  return { theme: match[1], ...(match[2] ? { draft: { id: match[2], revision: Number(match[3]) } } : {}) };
}

/**
 * Where the preview's stylesheets live: under the admin, so only a signed-in person reaches them. A
 * theme preview's address names its look, so answering it renders that theme and draft and no other.
 */
export const previewStylesheetPrefix = (adminPath: string, look?: PreviewLook): string => `${adminPath}/preview-styles/${look ? `${lookName(look)}/` : ""}`;

/** The look a preview stylesheet address names (null for the live theme, in a draft preview), or null when `path` is not one. */
export function previewStylesheetTarget(path: string, adminPath: string): { look: PreviewLook | null } | null {
  const prefix = previewStylesheetPrefix(adminPath);
  const match = path.startsWith(prefix) ? /^(?:([^/]+)\/)?[0-9a-f]{20}\.css$/.exec(path.slice(prefix.length)) : null;
  if (!match) return null;
  const name = match[1];
  if (name === undefined) return { look: null };
  const look = lookNamed(name);
  return look && { look };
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

/** The look and site address when `path` is a theme preview address under the admin, otherwise null. */
export function themePreviewTarget(path: string, adminPath: string): (PreviewLook & { sitePath: string }) | null {
  const prefix = `${adminPath}${THEME_PREVIEW_SEGMENT}`;
  if (!path.startsWith(prefix)) return null;
  const rest = path.slice(prefix.length);
  const slash = rest.indexOf("/");
  const name = slash === -1 ? rest : rest.slice(0, slash);
  const sitePath = slash === -1 ? "/" : rest.slice(slash).replace(/(.)\/+$/, "$1");
  const look = lookNamed(name);
  return look && sitePath.length <= MAX_PREVIEW_PATH ? { ...look, sitePath } : null;
}

/**
 * A preview's input, with every uploaded theme's scripts off. Previews are served on the
 * admin's own origin under the admin path, where a theme script could call the admin API as the
 * signed-in person, so they never carry theme scripts, whatever the theme's switch says.
 */
const withoutThemeScripts = <Input extends object>(input: Input): Input & { uploadedThemeScripts: string[] } => ({ ...input, uploadedThemeScripts: [] });

/** The draft the look names, null when it names none, or "gone" when it is not this person's draft for that theme any more. */
async function draftOf(db: D1Database, userId: string, { theme, draft }: PreviewLook): Promise<AppearanceDraft | null | "gone"> {
  if (!draft) return null;
  const found = await readAppearanceDraft(db, userId, draft);
  return found?.appearance.theme === theme ? found : "gone";
}

/** The manifest of a theme to preview: a bundled one, or any stored version of an uploaded one, installed or only checked. */
const previewManifest = async (db: D1Database, theme: ThemeKey): Promise<ThemeManifest | null> => (isUploadedThemeKey(theme) ? uploadedManifest(db, theme) : manifestFor(theme));

/**
 * Points each link to another page of the site at the same page in the preview, so clicking around
 * stays in the theme being previewed. Links to files (an address with an extension), media, Kaku's
 * own assets and the admin are left alone, and so are links to other sites.
 */
export function keepLinksInPreview(page: string, adminPath: string, look: PreviewLook): string {
  const prefix = `${adminPath}${THEME_PREVIEW_SEGMENT}${lookName(look)}`;
  return page.replace(/(<a\b[^>]*?\shref=")(\/(?!\/)[^"]*)"/g, (match, start: string, target: string) => {
    const address = target.split(/[?#]/, 1)[0] ?? "";
    const isFile = /\.[a-z0-9]{1,8}$/i.test(address.slice(address.lastIndexOf("/")));
    if (isFile || address === adminPath || address.startsWith(`${adminPath}/`) || address.startsWith("/media/") || address.startsWith("/_kaku/")) return match;
    return `${start}${prefix}${target === "/" ? "" : target}"`;
  });
}

export async function serveThemePreview(request: Request, env: Env, adminPath: string, target: PreviewLook & { sitePath: string }): Promise<Response> {
  const session = await previewer(request, env, adminPath, "menus_theme");
  if (session instanceof Response) return session;
  if (!(await rateLimit(env, "preview", [{ user: session.user.id }]))) return messagePage(429, "Too many previews", "Too many previews in the last hour. Wait a while and try again.");
  return previews.run(() => serveThemePreviewPage(session, request, env, adminPath, target), request.signal);
}

async function serveThemePreviewPage(session: Session, request: Request, env: Env, adminPath: string, target: PreviewLook & { sitePath: string }): Promise<Response> {
  const manifest = await previewManifest(env.DB, target.theme);
  if (!manifest) return messagePage(404, "Not found", "This theme is not on the site. It may have been deleted.");
  const draft = await draftOf(env.DB, session.user.id, target);
  if (draft === "gone") return messagePage(410, "Preview ended", "These unsaved changes are no longer kept. Open the preview again from Appearance.");
  const style = await readStyleInput(env);
  const changes = await changesInTheme(env.DB, style, target.theme, manifest, draft);
  if (!draft) {
    // A just-saved menu can still be waiting for activation. A preview
    // belongs to the signed-in editor and should already show those links.
    const rows = await env.DB.prepare("SELECT location, items_json FROM menus").all<{ location: "header" | "footer"; items_json: string }>();
    changes.menus = { header: [], footer: [] };
    for (const row of rows.results) changes.menus[row.location] = JSON.parse(row.items_json);
  }
  const path = target.sitePath;
  const prefix = previewStylesheetPrefix(adminPath, target);
  const head = await readerHead(env.DB);
  const version = head ? null : (await livePointer(env)).versionId;
  const match = version ? await matchPath(env, version, path) : null;
  const window = match?.object?.page;
  const resized = changes.settings.reading.sections.some((section, i) => section.perPage !== style.settings.reading.sections[i]?.perPage);
  let page;
  if (head) {
    const current = await readerPage(env, head, path, { ...style, ...changes });
    page = await renderPagePreview(withoutThemeScripts(current.input), path, prefix, assetLoader(env), {
      path,
      window: current.window,
      facts: current.facts,
      preview: true,
    });
  } else if (match?.content && window && !resized) {
    const { input, facts } = await pageInput(match.content, { input: { ...match.design?.input, ...style, ...changes } }, path, window, readContent(env));
    page = await renderPagePreview(withoutThemeScripts(input), path, prefix, assetLoader(env), {
      path,
      window,
      facts,
      preview: true,
      design: { stylesheets: [], assetUrls: {} },
    });
  } else {
    // Before the first snapshot, or when a new page size changes the window.
    const source = await readPreviewInput(env);
    page = await drawPreview(source, (input) => renderPagePreview(withoutThemeScripts({ ...input, ...changes }), path, prefix, assetLoader(env)));
  }
  return new Response(request.method === "HEAD" ? null : keepLinksInPreview(page.body, adminPath, target), { status: page.found ? 200 : 404, headers: { ...THEME_PREVIEW_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
}

/** The byline a publication of this entry carries: the name of the person who created it. */
const entryAuthorName = async (db: D1Database, entry: EntryRow): Promise<string> =>
  (await db.prepare("SELECT name FROM users WHERE id = ?").bind(entry.created_by).first<{ name: string }>())?.name ?? "";

export async function servePreview(request: Request, env: Env, adminPath: string, entryId: string): Promise<Response> {
  const session = await previewer(request, env, adminPath);
  if (session instanceof Response) return session;
  // Each preview reads the site's entries without their texts and draws a page, so one person cannot run it without bound.
  if (!(await rateLimit(env, "preview", [{ user: session.user.id }]))) return messagePage(429, "Too many previews", "Too many previews in the last hour. Wait a while and try again.");
  const entry = await getEntry(env.DB, entryId);
  if (!entry) return messagePage(404, "Not found", "There is no entry with this address. It may have been moved to trash.");
  try {
    assertMayEdit(session, entry);
  } catch (error) {
    if (error instanceof HttpError) return messagePage(403, "No preview", "You do not have permission to preview this.");
    throw error;
  }
  return previews.run(() => servePreviewPage(entry, request, env, adminPath), request.signal);
}

async function servePreviewPage(entry: EntryRow, request: Request, env: Env, adminPath: string): Promise<Response> {
  // The build input carries the published settings, menus, entries and comments, plus the current
  // media, so a cover uploaded since the last publish shows too.
  const now = nowIso();
  const working = await publicationData(env.DB, entry, await entryAuthorName(env.DB, entry), entry.published_at ?? entry.scheduled_for ?? now, now);
  const editing = new URL(request.url).searchParams.has("writing");
  const draw = (input: import("../render/input").BuildInput) => renderEntryPreview(withoutThemeScripts(input), { ...working, publicationId: `preview:${entry.id}` }, previewStylesheetPrefix(adminPath), assetLoader(env), editing ? [] : [previewLogOutPath(adminPath)], editing);
  const head = await readerHead(env.DB);
  const version = head ? null : (await livePointer(env)).versionId;
  const route = version && (await matchPath(env, version, entry.public_path));
  let page;
  if (head) {
    const [{ input }, media, style] = await Promise.all([
      readerPage(env, head, entry.public_path),
      draftMedia(env.DB, entry.id, working.cover_media_id),
      readStyleInput(env),
    ]);
    Object.assign(input, style);
    Object.assign(input.media, media);
    page = await draw(input);
  } else if (route && route.content) {
    // Writing needs the article layout, a few neighbours and the current
    // cover. Keep the replacement working copy out of all immutable caches.
    const window = route.object?.page ?? { ids: [], section: working.section ?? undefined };
    const [style, media] = await Promise.all([readStyleInput(env), draftMedia(env.DB, entry.id, working.cover_media_id)]);
    const { input } = await pageInput(route.content, { input: { ...route.design?.input, ...style } }, entry.public_path, window, readContent(env));
    Object.assign(input.media, media);
    page = await draw(input);
  } else {
    page = await drawPreview(await readPreviewInput(env, entry.id), draw);
  }
  return new Response(page.body, { status: 200, headers: { ...(editing ? THEME_PREVIEW_HEADERS : PREVIEW_HEADERS), "Content-Type": page.contentType } });
}

/**
 * One of the preview's two stylesheets, rendered on request from the same settings the preview page
 * reads: the live theme's for a draft preview, the look's for a theme preview. A name that matches
 * neither sheet (the appearance changed since the page was drawn) answers 404, and reloading the
 * preview links the current ones.
 */
export async function servePreviewStylesheet(request: Request, env: Env, adminPath: string, path: string, look: PreviewLook | null): Promise<Response> {
  const session = await previewer(request, env, adminPath);
  if (session instanceof Response) return session;
  return previews.run(() => servePreviewStylesheetPage(session, request, env, adminPath, path, look), request.signal);
}

async function servePreviewStylesheetPage(session: Session, request: Request, env: Env, adminPath: string, path: string, look: PreviewLook | null): Promise<Response> {
  const live = withoutThemeScripts(await readStyleInput(env));
  const manifest = look && (await previewManifest(env.DB, look.theme));
  const draft = look && (await draftOf(env.DB, session.user.id, look));
  const input = look && manifest && draft !== "gone" ? { ...live, ...(await changesInTheme(env.DB, live, look.theme, manifest, draft)) } : live;
  const css = (await previewStylesheets(input, previewStylesheetPrefix(adminPath, look ?? undefined), assetLoader(env))).get(path);
  if (css === undefined) return messagePage(404, "Not found", "This stylesheet is no longer current. Reload the preview.");
  return new Response(request.method === "HEAD" ? null : css, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/css; charset=utf-8" } });
}
