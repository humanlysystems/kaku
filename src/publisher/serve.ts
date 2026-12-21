// Serves the public site from the live site version. A request reads the live pointer, loads that
// site version's list (it never changes, so it is held in memory for good, within a byte budget),
// matches the path and streams the object. Pages answer `no-cache` with the object's hash as ETag,
// so an unchanged page costs a 304; theme files are content-named and cached for a year.

import { PUBLISH } from "../config";
import { PUBLIC_HEADERS } from "../http/headers";
import { livePointer } from "./pointer";
import { readVersionList } from "./build";
import type { ListedObject, VersionList } from "./version";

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
  const headers: Record<string, string> = { ...NO_CACHE, "Content-Type": object.type, ETag: etag, ...(object.immutable ? { "Cache-Control": IMMUTABLE } : {}) };
  if (status === 200 && request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  const body = await env.MEDIA.get(object.key);
  if (!body) {
    console.error(JSON.stringify({ message: "listed object missing", key: object.key }));
    return new Response("This page is unavailable right now.", { status: 503, headers: { ...NO_CACHE, "Content-Type": "text/plain; charset=utf-8", "Retry-After": "30" } });
  }
  return new Response(request.method === "HEAD" ? null : body.body, { status, headers });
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
  return serveObject(request, env, list.notFound, 404);
}

/** Drops the lists held in this isolate. Used by tests. */
export const forgetLists = (): void => {
  lists.clear();
  heldBytes = 0;
};
