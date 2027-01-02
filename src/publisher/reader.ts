import { readers } from "../lib/render-capacity";
import { beginWork } from "../lib/workload";
import { MEMORY } from "../config";
import { html } from "../lib/html";
import { ByteCache } from "../lib/byte-cache";
import { DEFAULT_SETTINGS } from "../db/settings";
import { publicPageHeaders } from "../http/headers";
import { clientIp } from "../http/request";
import { sha256Hex } from "../lib/crypto";
import { rateLimit } from "../limiter";
import { robotsTxt } from "../render/generated";
import { SEARCH_INDEX_PATH, SEARCH_MARKER, SEARCH_PATH, searchPageHtml } from "../render/search";
import { isBundled } from "../../themes/index";
import { planDesign, planSite, renderData, type BuildMemory, type PageDesign } from "../render/site";
import { searchPage } from "../search/index";
import { RENDERER_REVISION } from "../../themes/revision.generated";
import { assetLoader } from "./build";
import { settingsOf, textStore } from "./reader-cache";
import { siteKey } from "./pointer";
import { readerHead, type ReaderHead } from "./reader-index";
import { loadEntries, readerPage } from "./reader-page";
import { exportText, feedXml, searchReader, sitemap, stream } from "./reader-files";
import { NO_CACHE, unavailable, retainedThemeFile } from "./serve";

const encode = new TextEncoder();
const hash = (text: string) => sha256Hex(encode.encode(text));
// Keep only names of immutable files, never the CSS, a page closure or
// the publication data. Uploaded theme files can be replaced independently.
const designs = new ByteCache<PageDesign>(MEMORY.designs, 8, "designsBytes");
const assets = new ByteCache<string>(MEMORY.assetNames, 512, "assetNamesBytes");
const remember = (name: string, path: string) => assets.set(name, path, 2 * (name.length + path.length) + 96);

