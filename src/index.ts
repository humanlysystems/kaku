// Kaku Worker entry point: routes each request to Kaku's own assets, the admin, media or the public
// site, and exports the Durable Objects, the queue consumers and the Cron Trigger.

import { DEFAULT_ADMIN_PATH } from "./config";
import { ADMIN_HEADERS, PUBLIC_HEADERS, withHeaders } from "./http/headers";
import { errorResponse, htmlResponse } from "./http/respond";
import { html } from "./lib/html";
import { isUnderPath } from "./lib/paths";

export { Limiter } from "./limiter";
export { Publisher } from "./publisher/publisher";

/** Files the assets service answers: Kaku's own admin bundle and fonts, and the favicons. */
const ASSET_PATHS = ["/_kaku/", "/favicon.ico", "/favicon-light-32.png", "/favicon-dark-32.png", "/apple-touch-icon.png"];

const isAssetPath = (path: string): boolean => ASSET_PATHS.some((prefix) => (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix));

async function handleFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (isAssetPath(url.pathname)) return withHeaders(await env.ASSETS.fetch(request), PUBLIC_HEADERS);
  if (isUnderPath(url.pathname, DEFAULT_ADMIN_PATH)) {
    // Deferred: sign-in and the admin app arrive in the next milestones; the address answers now so
    // its headers can be checked.
    return htmlResponse(html`<!doctype html><title>Kaku</title><p>The admin is not set up yet.</p>`, 503, ADMIN_HEADERS);
  }
  // Deferred: public pages are served from the live site version once publishing exists.
  return htmlResponse(html`<!doctype html><title>Not found</title><p>There is no page at this address.</p>`, 404, { ...PUBLIC_HEADERS, "Cache-Control": "no-cache" });
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await handleFetch(request, env);
    } catch (error) {
      return withHeaders(errorResponse(error), PUBLIC_HEADERS);
    }
  },
} satisfies ExportedHandler<Env>;
