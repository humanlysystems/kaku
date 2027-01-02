import { logFailure } from "./lib/log";
import { readerHead } from "./publisher/reader-index";
import { requestRedraw } from "./publisher/serve";
import { RENDERER_REVISION } from "../themes/revision.generated";
import { serveReader } from "./publisher/reader";
// Routes one request: Kaku's assets, the admin API, the admin app, media, or the public site.

import { addressRedirect, atAddress, keepVisitedAddress } from "./address";
import { mayShowTools, toolsPath, toolsStyle, withWritingTools } from "./admin/writing";
import { adminShell } from "./admin/shell";
import { previewEntryId, previewStylesheetTarget, servePreview, servePreviewStylesheet, serveThemePreview, themePreviewTarget } from "./admin/preview";
import { previewLogOutPath, servePreviewLogOut } from "./admin/preview-log-out";
import { handleApi } from "./api/index";
import { FORMS_PAUSED, maintenanceOn } from "./publisher/maintenance";
import { ADMIN_HEADERS, PUBLIC_HEADERS, withHeaders } from "./http/headers";
import { errorResponse, htmlResponse } from "./http/respond";
import { html } from "./lib/html";
import { isUnderPath, normalizePath, PathError } from "./lib/paths";
import { serveMedia } from "./media/serve";
import { type LivePointer, livePointer, PointerUnavailable } from "./publisher/pointer";
import { serveKnownThemeFile, servePublic, unavailable } from "./publisher/serve";
import { serveSearch } from "./publisher/search";
import { serveUploadedFont } from "./fonts/serve";
import { UPLOADED_FONT_PREFIX } from "./fonts/fonts";
import { STARTER_THEME_PATH, UPLOADED_THEME_PREFIX } from "./theme-upload/keys";
import { serveUploadedThemeFile } from "./theme-upload/serve";
import { SEARCH_PATH } from "./render/search";
import { handleCommentForm } from "./forms/comment";
import { handleContactForm } from "./forms/contact";
import { handleNewsletterForm } from "./forms/newsletter";
import { NEWSLETTER_FORM_ACTION } from "./render/newsletter";
import { cheapFormRefusal } from "./forms/common";
import { COMMENT_FORM_ACTION, CONTACT_FORM_ACTION } from "./render/comments";

/** The public forms: the only paths outside the admin that accept a POST. handleRequest checks the method, origin and size first. */
const FORM_HANDLERS = new Map<string, (request: Request, env: Env) => Promise<Response>>([
  [COMMENT_FORM_ACTION, handleCommentForm],
  [CONTACT_FORM_ACTION, handleContactForm],
  [NEWSLETTER_FORM_ACTION, handleNewsletterForm],
]);

/**
 * Files the assets service answers: the admin bundle, the favicons, the font sources and the bundled
 * themes' files (fonts, pictures and scripts under /_kaku/themes/<name>/). Theme files under
 * /_kaku/site/ belong to a site version and come from R2; the Publisher copies these sources into
 * each site version, and the draft preview links them directly, so a preview has its fonts before
 * any site version holds them.
 */
const ASSET_PATHS = ["/_kaku/admin/", "/_kaku/fonts/", "/_kaku/themes/", STARTER_THEME_PATH, "/favicon.ico", "/favicon-light-32.png", "/favicon-dark-32.png", "/apple-touch-icon.png"];
export const isAssetPath = (path: string): boolean => ASSET_PATHS.some((prefix) => (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix));

const notFoundPage = () =>
  htmlResponse(html`<!doctype html><html lang="en"><meta charset="utf-8"><title>Not found</title><p>There is no page at this address.</p></html>`, 404, { ...PUBLIC_HEADERS, "Cache-Control": "no-cache" });