async function draw(request: Request, env: Env, head: ReaderHead, path: string, cache: (bytes: Uint8Array) => void, url: URL) {
  const endWork = beginWork("read");
  try {
    const settings = settingsOf(head);
    const file = (body: BodyInit, type: string) => new Response(body, { headers: { ...NO_CACHE, "Content-Type": type + "; charset=utf-8" } });
    if (path === "/rss" || path === "/feed") return new Response(null, { status: 301, headers: { ...NO_CACHE, Location: "/rss.xml" } });
    if (path === "/sitemap.xml") {
      const xml = await sitemap(env, head, url.searchParams.get("part"));
      if (xml) return file(xml, "application/xml");
    }
    if ((path === "/llms.txt" || path === "/llms-full.txt") && settings.seo.llmsTxt !== false)
      return file(stream(exportText(env, head, path === "/llms-full.txt")), "text/plain");
    const search = settings.reading.search ?? DEFAULT_SETTINGS.reading.search!;
    const q = url.searchParams.get("q");
    const searching = search.enabled && search.covers.length && (path === SEARCH_PATH || path === SEARCH_INDEX_PATH);
    if (searching && q?.trim() && !(await rateLimit(env, "search", [{ ip: clientIp(request) }])))
      return new Response("Too many searches", { status: 429, headers: NO_CACHE });
    if (searching && path === SEARCH_INDEX_PATH) {
      const result = await searchReader(env, head, q, q === null);
      if ("body" in result && result.body) return file(result.body, "application/json");
      return Response.json(result, { headers: NO_CACHE });
    }
    const themeFile = path.startsWith("/_kaku/site/");
    const key = (src: string) => JSON.stringify([siteKey(env), RENDERER_REVISION, src]);
    const memory: BuildMemory = {
      texts: textStore(env, head.slot),
      assetPathOf: (src) => assets.get(key(src)) ?? null,
      keepAssetPath: (src, name) => remember(key(src), name),
      videos: { youtube: !!(head.videos & 1), vimeo: !!(head.videos & 2) },
    };
    if (themeFile) {
      const input = await loadEntries(env, head, []);
      const asset = (await planDesign(input, assetLoader(env), memory)).files.get(path);
      if (!asset) return (await retainedThemeFile(request, env, path)) ?? new Response(null, { status: 404, headers: NO_CACHE });
      const body = await asset.draw();
      const bytes = typeof body === "string" ? encode.encode(body) : body;
      return new Response(bytes, {
        headers: {
          ...publicPageHeaders(asset),
          "Content-Type": asset.contentType,
          "Cache-Control": "public, max-age=31536000, immutable",
          ETag: '"' + (await sha256Hex(bytes)) + '"',
        },
      });
    }
    const { input, window, facts, validFeed, redirect, navigation } = await readerPage(env, head, path, undefined, url.searchParams);
    if (path === "/robots.txt") return file(robotsTxt(renderData(input).site, settings.seo), "text/plain");
    if (validFeed) {
      const { site } = renderData(input);
      if (path === "/rss.xml") return file(stream(feedXml(env, head, window.ids, site, true)), "application/rss+xml");
      if (path === "/feed.xml") return file(stream(feedXml(env, head, window.ids, site, false)), "application/atom+xml");
      const pagePath = path.slice(0, -9);
      const name =
        settings.reading.sections.find((s) => s.path === pagePath)?.name ??
        (pagePath === "/notes" ? "Notes" : "Tagged " + facts.tags.find((t) => t.path === pagePath)?.name);
      return file(
        stream(feedXml(env, head, window.ids, site, false, { title: name + " · " + site.title, pagePath, selfPath: path })),
        "application/atom+xml",
      );
    }
    const styleKey = isBundled(settings.appearance.theme) ? await hash(key(JSON.stringify([settings.appearance, input.fonts]))) : null;
    const design = styleKey ? designs.get(styleKey) : undefined;
    const controls = navigation.map(({ key, page, more }) => {
      const link = (n: number) => {
        const query = new URLSearchParams(url.search);
        query.set(key, String(n));
        return "?" + query;
      };
      return html`<nav aria-label="${key} pages">
        ${page > 1 ? html`<a href="${link(page - 1)}">Previous ${key}</a>` : ""} ${more ? html`<a href="${link(page + 1)}">More ${key}</a>` : ""}
      </nav>`;
    });
    const plan = await planSite(input, assetLoader(env), memory, path === "/.well-known/security.txt" ? undefined : { path, window, facts, design, navigation: controls });
    if (styleKey && !design) {
      designs.set(styleKey, plan.design, JSON.stringify(plan.design).length * 4 + 256);
    }
    const page = plan.files.get(path);
    if (!page && redirect && redirect !== path) return new Response(null, { status: 301, headers: { ...NO_CACHE, Location: redirect } });
    const source = page ?? plan.notFound;
    let body = await source.draw();
    if (path === SEARCH_PATH && searching && typeof body === "string" && body.includes(SEARCH_MARKER)) {
      const index = await searchReader(env, head, q);
      const data = searchPage(index, q, index.c);
      data.total = index.total;
      body = body.replace(SEARCH_MARKER, () => String(searchPageHtml(data)));
    }
    const bytes = typeof body === "string" ? encode.encode(body) : body;
    if (bytes.byteLength <= MEMORY.htmlCopy) cache(bytes);
    return new Response(bytes, {
      status: page ? 200 : 404,
      headers: {
        ...publicPageHeaders(source),
        "Content-Type": source.contentType,
        "Cache-Control": source.immutable ? "public, max-age=31536000, immutable" : "no-cache",
        ETag: '"' + (await sha256Hex(bytes)) + '"',
      },
    });
  } finally { endWork?.(); }
}

// Anonymous HTML only varies on these page numbers. Omit tracking parameters
// from both the cache key and the links generated inside a cached page.
function publicQuery(path: string, url: URL, download: boolean) {
  const params = new URLSearchParams();
  if (path === "/sitemap.xml") {
    const part = url.searchParams.get("part");
    if (part !== null) params.set("part", part);
  } else if (!download) {
    for (const key of ["comments", "tags"]) {
      const n = Number(url.searchParams.get(key));
      if (Number.isSafeInteger(n) && n > 1 && n <= 1_000_000) params.set(key, String(n));
    }
  }
  if (path === SEARCH_PATH || path === SEARCH_INDEX_PATH) {
    const q = url.searchParams.get("q");
    if (q !== null) params.set("q", q);
  }
  return params;
}

