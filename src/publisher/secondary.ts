// A queue message can be retried or arrive late. Its only output belongs to
// one immutable release. A cache miss always reads that same release in R2.
import { DEFAULT_FEED_ITEMS } from "../config";
import { escapeHtml } from "../lib/html";
import { hasOwnPage } from "../render/entry-fields";
import { atomFeed, rssFeed, llmsFull, llmsIndex, sitemapXml } from "../render/generated";
import { renderData } from "../render/site";
import type { BuildInput } from "../render/input";
import { readVersionList } from "./build";
import { sizeOf, type Reader, type Row } from "./blocks";
import { top, type Catalog, type Change } from "./catalog";
import { pageInput, type ContentIndex, type Design, type Pack } from "./snapshot";
import { livePointer } from "./pointer";
import { NO_CACHE, readContent } from "./serve";
import type { VersionList } from "./version";

export const secondaryKey = (id: string) => "site/discovery/" + id + ".json";
type Release = { design: Design; content: ContentIndex };
type Files = Record<string, string>;
const ATOM = "/feed.xml", RSS = "/rss.xml", MAP = "/sitemap.xml", SHORT = "/llms.txt", FULL = "/llms-full.txt";
const siteFiles = [ATOM, RSS, MAP, SHORT, FULL];
const leafGroups = (catalog: Catalog) => {
  const chunks: (typeof catalog.copies)[] = [[]];
  let n = 0;
  for (const leaf of catalog.copies) {
    if (n + leaf.size > 10000) { chunks.push([]); n = 0; }
    chunks.at(-1)!.push(leaf);
    n += leaf.size;
  }
  return chunks;
};

async function feed(release: Release, path: string, read: Reader): Promise<Files> {
  const { design, content } = release;
  const lists = design.changes!.lists;
  const base = path === RSS ? "" : path.slice(0, -ATOM.length);
  const section = design.input.settings.reading.sections.find((s) => s.path === base);
  const list = base ? lists["latest:" + base] ?? lists[base] : lists.feed;
  if (base && !list && section?.type !== "post") return {};
  const ids = await top(list, design.input.settings.reading.feedItems ?? DEFAULT_FEED_ITEMS, read);
  const { input } = await pageInput(content, design, path, { ids }, read);
  const { site, entries } = renderData(input);
  if (!base) return { [ATOM]: atomFeed(site, entries, input.builtAt), [RSS]: rssFeed(site, entries, input.builtAt) };
  const tag = entries.flatMap((entry) => entry.tags).find((term) => term.path === base);
  if (!section && !tag && base !== "/notes") return {};
  const title = (section?.name ?? (base === "/notes" ? "Notes" : "Tagged " + tag!.name)) + " · " + site.title;
  return { [path]: atomFeed(site, entries, input.builtAt, { pagePath: base, selfPath: path, title }) };
}

// The base packs contain any unchanged entries. Each overlay copy replaces
// its base entry, even if the replacement is a tombstone.
async function* chunks(release: Release, read: Reader, part?: number) {
  const { design, content } = release;
  const catalog = design.changes!;
  const { input } = await pageInput(content, design, MAP, { ids: [] }, read);
  if (!part) {
    for (const block of content.parts) {
      const pack = await read<Pack>(block.key);
      const ids = pack.entries.map((e) => e.entryId);
      const resolved = await pageInput(content, design, MAP, { ids }, read);
      // Changed IDs are emitted with the new copies below.
      const rows = new Set(pack.entries.map((e) => e.publicationId));
      yield { ...resolved.input, entries: resolved.input.entries.filter((e) => rows.has(e.publicationId)) };
    }
  }
  const leaves = part === undefined ? catalog.copies : leafGroups(catalog)[part] ?? [];
  for (const leaf of leaves) {
    const rows = await read<Row<Change>[]>(leaf.key);
    const batch: BuildInput = { ...input, entries: [], media: { ...input.media }, authors: {} };
    for (const [, { pack }] of rows) if (pack) {
      batch.entries.push(...pack.entries);
      Object.assign(batch.media, pack.media);
      Object.assign(batch.authors!, pack.authors);
    }
    yield batch;
  }
}

async function sitemap(release: Release, list: VersionList, read: Reader, part?: number) {
  const { design, content } = release;
  const catalog = design.changes!;
  const { input } = await pageInput(content, design, MAP, { ids: [] }, read);
  const { site } = renderData(input);
  const groups = leafGroups(catalog);
  if (part === undefined && groups.length > 1) {
    const links = groups.map((_, n) => "<sitemap><loc>" + escapeHtml(site.origin + MAP + "?part=" + (n + 1)) + "</loc></sitemap>");
    return '<?xml version="1.0" encoding="utf-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + links.join("") + "</sitemapindex>\n";
  }
  const paths = new Set<string>();
  if (!part) {
    for (const [path, file] of Object.entries(list.paths)) {
      if (!file.type.startsWith("text/html") || file.page?.editableId || path === "/search") continue;
      if (!catalog.lists[path.replace(/\/page\/\d+$/, "")]) paths.add(path);
    }
    for (const [path, group] of Object.entries(catalog.lists)) {
      if (!path.startsWith("/")) continue;
      const section = input.settings.reading.sections.find((s) => s.path === path);
      const n = sizeOf(group.rows);
      if (n || section) paths.add(path);
      const pages = Math.ceil(n / (section?.perPage ?? input.settings.reading.postsPerPage));
      for (let i = 2; i <= pages; i++) paths.add(path + "/page/" + i);
    }
  }
  const empty = sitemapXml(site, [], []);
  const closing = "</urlset>\n";
  const xml = [sitemapXml(site, [...paths], []).slice(0, -closing.length)];
  for await (const batch of chunks(release, read, part)) {
    const entries = renderData(batch).entries.filter(hasOwnPage);
    xml.push(sitemapXml(site, entries.map((e) => e.path), entries).slice(empty.length - closing.length, -closing.length));
  }
  return xml.join("") + closing;
}

