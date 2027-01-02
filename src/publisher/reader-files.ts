import { readBody, bodyText } from "../content/body";
import { MEMORY, SEARCH_LIMITS } from "../config";
import { escapeHtml } from "../lib/html";
import { DEFAULT_SETTINGS } from "../db/settings";
import { cleanQuery } from "../search/index";
import { searchTools, type SearchIndex, type SearchIndexEntry } from "../search/tools";
import { dateFormatter, renderData } from "../render/site";
import { atomParts, rssParts, type FeedInfo, fullTextItem, llmsFull, llmsIndex } from "../render/generated";
import type { ReaderHead } from "./reader-index";
import { settingsOf } from "./reader-cache";
import { authors, loadEntries } from "./reader-page";

export function stream(parts: AsyncGenerator<string>) {
  const encode = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await parts.next();
      if (next.done) controller.close();
      else controller.enqueue(encode.encode(next.value));
    },
    async cancel() {
      await parts.return(undefined);
    },
  });
}

async function checkRevision(env: Env, head: ReaderHead) {
  if (!(await env.DB.prepare("SELECT 1 FROM reader_head WHERE id=1 AND revision=?").bind(head.revision).first()))
    throw Error("The site changed during export. Retry with the current revision.");
}

type SearchRow = { search: string; kind: string; section: string; dated: string };
export async function searchReader(env: Env, head: ReaderHead, sent: string | null, full = false) {
  const input = await loadEntries(env, head, []);
  const { site, sections } = renderData(input);
  const format = dateFormatter(site);
  const covers = (input.settings.reading.search ?? DEFAULT_SETTINGS.reading.search!).covers;
  const empty: SearchIndex = { v: 1, c: covers, entries: [] };
  const tools = searchTools();
  const query = cleanQuery(sent);
  const { stems } = tools.findEntries(empty, query, SEARCH_LIMITS);
  const where = "e.slot=? AND e.search IS NOT NULL AND (CASE WHEN e.kind='note' THEN 'post' ELSE e.kind END) IN (SELECT value FROM json_each(?))";
  const args = [head.slot, JSON.stringify(covers)];
  const item = (row: SearchRow) => {
    const { tw: _titleWords, ...value } = JSON.parse(row.search) as SearchIndexEntry & { tw?: string };
    value.d = row.kind === "page" || row.kind === "project" ? "" : format(row.dated);
    value.s = sections.find((s) => (row.kind === "project" ? s.type === "project" : s.path === row.section))?.name ?? value.s;
    return value;
  };
  async function* index() {
    yield JSON.stringify(empty).slice(0, -2);
    let cursor: { dated: string; entry: string } | undefined;
    for (;;) {
      const rows = await env.DB.prepare(
        `SELECT e.entry,e.search,e.kind,e.section,e.dated FROM reader_entries e WHERE ${where}
        ${cursor ? "AND e.dated<=? AND (e.dated<? OR e.entry>?)" : ""}
        ORDER BY e.dated DESC,e.entry LIMIT 256`,
      )
        .bind(...args, ...(cursor ? [cursor.dated, cursor.dated, cursor.entry] : []))
        .all<SearchRow & { entry: string }>();
      await checkRevision(env, head);
      if (!rows.results.length) break;
      yield (cursor ? "," : "") + JSON.stringify(rows.results.map(item)).slice(1, -1);
      cursor = rows.results.at(-1);
    }
    yield "]}";
  }
  if (full) return { ...empty, total: 0, body: stream(index()) };
  if (!stems.length) return { ...empty, total: 0 };
  const match = stems.map((s) => '"' + s.replaceAll('"', '""') + '"').join(" AND ");
  const result = await env.DB.prepare(
    `SELECT e.search,e.kind,e.section,e.dated,COUNT(*) OVER() AS total
    FROM reader_search JOIN reader_entries e ON e.rowid=reader_search.rowid
    WHERE reader_search MATCH ? AND ${where}
    ORDER BY (SELECT COUNT(*) FROM json_each(?) WHERE instr(' '||json_extract(e.search,'$.tw')||' ',' '||value||' ')>0) DESC,
      e.kind IN ('post','note') DESC,e.dated DESC,e.entry LIMIT ?`,
  )
    .bind(match, ...args, JSON.stringify(stems), SEARCH_LIMITS.results)
    .all<SearchRow & { total: number }>();
  return { ...empty, entries: result.results.map(item), total: result.results[0]?.total ?? 0 };
}