// Complete a download before sending HTTP 200. Keep small files in memory.
// For larger files use the revision-specific cache as a bounded-memory spool.
// No client reads a partly generated file or needs the database after handoff.
async function completeFile(response: Response, key: string, save: (bytes: Uint8Array) => void) {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      save(bytes);
      return new Response(bytes, { headers: response.headers });
    }
    size += value.byteLength;
    chunks.push(value);
    if (size > MEMORY.exportBatch) break;
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      chunks.length = 0;
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: () => reader.cancel(),
  });
  const copy = new Response(body, { headers: response.headers });
  copy.headers.set("Cache-Control", "public, max-age=86400");
  try {
    await caches.default.put(key, copy);
    const file = await caches.default.match(key);
    if (file) return new Response(file.body, { headers: response.headers });
  } catch {
    await reader.cancel().catch(() => undefined);
  }
  return unavailable();
}

// A fresh primary read chooses the cache namespace. Writes racing a miss
// invalidate the complete result, including negative results and downloads.
export async function serveReader(request: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">, path: string, initial: ReaderHead) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { ...NO_CACHE, Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  if (url.pathname.length > 1 && url.pathname.endsWith("/"))
    return new Response(null, { status: 301, headers: { ...NO_CACHE, Location: path + url.search } });
  const bulk = path === "/llms.txt" || path === "/llms-full.txt" || path === "/sitemap.xml" || (path === SEARCH_INDEX_PATH && !url.searchParams.has("q"));
  const download = bulk || path === "/rss.xml" || path.endsWith("/feed.xml");
  const params = publicQuery(path, url, download);
  url.search = params.toString();
  const cacheable = !params.has("q") && !path.startsWith("/_kaku/");
  let head = initial;
  for (let attempt = 0; attempt < 3; attempt++) {
    const name = await hash(JSON.stringify([siteKey(env), RENDERER_REVISION, head.revision, path, url.search]));
    const key = url.origin + "/_kaku/rendered/" + name;
    const hit = cacheable ? await caches.default.match(key).catch(() => undefined) : undefined;
    let content: Uint8Array | undefined;
    const save = (bytes: Uint8Array) => { content = bytes; };
    let response = hit;
    if (!response) {
      if (attempt === 0 && !(await rateLimit(env, bulk ? "publicExport" : "publicRender", [{ ip: clientIp(request) }])))
        return new Response("Too many requests", { status: 429, headers: { ...NO_CACHE, "Retry-After": "60" } });
      try {
        response = await readers.run(async () => {
          const result = await draw(request, env, head, path, save, url);
          if (download && result.ok && result.body && !content) return completeFile(result, key, save);
          return result;
        }, request.signal);
      } catch (error) {
        if (!download) throw error;
        response = unavailable();
      }
      const next = await env.DB.prepare("SELECT revision FROM reader_head WHERE id=1").first<string>("revision");
      if (next !== head.revision) {
        await response.body?.cancel();
        const current = await readerHead(env.DB);
        if (!current || current.admin !== head.admin || current.origin !== head.origin) return unavailable();
        head = current;
        continue;
      }
      if (cacheable && content && (response.status === 200 || response.status === 404)) {
        const copy = new Response(content, { status: response.status, headers: response.headers });
        copy.headers.set("Cache-Control", response.status === 404 ? "public, max-age=60" : "public, max-age=86400");
        ctx.waitUntil(caches.default.put(key, copy).catch(() => undefined));
      }
    }
    const headers = new Headers(response.headers);
    if (hit) headers.set("Cache-Control", "no-cache");
    const same = response.status === 200 && headers.has("ETag") && request.headers.get("If-None-Match") === headers.get("ETag");
    if (same || request.method === "HEAD") await response.body?.cancel();
    return new Response(same || request.method === "HEAD" ? null : response.body, { headers, status: same ? 304 : response.status });
  }
  return unavailable();
}
