// Serves the public site from the live site version. A request comes with the live pointer, loads that
// site version's index and the one route file its path falls in (both never change, so they are held
// in memory for good, within a byte budget), matches the path and streams the object. Pages answer
// `no-cache` with the object's hash as ETag, so an unchanged page costs a 304; theme files are
// content-named and cached for a year.

import { discovery } from "./secondary";
import { liveIndex, queryIndex } from "./search";
import { SEARCH_INDEX_PATH } from "../render/search";
import { lookup } from "./catalog";
import { RENDERER_REVISION } from "../../themes/revision.generated";
import { rateLimit } from "../limiter";
import { clientIp } from "../http/request";
import { PUBLISH } from "../config";
import { isoBefore, nowIso } from "../lib/time";
import { PUBLIC_HEADERS, publicPageHeaders } from "../http/headers";
import { publisherStub, recordOp, recordRedraw, sendJob } from "./ops";
import { livePointer, lastPointer, type LivePointer, siteKey } from "./pointer";
import { pageInput, type ContentIndex, type Design } from "./snapshot";
import { planSite } from "../render/site";
import { sha256Hex } from "../lib/crypto";
import { assetLoader, readRouteFile, readStoredList } from "./build";
import { isVersionIndex, OBJECT_PREFIX, routeFor, type ListedObject, type ListedRedirect, type RouteFile, type StoredVersionList } from "./version";

/**
 * Indexes keyed by site version and route files keyed by object name share one budget. Route files
 * are content-named, so one held for the previous site version serves the next one too.
 */
const held = new Map<string, { value: object; bytes: number }>();
let heldBytes = 0;

/** Keeps the value in memory, dropping the oldest ones past the budget. Map order is insertion order. */
function remember(cacheKey: string, value: object): void {
  const bytes = JSON.stringify(value).length;
  // A key stored twice (two loads that both missed) would otherwise count its bytes twice for good.
  const replaced = held.get(cacheKey);
  if (replaced) {
    held.delete(cacheKey);
    heldBytes -= replaced.bytes;
  }
  held.set(cacheKey, { value, bytes });
  heldBytes += bytes;
  for (const [key, entry] of held) {
    if (heldBytes <= PUBLISH.routeCacheBytes || key === cacheKey) break;
    held.delete(key);
    heldBytes -= entry.bytes;
  }
}

/**
 * Loads in progress, so requests that miss the same key at once share one R2 read. A load belongs to
 * the request that started it, and if that request is cancelled its read may never settle, so a
 * request waits on another's load for at most SHARED_LOAD_WAIT_MS and then reads for itself.
 */
const loading = new Map<string, { promise: Promise<object | null>; startedAt: number }>();
const SHARED_LOAD_WAIT_MS = 2_000;
const GAVE_UP = Symbol("gave up");

