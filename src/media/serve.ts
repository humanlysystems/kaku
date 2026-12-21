// Serves /media/<key> from R2. Keys are fixed at upload, so every file is cached for a year. The
// stored Content-Type is the server's own, every file gets nosniff, and PDFs are downloads under a
// sandbox policy, so a file never runs as part of the site.

import { PUBLIC_HEADERS, SANDBOX_CSP } from "../http/headers";

const IMMUTABLE = "public, max-age=31536000, immutable";

export async function serveMedia(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { ...PUBLIC_HEADERS, Allow: "GET, HEAD" } });
  const key = path.slice(1);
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