// Limit decoded publication bytes, even if the site serves full articles
// and every post in a feed is close to the editor's size limit.
async function* batches(env: Env, head: ReaderHead, ids: string[]) {
  if (!ids.length) return;
  const { results } = await env.DB.prepare(
    `SELECT e.entry,length(CAST(p.data_json AS BLOB)) bytes
    FROM reader_entries e JOIN entry_publications p ON p.id=e.publication
    WHERE e.slot=? AND e.entry IN (SELECT value FROM json_each(?))`,
  )
    .bind(head.slot, JSON.stringify(ids))
    .all<{ entry: string; bytes: number }>();
  const sizes = new Map(results.map((row) => [row.entry, row.bytes]));
  let from = 0;
  while (from < ids.length) {
    let to = from,
      bytes = 0;
    while (to < ids.length && to - from < 24) {
      bytes += sizes.get(ids[to]!) ?? 0;
      if (to > from && bytes > MEMORY.articleBatch) break;
      to++;
    }
    const input = await loadEntries(env, head, ids.slice(from, to));
    await checkRevision(env, head);
    yield renderData(input).entries;
    from = to;
  }
}

export async function* feedXml(env: Env, head: ReaderHead, ids: string[], site: ReturnType<typeof renderData>["site"], rss: boolean, feed?: FeedInfo) {
  const parts = rss ? rssParts : atomParts;
  let writer: ReturnType<typeof parts> | undefined;
  for await (const entries of batches(env, head, ids)) {
    if (!writer) {
      writer = parts(site, entries[0]?.updatedAt ?? head.changed, feed);
      yield writer.start;
    }
    for (const entry of entries) yield writer.item(entry);
  }
  if (!writer) {
    writer = parts(site, head.changed, feed);
    yield writer.start;
  }
  yield writer.end;
}

const PART = 10000;
export async function sitemap(env: Env, head: ReaderHead, part: string | null) {
  const db = env.DB;
  const settings = settingsOf(head);
  const { sections, postsPerPage } = settings.reading;
  const project = sections.find((s) => s.type === "project")?.path;
  const per = Object.fromEntries(sections.map((s) => [s.type === "project" ? "projects" : s.path, s.perPage ?? postsPerPage]));
  const lists = `SELECT list, CAST((SUM(total) + coalesce(p.value, ?) - 1) / coalesce(p.value, ?) AS INTEGER) AS n
    FROM reader_counts LEFT JOIN json_each(?) p ON p.key=list
    WHERE slot=? AND (list LIKE '/%' OR list LIKE 'author:%' OR (list='projects' AND ? IS NOT NULL))
    GROUP BY list`;
  const args = [postsPerPage, postsPerPage, JSON.stringify(per), head.slot, project ?? null];
  const [total, extra] = await Promise.all([
    db.prepare("SELECT count(*) n FROM reader_entries WHERE slot=? AND standalone=1").bind(head.slot).first<number>("n"),
    db
      .prepare(`SELECT sum(n) n FROM (${lists})`)
      .bind(...args)
      .first<number>("n"),
  ]);
  const entries = Math.max(1, Math.ceil((total ?? 0) / PART));
  const listPages = Math.max(1, Math.ceil((extra ?? 0) / PART));
  const pages = entries + listPages - 1;
  const origin = escapeHtml(head.origin);
  if (part === null && pages > 1) {
    async function* index() {
      yield '<?xml version="1.0" encoding="utf-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
      for (let i = 1; i <= pages; i++) yield "<sitemap><loc>" + origin + "/sitemap.xml?part=" + i + "</loc></sitemap>";
      yield "</sitemapindex>\n";
    }
    return stream(index());
  }
  const page = Number(part ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > pages || String(page) !== (part ?? "1")) return null;
  async function* urls() {
    yield '<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">';
    const chunk = new Map<string, string>();
    function flush() {
      const xml = [...chunk.keys()]
        .sort()
        .map((path) => "<url><loc>" + origin + escapeHtml(path) + "</loc>" + chunk.get(path) + "</url>")
        .join("");
      chunk.clear();
      return xml;
    }
    if (page === 1) {
      chunk.set("/", "");
      if (settings.privacy?.policy) chunk.set("/privacy", "");
      for (const section of sections) chunk.set(section.path, "");
    }
    if (page === 1 || page > entries) {
      let skip = page === 1 ? 0 : (page - entries) * PART;
      let remaining = PART,
        cursor = "";
      let slugs: Map<string, string> | undefined;
      while (remaining) {
        const rows = await db
          .prepare(
            `SELECT l.*,u.author_slug FROM (${lists}) l LEFT JOIN users u ON l.list LIKE 'author:%' AND u.id=substr(l.list,8) WHERE l.list>? ORDER BY l.list LIMIT 128`,
          )
          .bind(...args, cursor)
          .all<{ list: string; n: number; author_slug: string | null }>();
        await checkRevision(env, head);
        if (!rows.results.length) break;
        for (const { list, n, author_slug } of rows.results) {
          cursor = list;
          if (skip >= n) {
            skip -= n;
            continue;
          }
          let path = list === "projects" ? project : list;
          if (list.startsWith("author:")) {
            const slug = author_slug ?? (slugs ??= await authors(db)).get(list.slice(7));
            path = slug ? "/author/" + slug : undefined;
          }
          for (let i = skip + 1; i <= n && remaining; i++, remaining--) {
            if (!path || (i === 1 && sections.some((s) => s.path === path))) continue;
            chunk.set(i === 1 ? path : path + "/page/" + i, "");
            if (chunk.size === 128) yield flush();
          }
          skip = 0;
          if (!remaining) break;
        }
        if (rows.results.length < 128) break;
      }
    }
    if (page <= entries) {
      let cursor: { dated: string; entry: string } | undefined;
      for (let left = PART; left > 0;) {
        const limit = Math.min(left, 256);
        const rows = await db
          .prepare(
            `SELECT e.dated,e.entry,e.path,e.modified,m.r2_key AS image FROM reader_entries e
          LEFT JOIN media m ON e.cover=m.id AND m.trashed_at IS NULL WHERE e.slot=? AND e.standalone=1
          ${cursor ? "AND e.dated<=? AND (e.dated<? OR e.entry>?)" : ""}
          ORDER BY e.dated DESC,e.entry LIMIT ? OFFSET ?`,
          )
          .bind(head.slot, ...(cursor ? [cursor.dated, cursor.dated, cursor.entry] : []), limit, cursor ? 0 : (page - 1) * PART)
          .all<{ dated: string; entry: string; path: string; modified: string; image: string | null }>();
        await checkRevision(env, head);
        for (const row of rows.results)
          chunk.set(
            row.path,
            "<lastmod>" +
              escapeHtml(row.modified) +
              "</lastmod>" +
              (row.image ? "<image:image><image:loc>" + origin + "/" + escapeHtml(row.image) + "</image:loc></image:image>" : ""),
          );
        if (chunk.size) yield flush();
        if (rows.results.length < limit) break;
        cursor = rows.results.at(-1);
        left -= limit;
      }
    }
    if (chunk.size) yield flush();
    yield "</urlset>\n";
  }
  return stream(urls());
}