async function joinLoad(pending: Promise<object | null>, waitMs: number): Promise<object | null | typeof GAVE_UP> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const gaveUp = new Promise<typeof GAVE_UP>((resolve) => {
    timer = setTimeout(() => resolve(GAVE_UP), waitMs);
  });
  try {
    return await Promise.race([pending, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

async function cached<T extends object>(cacheKey: string, load: () => Promise<T | null>): Promise<T | null> {
  const entry = held.get(cacheKey);
  if (entry) return entry.value as T;
  const pending = loading.get(cacheKey);
  const waitMs = pending ? SHARED_LOAD_WAIT_MS - (Date.now() - pending.startedAt) : 0;
  if (pending && waitMs > 0) {
    const shared = await joinLoad(pending.promise, waitMs);
    if (shared !== GAVE_UP) return shared as T | null;
  }
  const own = {
    promise: load().then((value) => {
      if (value) remember(cacheKey, value);
      return value;
    }),
    startedAt: Date.now(),
  };
  loading.set(cacheKey, own);
  try {
    return await own.promise;
  } finally {
    if (loading.get(cacheKey) === own) loading.delete(cacheKey);
  }
}

/** Drops everything held for one playground copy, when it ends. A normal install has no copy key and holds on. */
export function forgetSite(env: Pick<Env, "SITE_COPY">): void {
  const prefix = siteKey(env);
  if (!prefix) return;
  for (const [key, entry] of held) {
    if (!key.startsWith(prefix)) continue;
    held.delete(key);
    heldBytes -= entry.bytes;
  }
}

/** The bytes the held values count against the budget. Used by tests. */
export const heldListBytes = (): number => heldBytes;

export interface Match {
  content?: ContentIndex;
  design?: Design;
  object?: ListedObject;
  redirect?: ListedRedirect;
  notFound: ListedObject;
}

/** Finds a path in a site version's list, reading only the route file it falls in. Null when the list is gone. */
export async function matchPath(env: Env, versionId: string, path: string): Promise<Match | null> {
  const stored = await cached(`${siteKey(env)}version:${versionId}`, () => readStoredList(env, versionId));
  if (!stored) return null;
  // A list written before route files holds every path itself.
  if (!isVersionIndex(stored)) return { object: stored.paths[path], redirect: stored.redirects[path], notFound: stored.notFound };
  const asset = stored.design?.assets[path];
  if (asset) return { object: asset, notFound: stored.notFound };
  const route = stored.routes[routeFor(stored, path)];
  const file = route ? await cached(`${siteKey(env)}route:${route.key}`, () => readRouteFile(env, route.key)) : null;
  const original = { object: file?.paths[path], redirect: file?.redirects[path] };
  const found = stored.design?.changes ? await lookup(stored.design.changes, stored.design, path, original, readContent(env)) : original;
  return { ...found, notFound: stored.notFound, content: stored.content, design: stored.design };
}

/** How many route files are read at once. */
const ROUTE_READS_AT_ONCE = 8;

/** The paths among `paths` that a site version answers, with a page or a redirect. Each route file is read once. */
export async function servedPaths(env: Env, versionId: string, paths: readonly string[]): Promise<Set<string>> {
  const stored = paths.length ? await cached(`${siteKey(env)}version:${versionId}`, () => readStoredList(env, versionId)) : null;
  if (!stored) return new Set();
  const answeredBy = (file: Pick<RouteFile, "paths" | "redirects">, asked: readonly string[]) => asked.filter((path) => file.paths[path] ?? file.redirects[path]);
  if (!isVersionIndex(stored)) return new Set(answeredBy(stored, paths));
  if (stored.design?.changes) {
    const found = new Set<string>();
    for (const path of paths) {
      const match = await matchPath(env, versionId, path);
      if (match?.object || match?.redirect) found.add(path);
    }
    return found;
  }
  const askedOf = new Map<string, string[]>();
  for (const path of paths) {
    const key = stored.routes[routeFor(stored, path)]?.key;
    if (!key) continue;
    const here = askedOf.get(key);
    if (here) here.push(path);
    else askedOf.set(key, [path]);
  }
  const served = new Set<string>();
  const asked = [...askedOf];
  for (let start = 0; start < asked.length; start += ROUTE_READS_AT_ONCE) {
    const found = await Promise.all(asked.slice(start, start + ROUTE_READS_AT_ONCE).map(async ([key, here]) => answeredBy((await cached(`${siteKey(env)}route:${key}`, () => readRouteFile(env, key))) ?? { paths: {}, redirects: {} }, here)));
    for (const path of found.flat()) served.add(path);
  }
  return served;
}

export const NO_CACHE = { ...PUBLIC_HEADERS, "Cache-Control": "no-cache" };
const IMMUTABLE = "public, max-age=31536000, immutable";

const MISSING_OBJECT_STATUS = 503;

/** The answer while storage does not give what the page is made of: never that the page is missing. */
export const unavailable = (): Response => new Response("This page is unavailable right now.", { status: MISSING_OBJECT_STATUS, headers: { ...NO_CACHE, "Content-Type": "text/plain; charset=utf-8", "Retry-After": "30" } });

export async function serveObject(request: Request, env: Env, object: ListedObject, status: number): Promise<Response> {
  const etag = `"${object.key.slice(object.key.lastIndexOf("/") + 1)}"`;
  const headers: Record<string, string> = { ...NO_CACHE, ...publicPageHeaders(object), "Content-Type": object.type, ETag: etag, ...(object.immutable ? { "Cache-Control": IMMUTABLE } : {}) };
  if (status === 200 && request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  const body = await env.MEDIA.get(object.key);
  if (!body) {
    console.error(JSON.stringify({ message: "listed object missing", key: object.key }));
    return unavailable();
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
  js: "text/javascript; charset=utf-8",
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

/**
 * A theme file of the last site version this isolate knows, without reading the pointer: its name is
 * its content hash, so it is the same in every version, and a page's stylesheets and fonts do not each
 * wait for a pointer. Null when that version does not list it; servePublic then looks in the live one.
 */
export async function serveKnownThemeFile(request: Request, env: Env, path: string): Promise<Response | null> {
  const versionId = THEME_FILE.test(path) && (request.method === "GET" || request.method === "HEAD") ? lastPointer(env)?.versionId : null;
  const object = versionId ? (await matchPath(env, versionId, path))?.object : undefined;
  return object ? serveObject(request, env, object, 200) : null;
}

/** The idempotency key of the build that makes a new install's first site version. */
const FIRST_BUILD_KEY = "first-site-version";

/** Seconds the setting-up page waits before it reloads: a first build of an empty site takes a few. */
const FIRST_BUILD_RELOAD_SECONDS = 5;

/** How long a failed first build rests before a visit queues it again, so a broken build is not re-run on every page load. */
const FIRST_BUILD_RETRY_MS = 5 * 60_000;

/**
 * A new install has no site version until something is published or saved. The first visit asks for
 * one build of the site as it stands, so from then on visitors get the theme's own home page and 404
 * page. The fixed idempotency key makes every later visit before it is done a no-op. A first build
 * that used up its attempts is put back in the queue by a visit at least FIRST_BUILD_RETRY_MS later,
 * so a passing fault (an R2 or D1 outage) does not leave the site on the setting-up page for good.
 */
async function requestFirstBuild(env: Env): Promise<void> {
  const { statements, jobId } = recordOp(env.DB, { kind: "rebuild" }, FIRST_BUILD_KEY, null);
  const now = nowIso();
  const retry = env.DB.prepare("UPDATE publish_jobs SET status = 'waiting', attempts = 0, error = NULL, lease_until = NULL, updated_at = ? WHERE idempotency_key = ? AND status = 'failed' AND updated_at < ? RETURNING id").bind(now, FIRST_BUILD_KEY, isoBefore(FIRST_BUILD_RETRY_MS));
  const results = await env.DB.batch([...statements, retry]);
  const inserted = results.at(-2)?.meta.changes;
  const retried = (results.at(-1)?.results as { id: string }[] | undefined)?.[0]?.id ?? null;
  // Only the visit that wrote or requeued the job nudges the Publisher; the Cron Trigger re-sends it if that send is lost.
  await sendJob(env, inserted ? jobId : retried);
}

/** What a visitor sees for the few seconds the first build takes; it reloads itself. */
const settingUpPage = () =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="${FIRST_BUILD_RELOAD_SECONDS}"><title>Setting up</title><p>This site is being set up. The page reloads in a few seconds.</p></html>`,
    { status: 503, headers: { ...NO_CACHE, "Content-Type": "text/html; charset=utf-8", "Retry-After": String(FIRST_BUILD_RELOAD_SECONDS) } },
  );

/** By site: the live activation this isolate has asked to have drawn again, and when, so a busy site does not ask on every visit. */
const redrawAsked = new Map<string, { activationId: string; at: number }>();

/**
 * Pages are stored files, so after an update they still are what the earlier version drew. The first
 * visit that finds this asks for one rebuild of the site as it is published; that visitor gets the
 * stored page. The key names the activation, so visits elsewhere add nothing. A build that fails is tried
 * again by the Publisher (PUBLISH.redrawAttempts), without another visit or a publish. It runs beside
 * the answer: a database problem here never reaches a visitor.
 */
async function requestRedraw(env: Env, activationId: string): Promise<void> {
  const asked = redrawAsked.get(siteKey(env));
  if (asked?.activationId === activationId && Date.now() - asked.at < PUBLISH.redrawWindowMs) return;
  redrawAsked.set(siteKey(env), { activationId, at: Date.now() });
  try {
    const jobId = await recordRedraw(env.DB, `${RENDERER_REVISION}:${activationId}`);
    if (jobId) await sendJob(env, jobId);
  } catch (error) {
    redrawAsked.delete(siteKey(env));
    console.error(JSON.stringify({ event: "redraw_request_failed", error: error instanceof Error ? error.message : "unknown" }));
  }
}

/** When this isolate last reported an object as missing, by key. */
const reportedMissing = new Map<string, number>();

/** Tells the Publisher that a listed object is gone, at most once per window for each object. */
async function reportMissing(env: Env, key: string): Promise<void> {
  const name = `${siteKey(env)}:${key}`;
  const now = Date.now();
  for (const [reported, at] of reportedMissing) if (now - at >= PUBLISH.redrawWindowMs) reportedMissing.delete(reported);
  if (reportedMissing.has(name)) return;
  reportedMissing.set(name, now);
  await publisherStub(env).replaceMissing(key).catch((error: unknown) => console.error(JSON.stringify({ event: "missing_object_report_failed", error: String(error) })));
}

/** Read immutable packs for either a public page or an authenticated preview.
 * Draft text is added after this boundary and never enters the shared cache. */
export function readContent(env: Env, ctx?: ExecutionContext) {
  return async <T extends object>(key: string) => {
    const value = await cached<T>(siteKey(env) + "content:" + key, async () => {
      const stored = await env.MEDIA.get(key);
      if (!stored) {
        ctx?.waitUntil(reportMissing(env, key));
        return null;
      }
      return stored.json<T>();
    });
    if (!value) throw new Error("Content is temporarily unavailable");
    return value;
  };
}

async function renderRoute(env: Env, content: ContentIndex, design: Design, route: string, window: NonNullable<ListedObject["page"]>, missing: boolean, ctx?: ExecutionContext) {
  const { input, facts, videos } = await pageInput(content, design, route, window, readContent(env, ctx));
  if (content.catalog?.bulk) input.remoteSearch = true;
  const plan = await planSite(input, assetLoader(env), {
    videos, texts: { factsOf: () => null, keepFacts: () => {}, hasText: () => true },
    assetPathOf: () => null, keepAssetPath: () => {},
  }, { path: route, window, facts, design });
  const page = missing ? plan.notFound : plan.files.get(route);
  if (!page || !page.contentType.startsWith("text/html")) throw new Error("Route was absent from the selected snapshot");
  const html = await page.draw();
  if (!html) throw new Error("Theme rendered an empty page");
  return { page, bytes: new TextEncoder().encode(String(html)) };
}

/** Validate the same data and renderer readers use before exposing a design.
 * A failed draw leaves the previous release live. */
export async function validateDesign(env: Env, root: string, design: Design) {
  const match = await matchPath(env, root, "/");
  if (!match?.content || !match.object?.page) throw new Error("Missing homepage in the content snapshot.");
  const catalog = design.changes;
  const content = catalog ? { ...match.content, context: catalog.updated ?? match.content.context, catalog } : match.content;
  await renderRoute(env, content, design, "/", match.object.page, false);
}

/** Render one route against a single immutable release. Cache only the anonymous
 * document, never request data, search results, previews or editor controls. */
export async function servePage(request: Request, env: Env, ctx: ExecutionContext, match: Match, path: string, versionId: string): Promise<Response> {
  const { content, design, object } = match;
  const listed = object ?? match.notFound;
  const status = object ? 200 : 404;
  if (!content || !design || (object && !object.page)) return serveObject(request, env, listed, status);
  const route = object ? path : "/404";
  const cacheKey = new URL(request.url);
  const name = await sha256Hex(new TextEncoder().encode(JSON.stringify([siteKey(env), RENDERER_REVISION, versionId, status, route])));
  cacheKey.pathname = "/_kaku/rendered/" + name;
  cacheKey.search = "";
  const cache = caches.default;
  const respond = (result: Response) => {
    const headers = new Headers(result.headers);
    headers.set("Cache-Control", "no-cache");
    const same = status === 200 && request.headers.get("If-None-Match") === headers.get("ETag");
    return new Response(same || request.method === "HEAD" ? null : result.body, { headers, status: same ? 304 : status });
  };
  const hit = await cache.match(cacheKey.href).catch(() => undefined);
  if (hit) return respond(hit);
  try {
    const { page, bytes } = await renderRoute(env, content, design, route, object?.page ?? { ids: [] }, !object, ctx);
    const headers = { ...publicPageHeaders(page), "Content-Type": page.contentType, ETag: `"${await sha256Hex(bytes)}"`, "Cache-Control": "public, max-age=86400" };
    const result = new Response(bytes, { headers });
    ctx.waitUntil(cache.put(cacheKey.href, result.clone()).catch(() => undefined));
    return respond(result);
  } catch (error) {
    console.error("Public render failed", versionId, error);
    return unavailable();
  }
}

/** Warm the anonymous homepage in the saving region. A concurrent activation
 * selects its own immutable cache key. A cache failure never changes the receipt. */
export async function warmHome(env: Env, ctx: ExecutionContext): Promise<void> {
  try {
    const { versionId, origin, onDemand } = await livePointer(env);
    if (!versionId || !origin || !onDemand) return;
    const match = await matchPath(env, versionId, "/");
    if (match?.design) await servePage(new Request(origin, { method: "HEAD" }), env, ctx, match, "/", versionId);
  } catch (error) {
    console.error("Homepage warmup failed", error);
  }
}

/** Answers a public request: page, then an old address kept as a redirect, then the 404 page. */
export async function servePublic(request: Request, env: Env, ctx: ExecutionContext, path: string, rawPath: string, { versionId, activationId, drawnBy }: LivePointer): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { ...NO_CACHE, Allow: "GET, HEAD" } });
  // A trailing slash goes to the address without one, so each page has one address.
  if (rawPath.length > 1 && rawPath.endsWith("/")) return new Response(null, { status: 301, headers: { ...NO_CACHE, Location: path } });
  if (!versionId) {
    await requestFirstBuild(env);
    return settingUpPage();
  }
  if (drawnBy !== RENDERER_REVISION) ctx.waitUntil(requestRedraw(env, activationId));
  const match = await matchPath(env, versionId, path);
  if (!match) return unavailable();
  const { object, redirect } = match;
  if (match.content && match.design?.changes && !redirect) {
    const file = await discovery(request, env, versionId, path, { content: match.content, design: match.design });
    if (file) return file;
    if (file === null) return servePage(request, env, ctx, { ...match, object: undefined }, path, versionId);
  }
  if (path === SEARCH_INDEX_PATH && object && match.design?.changes) {
    const query = new URL(request.url).searchParams.get("q");
    if (query !== null) {
      if (!(await rateLimit(env, "search", [{ ip: clientIp(request) }]))) return new Response("Too many searches", { status: 429, headers: NO_CACHE });
      if (request.method === "HEAD") return new Response(null, { headers: NO_CACHE });
      const result = await queryIndex(env, object, match.design.changes, query);
      return result ? Response.json(result, { headers: NO_CACHE }) : unavailable();
    }
    const etag = '"' + versionId + '"';
    const headers = { ...NO_CACHE, "Content-Type": object.type, ETag: etag };
    if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
    if (request.method === "HEAD") return new Response(null, { headers });
    const index = await liveIndex(env, object, match.design.changes);
    return index ? new Response(index, { headers }) : unavailable();
  }
  const answerWith = async (listed: ListedObject, status: number): Promise<Response> => {
    const answer = await servePage(request, env, ctx, match, path, versionId);
    if ((!match.design || (match.object && !match.object.page)) && answer.status === MISSING_OBJECT_STATUS) ctx.waitUntil(reportMissing(env, listed.key));
    return answer;
  };
  if (object) return answerWith(object, 200);
  if (redirect) return new Response(null, { status: redirect.code, headers: { ...NO_CACHE, Location: redirect.to } });
  const retained = await retainedThemeFile(request, env, path);
  if (retained) return retained;
  return answerWith(match.notFound, 404);
}

/** Drops the indexes and route files held in this isolate. Used by tests. */
export const forgetLists = (): void => {
  held.clear();
  loading.clear();
  heldBytes = 0;
};
