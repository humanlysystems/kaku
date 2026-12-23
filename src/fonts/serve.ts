// Serves an uploaded font from R2 at /_kaku/uploaded-fonts/<id>/<style>.woff2, from the site's own
// address. The admin's previews and the draft preview link these; published site versions carry their
// own content-named copies. A file never changes under its address (a new upload gets a new id), so
// it is cached for a year.

import { PUBLIC_HEADERS } from "../http/headers";
import { keyForFontSource } from "./fonts";

const IMMUTABLE = "public, max-age=31536000, immutable";

/** Null when the address is not an uploaded font's or the file is gone. */
export async function serveUploadedFont(request: Request, env: Env, path: string): Promise<Response | null> {
  const key = keyForFontSource(path);
  if (!key || (request.method !== "GET" && request.method !== "HEAD")) return null;
  const object = await env.MEDIA.get(key);
  if (!object) return null;
  const headers = { ...PUBLIC_HEADERS, "Content-Type": "font/woff2", "Cache-Control": IMMUTABLE, ETag: object.httpEtag };
  if (request.headers.get("If-None-Match") === object.httpEtag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