// Use the indexed public title (including note labels) and the frozen
// publication. Text downloads need no page templates, media or tag lookups.
export async function* exportText(env: Env, head: ReaderHead, full: boolean) {
  const { site } = renderData(await loadEntries(env, head, []));
  const opening = llmsIndex(site, "", []);
  const separator = llmsFull(site, []).between;
  yield full ? site.title : llmsIndex(site, settingsOf(head).seo.llmsSummary, []);
  for (const type of ["post", "note", "page", "project"] as const) {
    if (full && type === "project") continue;
    let cursor = "";
    for (;;) {
      // Bound the result by both count and bytes. A large article travels
      // alone. The short index never transfers article bodies to the Worker.
      const rows = await env.DB.prepare(`WITH batch AS (
        SELECT e.entry,e.publication,${full ? "length(CAST(p.data_json AS BLOB))" : "0"} AS bytes
        FROM reader_entries e ${full ? "JOIN entry_publications p ON p.id=e.publication" : ""}
        WHERE e.slot=?1 AND e.kind=?2 AND e.standalone=1 AND e.entry>?3 ORDER BY e.entry LIMIT 256
      ), sizes AS (
        SELECT entry,publication,sum(bytes) OVER (ORDER BY entry) AS size,row_number() OVER (ORDER BY entry) AS pos FROM batch
      )
      SELECT b.entry,e.path,json_extract(e.search,'$.t') AS title,json_extract(p.data_json,'$.excerpt') AS excerpt
        ${full ? `,e.modified AS updatedAt,json_extract(p.data_json,'$.body_json') AS body,
          coalesce(nullif(u.name,''),json_extract(p.data_json,'$.author')) AS author` : ""}
      FROM sizes b JOIN reader_entries e ON e.slot=?1 AND e.entry=b.entry
      JOIN entry_publications p ON p.id=b.publication
      ${full ? "LEFT JOIN entries a ON a.id=b.entry LEFT JOIN users u ON u.id=coalesce(json_extract(p.data_json,'$.author_id'),a.created_by)" : ""}
      WHERE b.pos=1 OR b.size<=${MEMORY.exportBatch} ORDER BY b.entry`)
        .bind(head.slot, type, cursor)
        .all<{ entry: string; path: string; title: string; excerpt: string; body: string; updatedAt: string; author: string }>();
      if (!rows.results.length) break;
      if (full) {
        yield rows.results.map(row => separator + fullTextItem(site, { ...row, text: bodyText(readBody(row.body)) })).join("");
      } else {
        const text = llmsIndex(site, "", rows.results.map(row => ({ ...row, type }))).slice(opening.length);
        yield cursor ? "\n" + text.slice(text.indexOf("\n\n") + 2) : text;
      }
      cursor = rows.results.at(-1)!.entry;
    }
  }
  if (full) yield "\n";
}