export async function handleRequest(request: Request, workerEnv: Env, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  const url = new URL(request.url);
  const toHttps = addressRedirect(url);
  if (toHttps) return withHeaders(toHttps, PUBLIC_HEADERS);
  // From here on the site's address is the one this request came to (src/address.ts).
  const env = atAddress(workerEnv, url.origin);
  if (url.pathname === toolsPath) return withHeaders(toolsStyle(), PUBLIC_HEADERS);
  if (isAssetPath(url.pathname)) return withHeaders(await env.ASSETS.fetch(request), PUBLIC_HEADERS);
  let path: string;
  try {
    path = normalizePath(url.pathname);
  } catch (error) {
    if (error instanceof PathError) return notFoundPage();
    throw error;
  }
  const formHandler = FORM_HANDLERS.get(path);
  if (formHandler) {
    const refusal = cheapFormRefusal(request, env.SITE_ORIGIN);
    if (refusal) return refusal;
    if (await maintenanceOn(env)) return new Response(FORMS_PAUSED, { status: 503, headers: { ...PUBLIC_HEADERS, "Cache-Control": "no-store", "Retry-After": "600" } });
    return formHandler(request, env);
  }
  // These addresses are reserved, so the admin is never at one, and none of them depends on the live version.
  if (isUnderPath(path, "/media") && path !== "/media") return (await serveMedia(request, env, path)) ?? notFoundPage();
  if (path.startsWith(UPLOADED_FONT_PREFIX)) return (await serveUploadedFont(request, env, path)) ?? notFoundPage();
  // The raw address, not the lowercased one: a theme's file names keep their case. fileForSource checks every character.
  if (path.startsWith(UPLOADED_THEME_PREFIX)) return (await serveUploadedThemeFile(request, env, url.pathname)) ?? notFoundPage();
  const themeFile = await serveKnownThemeFile(request, env, path);
  if (themeFile) return themeFile;
  let head;
  try {
    head = await readerHead(env.DB);
  } catch (error) {
    logFailure("published_revision_read_failed", error);
    return unavailable();
  }
  if (head) {
    if (head.renderer !== RENDERER_REVISION) ctx.waitUntil(requestRedraw(env, head.revision));
    const redirect = addressRedirect(url, head.origin);
    if (redirect) return withHeaders(redirect, PUBLIC_HEADERS);
    if (head.origin !== url.origin) ctx.waitUntil(keepVisitedAddress(workerEnv, url.origin, await livePointer(env)));
    if (isUnderPath(path, head.admin)) return handleAdmin(request, env, ctx, url, head.admin, path);
    const writing = mayShowTools(request);
    const fresh = writing ? new Request(request) : request;
    if (writing) fresh.headers.delete("If-None-Match");
    try {
      const page = await serveReader(fresh, env, ctx, path, head);
      if (!writing) return page;
      const entry = await env.DB.prepare("SELECT entry FROM reader_entries WHERE slot=? AND path=?").bind(head.slot, path).first<string>("entry");
      return withWritingTools(request, env, page, path, head.admin, null, entry).catch(() => page);
    } catch (error) {
      logFailure("published_page_read_failed", error);
      return unavailable();
    }
  }
  let live: LivePointer;
  try {
    live = await livePointer(env);
  } catch (error) {
    if (error instanceof PointerUnavailable) return unavailable();
    throw error;
  }
  // A site updated from 1.2 has no address in its live version yet, but its wrangler.jsonc still names one.
  const toDomain = addressRedirect(url, live.origin ?? workerEnv.SITE_ORIGIN);
  if (toDomain) return withHeaders(toDomain, PUBLIC_HEADERS);
  if (live.origin !== url.origin) {
    const keeping = keepVisitedAddress(workerEnv, url.origin, live);
    // The first build and the first mail need the address, so until a version names one it is kept before anything else happens.
    if (live.origin) ctx.waitUntil(keeping);
    else await keeping;
  }
  if (isUnderPath(path, live.adminPath)) return handleAdmin(request, env, ctx, url, live.adminPath, path);
  if (path === SEARCH_PATH) return (await serveSearch(request, env, url, live, ctx)) ?? servePublic(request, env, ctx, path, url.pathname, live);
  if (mayShowTools(request)) {
    const fresh = new Request(request);
    fresh.headers.delete("If-None-Match");
    const page = await servePublic(fresh, env, ctx, path, url.pathname, live);
    return withWritingTools(request, env, page, path, live.adminPath, live.versionId).catch(() => page);
  }
  return servePublic(request, env, ctx, path, url.pathname, live);
}

async function handleAdmin(request: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">, url: URL, adminPath: string, path: string): Promise<Response> {
  try {
    const apiPrefix = `${adminPath}/api`;
    if (isUnderPath(path, apiPrefix)) return withHeaders(await handleApi(request, env, ctx, url, adminPath, path.slice(apiPrefix.length) || "/"), ADMIN_HEADERS);
    if (request.method !== "GET" && request.method !== "HEAD") return withHeaders(new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } }), ADMIN_HEADERS);
    if (path === previewLogOutPath(adminPath)) return servePreviewLogOut(request);
    const previewId = previewEntryId(path, adminPath);
    if (previewId) return await servePreview(request, env, adminPath, previewId);
    const stylesheet = previewStylesheetTarget(path, adminPath);
    if (stylesheet) return await servePreviewStylesheet(request, env, adminPath, path, stylesheet.look);
    const themePreview = themePreviewTarget(path, adminPath);
    if (themePreview) return await serveThemePreview(request, env, adminPath, themePreview);
    // Redirect documents only. API requests and opaque preview paths have their own routing.
    if (url.pathname.includes("//")) {
      const address = new URL(url);
      address.pathname = url.pathname.replace(/\/{2,}/g, "/");
      return new Response(null, { status: 308, headers: { ...ADMIN_HEADERS, Location: address.href } });
    }
    return adminShell(adminPath);
  } catch (error) {
    return withHeaders(errorResponse(error), ADMIN_HEADERS);
  }
}
