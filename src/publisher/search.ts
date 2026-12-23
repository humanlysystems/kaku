// The /search page: the Worker reads the live site version's search index and its search page, and
// writes the form and the results for the query into the page (src/render/search.ts). The public path
// still never touches D1, and the page works without scripts.

import { publicPageHeaders } from "../http/headers";
import { parseSearchIndex, searchPage } from "../search/index";
import type { SearchIndex } from "../search/tools";
import { SEARCH_INDEX_PATH, SEARCH_MARKER, SEARCH_PATH, searchPageHtml } from "../render/search";
import { livePointer } from "./pointer";
import { matchPath, NO_CACHE, serveObject } from "./serve";
import type { ListedObject } from "./version";

/**
 * Parsed indexes and search pages by object key. Both are content-named, so a held copy is always
 * right; only the newest few are kept, since only the live site version's are asked for.
 */
const HELD_FILES = 4;
const held = new Map<string, SearchIndex | string>();

async function readHeld<T extends SearchIndex | string>(env: Env, object: ListedObject, parse: (text: string) => T | null): Promise<T | null> {
  const kept = held.get(object.key);
  if (kept !== undefined) return kept as T;
  const body = await env.MEDIA.get(object.key);
  const value = body ? parse(await body.text()) : null;
  if (value === null) return null;
  held.set(object.key, value);
  for (const key of held.keys()) if (held.size > HELD_FILES) held.delete(key);
  return value;
}

/** Answers /search?q=…; null when the live site version has no search page, so the caller serves its 404. */
export async function serveSearch(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { ...NO_CACHE, Allow: "GET, HEAD" } });
  const { versionId } = await livePointer(env);
  if (!versionId) return null;
  const [page, indexFile] = await Promise.all([matchPath(env, versionId, SEARCH_PATH), matchPath(env, versionId, SEARCH_INDEX_PATH)]);
  if (!page?.object || !indexFile?.object) return null;
  const [shell, index] = await Promise.all([readHeld(env, page.object, (text) => (text.includes(SEARCH_MARKER) ? text : null)), readHeld(env, indexFile.object, parseSearchIndex)]);
  // A page or index this code cannot read is answered as stored: the theme's page, without results.
  if (!shell || !index) return serveObject(request, env, page.object, 200);
  // Without a query the page shows the form alone.
  const body = shell.replace(SEARCH_MARKER, String(searchPageHtml(searchPage(index, url.searchParams.get("q"), index.c))));
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: { ...NO_CACHE, ...publicPageHeaders(page.object), "Content-Type": page.object.type } });
}

/** Drops what is held in this isolate. Used by tests. */
export const forgetSearchFiles = (): void => held.clear();