async function* textParts(release: Release, read: Reader, path: string) {
  const { input } = await pageInput(release.content, release.design, path, { ids: [] }, read);
  const { site } = renderData(input);
  const full = path === FULL;
  yield full ? site.title : llmsIndex(site, input.settings.seo.llmsSummary, []);
  const groups = new Set<string>();
  for await (const batch of chunks(release, read)) {
    const entries = renderData(batch).entries.filter(hasOwnPage);
    if (full) {
      const file = llmsFull(site, entries);
      yield file.pieces.map((p) => file.between + p.draw()).join("");
    } else {
      for (const type of ["post", "note", "page", "project"] as const) {
        const rows = entries.filter((entry) => entry.type === type);
        if (!rows.length) continue;
        const text = llmsIndex(site, "", rows).slice(llmsIndex(site, "", []).length);
        yield groups.has(type) ? "\n" + text.slice(text.indexOf("\n\n") + 2) : text;
        groups.add(type);
      }
    }
  }
  if (full) yield "\n";
}

export async function prepareSecondary(env: Env, ids: Set<string>) {
  const { versionId } = await livePointer(env);
  if (!versionId || !ids.has(versionId)) return;
  const list = await readVersionList(env, versionId);
  if (!list?.design?.changes || !list.content) return;
  const release = { content: list.content, design: list.design };
  const read = readContent(env);
  const files = await feed(release, ATOM, read);
  files[MAP] = await sitemap(release, list, read);
  // Larger full-text exports are delivered with backpressure. They never
  // occupy a single Worker string or delay activation of the next version.
  if (list.design.input.settings.seo.llmsTxt !== false && sizeOf(list.design.changes.copies) < 100 && list.content.parts.length < 3) {
    for (const path of [SHORT, FULL]) {
      files[path] = "";
      for await (const piece of textParts(release, read, path)) files[path] += piece;
    }
  }
  if ((await livePointer(env)).versionId !== versionId) return;
  await env.MEDIA.put(secondaryKey(versionId), JSON.stringify(files));
  await env.DB.prepare("UPDATE site_versions SET secondary_pending=0 WHERE id=?").bind(versionId).run();
}

export async function discovery(request: Request, env: Env, id: string, path: string, release: Release) {
  if (!siteFiles.includes(path) && !path.endsWith(ATOM)) return;
  if (!siteFiles.includes(path) && !path.startsWith("/tag/") && path !== "/notes/feed.xml"
      && !release.design.input.settings.reading.sections.some((section) => section.path + ATOM === path)) return;
  if ((path === SHORT || path === FULL) && release.design.input.settings.seo.llmsTxt === false) return;
  const read = readContent(env);
  const rawPart = path === MAP ? new URL(request.url).searchParams.get("part") : null;
  const part = rawPart === null ? undefined : Number(rawPart) - 1;
  if (part !== undefined && (!Number.isSafeInteger(part) || part < 0 || part >= leafGroups(release.design.changes!).length)) return null;
  const type = path === MAP ? "application/xml" : path === RSS ? "application/rss+xml" : path.endsWith(ATOM) ? "application/atom+xml" : "text/plain";
  const etag = '"' + id + "-" + path + "-" + (part ?? "all") + '"';
  const headers = { ...NO_CACHE, "Content-Type": type + "; charset=utf-8", ETag: etag };
  const extraFeed = !siteFiles.includes(path);
  const extra = extraFeed ? (await feed(release, path, read))[path] : undefined;
  if (extraFeed && !extra) return null;
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") return new Response(null, { headers });
  const stored = !extra && part === undefined ? await env.MEDIA.get(secondaryKey(id)) : null;
  const value = extra ?? (await stored?.json<Files>())?.[path];
  if (value !== undefined) return new Response(value, { headers });
  if (path === MAP) {
    const list = await readVersionList(env, id);
    if (!list) throw new Error("Missing discovery release");
    return new Response(await sitemap(release, list, read, part), { headers });
  }
  if (path === SHORT || path === FULL) {
    const parts = textParts(release, read, path);
    const encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await parts.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      },
      async cancel() { await parts.return(); },
    }), { headers });
  }
  return new Response((await feed(release, path, read))[path], { headers });
}
