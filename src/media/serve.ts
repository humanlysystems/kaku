// Serves /media/<key> from R2. Keys are fixed at upload, so every file is cached for a year. The
// stored Content-Type is the server's own, every file gets nosniff, and PDFs are downloads under a
// sandbox policy, so a file never runs as part of the site.

import { PUBLIC_HEADERS, SANDBOX_CSP } from "../http/headers";

const IMMUTABLE = "public, max-age=31536000, immutable";

/** The original's key for a sized copy (`<stem>-1200.webp`), or the key itself. */
const stemOf = (key: string): string => key.replace(/-(\d+)\.webp$/, "");

/**
 * Only a file with a library row that is not in the trash answers. A trashed file stops answering at
 * once rather than at the 30-day purge, so a file trashed by mistake (a CV, an invoice) cannot still
 * be fetched by anyone who has the address, and an object the purge could not delete after removing
 * its row stays hidden too. Sized copies follow their original. Trash only takes unused files, so no
 * published page loses an image.
 */
async function isInLibrary(db: D1Database, key: string): Promise<boolean> {
  // The key itself, or for a sized copy its original: the stem plus an extension, found between
  // "stem." and "stem/" so that another file whose name only starts with the stem never matches.
  const stem = stemOf(key);
  const row = await db
    .prepare("SELECT 1 FROM media WHERE trashed_at IS NULL AND (r2_key = ? OR (? <> ? AND r2_key > ? AND r2_key < ?)) LIMIT 1")
    .bind(key, stem, key, `${stem}.`, `${stem}/`)
    .first();
  return row !== null;
}

export async function serveMedia(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { ...PUBLIC_HEADERS, Allow: "GET, HEAD" } });
  const key = path.slice(1);
  if (!(await isInLibrary(env.DB, key))) return null;
  const object = await env.MEDIA.get(key, { onlyIf: request.headers });
  if (!object) return null;
  const headers = new Headers(PUBLIC_HEADERS);
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", IMMUTABLE);
  headers.set("X-Content-Type-Options", "nosniff");
  const contentType = object.httpMetadata?.contentType ?? "application/octet-stream";
  if (contentType === "application/pdf" || !contentType.startsWith("image/")) {
    headers.set("Content-Security-Policy", SANDBOX_CSP);
    if (!headers.has("Content-Disposition")) headers.set("Content-Disposition", "attachment");
  }
  // No body means the If-None-Match or If-Modified-Since precondition matched.
  if (!("body" in object)) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
