// Serves an uploaded theme's pictures, fonts and screenshot from R2 at
// /_kaku/uploaded-themes/<theme>/<version>/<path>, from the site's own address. The admin's theme
// cards and the previews link these; published site versions carry their own content-named copies.
// Scripts, stylesheets, templates, the bundle and the zip are never answered here, and every file is
// sent with its type from a fixed table and nosniff, so nothing from a theme runs from this address.
// A version's files never change, so they are cached for a year.

import { PUBLIC_HEADERS } from "../http/headers";
import { fileForSource, fileKey } from "./keys";

const IMMUTABLE = "public, max-age=31536000, immutable";
const SERVED_TYPES: Record<string, string> = { woff2: "font/woff2", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif" };

/** Null when the address is not an uploaded theme's file, is not a type served here, or the file is gone. */
export async function serveUploadedThemeFile(request: Request, env: Env, rawPath: string): Promise<Response | null> {
  const file = fileForSource(rawPath);
  const extension = file ? file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase() : "";
  const contentType = file && Object.hasOwn(SERVED_TYPES, extension) ? SERVED_TYPES[extension] : undefined;
  if (!file || !contentType || (request.method !== "GET" && request.method !== "HEAD")) return null;
  const object = await env.MEDIA.get(fileKey(file.ref, file.path));
  if (!object) return null;
  const headers = { ...PUBLIC_HEADERS, "Content-Type": contentType, "Cache-Control": IMMUTABLE, ETag: object.httpEtag };
  if (request.headers.get("If-None-Match") === object.httpEtag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
