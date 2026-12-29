// The one script of a draft preview. Logging out clears every open admin tab, and a preview shows
// unpublished text too, so it goes with them. The script holds nothing private and needs no sign-in.

import { SESSION_CHANNEL } from "../config";
import { ADMIN_HEADERS } from "../http/headers";

export const previewLogOutPath = (adminPath: string): string => `${adminPath}/preview-log-out.js`;

/**
 * Empties the page at once, then loads it again: the server answers with "Sign in to preview". A tab
 * the browser kept for Back missed the message, so it is loaded again when it is shown.
 */
export const PREVIEW_LOG_OUT_SCRIPT = `(() => {
  const clear = () => { document.documentElement.replaceChildren(); location.reload(); };
  new BroadcastChannel(${JSON.stringify(SESSION_CHANNEL)}).onmessage = clear;
  addEventListener("pageshow", (event) => { if (event.persisted) clear(); });
})();
`;

export const servePreviewLogOut = (request: Request): Response =>
  new Response(request.method === "HEAD" ? null : PREVIEW_LOG_OUT_SCRIPT, { headers: { ...ADMIN_HEADERS, "Content-Type": "text/javascript; charset=utf-8" } });
