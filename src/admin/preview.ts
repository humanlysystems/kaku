// The draft preview at <admin>/preview/:entryId: the entry's working copy drawn by the live theme
// with the live settings, through the same render code as the Publisher. It is opened in a new tab
// from the editor, so every answer is a small HTML page rather than the API's JSON.

import { OWNER_PASSKEY_GRACE_MS } from "../config";
import { assertMayEdit } from "../api/entries";
import { can } from "../auth/permissions";
import { mustAddPasskey, readSession, type Session } from "../auth/sessions";
import { type EntryRow, getEntry } from "../content/entries";
import { publicationData } from "../content/publish";
import { PREVIEW_HEADERS } from "../http/headers";
import { HttpError, htmlResponse } from "../http/respond";
import { html } from "../lib/html";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { readBuildInput } from "../publisher/build";
import { previewStylesheets, renderEntryPreview } from "../render/site";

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

/** The person previewing, or the page that says why they cannot. */
async function previewer(request: Request, env: Env, adminPath: string): Promise<Session | Response> {
  const session = await readSession(env.DB, request);
  if (!session) return messagePage(401, "Sign in to preview", "Previews show unpublished text, so they need a sign-in.", { href: adminPath, label: "Sign in" });
  if (mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS) || !can(session.user.role, "write_own")) return messagePage(403, "No preview", "You do not have permission to preview this.");
  return session;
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
  const input = await readBuildInput(env);
  const now = nowIso();
  const working = await publicationData(env.DB, entry, await entryAuthorName(env.DB, entry), entry.published_at ?? entry.scheduled_for ?? now, now);
  const page = await renderEntryPreview(input, { ...working, publicationId: `preview:${entry.id}` }, previewStylesheetPrefix(adminPath));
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
  const css = (await previewStylesheets(await readBuildInput(env), previewStylesheetPrefix(adminPath))).get(path);
  if (css === undefined) return messagePage(404, "Not found", "This stylesheet is no longer current. Reload the preview.");
  return new Response(request.method === "HEAD" ? null : css, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/css; charset=utf-8" } });
}
