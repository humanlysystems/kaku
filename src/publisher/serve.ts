// Serves the public site from the live site version. A request reads the live pointer, loads that
// site version's list (it never changes, so it is held in memory for good, within a byte budget),
// matches the path and streams the object. Pages answer `no-cache` with the object's hash as ETag,
// so an unchanged page costs a 304; theme files are content-named and cached for a year.

import { PUBLISH } from "../config";
import { PUBLIC_FORM_HEADERS, PUBLIC_HEADERS } from "../http/headers";
import { livePointer } from "./pointer";
import { readVersionList } from "./build";
import { OBJECT_PREFIX, type ListedObject, type VersionList } from "./version";

const lists = new Map<string, { list: VersionList; bytes: number }>();
let heldBytes = 0;

/** Keeps the list in memory, dropping the oldest ones past the budget. Map order is insertion order. */
function remember(versionId: string, list: VersionList): void {
  const bytes = JSON.stringify(list).length;
  lists.set(versionId, { list, bytes });
  heldBytes += bytes;
  for (const [key, held] of lists) {
    if (heldBytes <= PUBLISH.routeCacheBytes || key === versionId) break;
    lists.delete(key);
    heldBytes -= held.bytes;
  }
}

async function listFor(env: Env, versionId: string): Promise<VersionList | null> {
  const held = lists.get(versionId);
  if (held) return held.list;
  const list = await readVersionList(env, versionId);
  if (list) remember(versionId, list);
  return list;
}

const NO_CACHE = { ...PUBLIC_HEADERS, "Cache-Control": "no-cache" };
const IMMUTABLE = "public, max-age=31536000, immutable";

async function serveObject(request: Request, env: Env, object: ListedObject, status: number): Promise<Response> {
  const etag = `"${object.key.slice(object.key.lastIndexOf("/") + 1)}"`;
  const headers: Record<string, string> = { ...NO_CACHE, ...(object.forms ? PUBLIC_FORM_HEADERS : {}), "Content-Type": object.type, ETag: etag, ...(object.immutable ? { "Cache-Control": IMMUTABLE } : {}) };
  if (status === 200 && request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  const body = await env.MEDIA.get(object.key);
  if (!body) {
    console.error(JSON.stringify({ message: "listed object missing", key: object.key }));
    return new Response("This page is unavailable right now.", { status: 503, headers: { ...NO_CACHE, "Content-Type": "text/plain; charset=utf-8", "Retry-After": "30" } });
  }
  return new Response(request.method === "HEAD" ? null : body.body, { status, headers });
}

/** A theme file's public name: the first 20 hex characters of its content hash and an extension. */
const THEME_FILE = /^\/_kaku\/site\/([0-9a-f]{20})\.([a-z0-9]{1,8})$/;

/**
 * The types a retained theme file may be served as, by extension. Only these are answered by name:
 * the stored object must carry exactly this type, so a page or any other object whose hash happens
 * to share the prefix is never served under a theme file's name.
 */
const THEME_FILE_TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

/**
 * A theme file the live site version does not list, found by its content name. After a switch, a
 * visitor holding the previous version's HTML still asks for that version's stylesheets and fonts;
 * their objects stay in R2 until the Publisher's clean-up deletes them, and the name is the content
 * hash, so the object is the right one whichever version listed it. Null once it is gone.
 */
async function retainedThemeFile(request: Request, env: Env, path: string): Promise<Response | null> {
  const match = THEME_FILE.exec(path);
  const expectedType = match ? THEME_FILE_TYPES[match[2]!] : undefined;
  if (!match || !expectedType) return null;
  // The object key is the full hash, plus `.g<n>` when a name was retired, so the prefix finds it.
  const listing = await env.MEDIA.list({ prefix: `${OBJECT_PREFIX}${match[1]}`, limit: 10, include: ["httpMetadata"] });
  const candidate = listing.objects.find((object) => object.httpMetadata?.contentType === expectedType);
  if (!candidate) return null;
  const etag = `"${candidate.key.slice(candidate.key.lastIndexOf("/") + 1)}"`;
  const headers = { ...PUBLIC_HEADERS, "Content-Type": expectedType, ETag: etag, "Cache-Control": IMMUTABLE };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  const body = await env.MEDIA.get(candidate.key);
  return body ? new Response(request.method === "HEAD" ? null : body.body, { status: 200, headers }) : null;
}

const emptySite = () =>
  new Response("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Nothing here yet</title><p>Nothing is published here yet.</p></html>", {
    status: 404,
    headers: { ...NO_CACHE, "Content-Type": "text/html; charset=utf-8" },
  });

/** Answers a public request: page, then an old address kept as a redirect, then the 404 page. */
export async function servePublic(request: Request, env: Env, path: string, rawPath: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { ...NO_CACHE, Allow: "GET, HEAD" } });
  // A trailing slash goes to the address without one, so each page has one address.
  if (rawPath.length > 1 && rawPath.endsWith("/")) return new Response(null, { status: 301, headers: { ...NO_CACHE, Location: path } });
  const { versionId } = await livePointer(env);
  const list = versionId ? await listFor(env, versionId) : null;
  if (!list) return emptySite();
  const object = list.paths[path];
  if (object) return serveObject(request, env, object, 200);
  const redirect = list.redirects[path];
  if (redirect) return new Response(null, { status: redirect.code, headers: { ...NO_CACHE, Location: redirect.to } });
  const retained = await retainedThemeFile(request, env, path);
  if (retained) return retained;
  return serveObject(request, env, list.notFound, 404);
}

/** Drops the lists held in this isolate. Used by tests. */
export const forgetLists = (): void => {
  lists.clear();
  heldBytes = 0;
};
