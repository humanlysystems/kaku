// The /search page: the Worker reads the live site version's search index and its search page, and
// writes the form and the results for the query into the page (src/render/search.ts). The public path
// still never touches D1, and the page works without scripts.

import { SEARCH_LIMITS } from "../config";
import { searchTools, type SearchIndexEntry } from "../search/tools";
import { type Catalog, type SearchChange } from "./catalog";
import type { Row } from "./blocks";
import { readContent } from "./serve";
import { publicPageHeaders } from "../http/headers";
import { clientIp } from "../http/request";
import { rateLimit } from "../limiter";
import { cleanQuery, parseSearchIndex, searchPage } from "../search/index";
import type { SearchIndex } from "../search/tools";
import { SEARCH_INDEX_PATH, SEARCH_MARKER, SEARCH_PATH, searchPageHtml } from "../render/search";
import type { LivePointer } from "./pointer";
import { matchPath, NO_CACHE, serveObject, servePage } from "./serve";
import type { ListedObject } from "./version";

/**
 * Parsed indexes and search pages by object key. Both are content-named, so a held copy is always
 * right; only the newest few are kept, since only the live site version's are asked for.
 */
const HELD_FILES = 4;
const MAX_HELD_BYTES = 4 * 1024 * 1024;
const held = new Map<string, { value: SearchIndex | string; bytes: number }>();

async function readHeld<T extends SearchIndex | string>(env: Env, object: ListedObject, parse: (text: string) => T | null): Promise<T | null> {
  const kept = held.get(object.key);
  if (kept !== undefined) return kept.value as T;
  const body = await env.MEDIA.get(object.key);
  const value = body ? parse(await body.text()) : null;
  if (!body || value === null || body.size > MAX_HELD_BYTES) return value;
  held.set(object.key, { value, bytes: body.size });
  let bytes = [...held.values()].reduce((n, item) => n + item.bytes, 0);
  for (const [key, item] of held) {
    if (held.size <= HELD_FILES && bytes <= MAX_HELD_BYTES) break;
    held.delete(key);
    bytes -= item.bytes;
  }
  return value;
}

/** Merge the immutable starting index and dated changes without expanding
 * every post into JS objects at once. A removal can shadow the last record. */
async function* searchBatches(env: Env, index: SearchIndex, catalog: Catalog) {
  const read = readContent(env);
  const original = index.entries.filter((entry) => catalog.original[entry.p] !== null);
  let at = 0;
  for (const leaf of catalog.search) {
    const batch: SearchIndexEntry[] = [];
    for (const [, item] of await read<Row<SearchChange>[]>(leaf.key)) {
      while (at < original.length && (catalog.original[original[at]!.p] ?? "") >= item.date) batch.push(original[at++]!);
      batch.push(item.value);
    }
    yield batch;
  }
  if (at < original.length) yield original.slice(at);
}

export async function liveIndex(env: Env, object: ListedObject, changes: Catalog) {
  const index = await readHeld(env, object, parseSearchIndex);
  if (!index) return null;
  const parts = searchBatches(env, index, changes);
  const encode = new TextEncoder();
  let comma = "";
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encode.encode(JSON.stringify({ ...index, entries: [] }).slice(0, -2)));
    },
    async pull(controller) {
      const next = await parts.next();
      if (next.done) {
        controller.enqueue(encode.encode("]}"));
        controller.close();
      } else if (next.value.length) {
        controller.enqueue(encode.encode(comma + JSON.stringify(next.value).slice(1, -1)));
        comma = ",";
      }
    },
    async cancel() { await parts.return(); },
  });
}

// Each batch contributes at most the global limit. Stable ranking preserves
// newest-first ties. Keep the true match count independently of the window.
export async function queryIndex(env: Env, object: ListedObject, catalog: Catalog, sent: string) {
  const index = await readHeld(env, object, parseSearchIndex);
  if (!index) return null;
  const query = cleanQuery(sent);
  const tools = searchTools();
  let total = 0;
  let best: SearchIndexEntry[] = [];
  for await (const rows of searchBatches(env, index, catalog)) {
    const found = tools.findEntries({ ...index, entries: rows }, query, SEARCH_LIMITS).entries;
    total += found.length;
    const candidates = [...best, ...found.slice(0, SEARCH_LIMITS.results)];
    best = tools.findEntries({ ...index, entries: candidates }, query, SEARCH_LIMITS).entries.slice(0, SEARCH_LIMITS.results);
  }
  return { ...index, entries: best, total };
}

/** Answers /search?q=…; null when the live site version has no search page, so the caller serves its 404. */
export async function serveSearch(request: Request, env: Env, url: URL, { versionId }: LivePointer, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { ...NO_CACHE, Allow: "GET, HEAD" } });
  if (!versionId) return null;
  const [page, indexFile] = await Promise.all([matchPath(env, versionId, SEARCH_PATH), matchPath(env, versionId, SEARCH_INDEX_PATH)]);
  if (!page?.object || !indexFile?.object) return null;
  const document = page.design ? await servePage(new Request(url.origin + SEARCH_PATH), env, ctx, page, SEARCH_PATH, versionId) : null;
  if (document && !document.ok) return document;
  const shell = document ? await document.text() : await readHeld(env, page.object, (text) => text);
  if (shell && !shell.includes(SEARCH_MARKER)) return document ? new Response(request.method === "HEAD" ? null : shell, { headers: document.headers }) : serveObject(request, env, page.object, 200);
  const fallback = () => document ? new Response(request.method === "HEAD" ? null : shell, { headers: document.headers }) : serveObject(request, env, page.object!, 200);
  if (!shell) return fallback();
  // Without a query the page shows the form alone, and costs no index scan, so only queries are counted.
  const query = url.searchParams.get("q");
  if (query?.trim() && !(await rateLimit(env, "search", [{ ip: clientIp(request) }]))) return new Response("Too many searches. Wait a minute and try again.", { status: 429, headers: { ...NO_CACHE, "Content-Type": "text/plain; charset=utf-8", "Retry-After": "60" } });
  // The form only needs the list of searchable types. Legacy releases keep that in the index.
  const covers = indexFile.object.searchCovers;
  const changes = page.design?.changes;
  const limited = changes && query?.trim() ? await queryIndex(env, indexFile.object, changes, query) : null;
  const index = limited ?? (!query?.trim() && covers ? { v: 1 as const, entries: [], c: covers } : await readHeld(env, indexFile.object, parseSearchIndex));
  if (!index) return fallback();
  const data = searchPage(index, query, index.c);
  if (limited) data.total = limited.total;
  const results = String(searchPageHtml(data));
  // A function replacement, so "$&" or "$'" in the visitor's query are never read as patterns.
  const body = shell.replace(SEARCH_MARKER, () => results);
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: { ...NO_CACHE, ...publicPageHeaders(page.object), "Content-Type": page.object.type } });
}

/** Drops what is held in this isolate. Used by tests. */
export const forgetSearchFiles = (): void => held.clear();
