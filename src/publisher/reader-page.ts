// Resolve one route from the published index. The caller checks the revision
// again before returning or caching the response, including negative results.
import { publicSlugs } from "../content/profiles";
import { DEFAULT_FEED_ITEMS, NOTES_PATH, SEARCH_LIMITS } from "../config";
import { homeShowsOf } from "../db/settings";
import type { BuildInput } from "../render/input";
import type { CollectionFacts, PageWindow } from "../render/site";
import { parseFields } from "../render/entry-fields";
import { CONTACT_PAGE_PATH } from "../render/comments";
import { isBundled } from "../../themes/index";
import { COMMENT_PAGE, readInput } from "./build";
import { settingsOf } from "./reader-cache";
import type { ReaderHead } from "./reader-index";

type Counts = { list: string; section: string; total: number; label: string | null };
type Item = { entry: string; section: string; kind: string; dated: string; standalone: number };
const ids = (rows: D1Result<unknown>) => rows.results.map((r) => (r as { entry: string }).entry);

export async function loadEntries(env: Env, head: ReaderHead, selected: string[], comments: string | null = null, commentPage = 1) {
  const input = await readInput(env, null, null, selected, head, comments, commentPage);
  const byId = new Map(input.entries.map((e) => [e.entryId, e]));
  input.entries = selected.flatMap((id) => byId.get(id) ?? []);
  input.remoteSearch = true;
  return input;
}

export const authors = publicSlugs;

export async function readerPage(env: Env, head: ReaderHead, path: string, preview?: Partial<BuildInput>, query = new URLSearchParams()) {
  const db = env.DB;
  const { slot } = head;
  const settings = preview?.settings ?? settingsOf(head);
  const { reading } = settings;
  const feed = path === "/rss.xml" || path.endsWith("/feed.xml");
  const parts = /^(.*)\/page\/([1-9]\d*)$/.exec(path);
  const base = feed ? path.slice(0, -9) || "feed" : (parts?.[1] ?? path);
  const author = base.startsWith("/author/")
    ? ((await db.prepare("SELECT id FROM users WHERE author_slug=?").bind(base.slice(8)).first<string>("id")) ??
      [...(await authors(db))].find(([, slug]) => "/author/" + slug === base)?.[0])
    : null;
  const section = reading.sections.find((s) => s.path === base);
  const list = author ? "author:" + author : section?.type === "project" ? "projects" : base;
  const page = Number(parts?.[2] ?? 1);
  const per = feed ? (reading.feedItems ?? DEFAULT_FEED_ITEMS) : (section?.perPage ?? reading.postsPerPage);
  const offset = (page - 1) * per;
  const top = (name: string, n: number, skip = 0, latest = false) =>
    db
      .prepare(`SELECT entry FROM reader_members WHERE slot=? AND list=? ORDER BY ${latest ? "" : "priority,"}dated DESC,entry LIMIT ? OFFSET ?`)
      .bind(slot, name, n, skip);
  const home = path === "/" ? homeShowsOf(reading) : null;
  const homeLists = home ? [...reading.sections.map((s) => (s.type === "project" ? "projects" : s.path)), NOTES_PATH] : [];
  const primary = [list, "feed", NOTES_PATH, ...reading.sections.map((s) => (s.type === "project" ? "projects" : s.path))];
  const pageOf = (param: string) => {
    const n = Number(query.get(param));
    return Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000 ? n : 1;
  };
  const commentPage = pageOf("comments");
  const tagPage = pageOf("tags");
  const theme = settings.appearance.theme;
  const showTags =
    !feed &&
    !path.startsWith("/_kaku/") &&
    (path === "/search" ||
      list.startsWith("/tag/") ||
      !isBundled(theme) ||
      theme === "wall" ||
      (path === "/" && (theme === "journal" || theme === "reference")));
  const [counts, route, records, contact, aliases, ...homeRows] = await db.batch([
    db
      .prepare("SELECT * FROM reader_counts WHERE slot=? AND list IN (SELECT value FROM json_each(?)) ORDER BY list,section")
      .bind(slot, JSON.stringify(primary)),
    db.prepare("SELECT entry,kind,section,dated,standalone FROM reader_entries WHERE slot=? AND path=?").bind(slot, path),
    top(list, per, Number.isSafeInteger(offset) ? offset : 0, feed),
    db.prepare("SELECT 1 FROM reader_entries WHERE slot=? AND path=?").bind(slot, CONTACT_PAGE_PATH),
    db
      .prepare(
        `SELECT r.path,e.path target FROM reader_redirects r JOIN reader_entries e ON e.slot=r.slot AND e.entry=r.entry
      WHERE r.slot=? AND r.path=? AND e.standalone=1 UNION ALL SELECT path,target FROM reader_links WHERE slot=? AND path=?`,
      )
      .bind(slot, path, slot, path),
    ...homeLists.map((name) => top(name, Math.max(20, reading.sections.find((s) => s.path === name)?.perPage ?? reading.postsPerPage))),
  ]);
  const facts: CollectionFacts = { home: {}, latest: {}, tags: [], totals: {}, notes: 0, contact: !!contact?.results.length };
  const tagCounts = new Map<string, CollectionFacts["tags"][number]>();
  const totals = new Map<string, number>();
  let main: Counts | undefined;
  for (const row of counts!.results as Counts[]) {
    totals.set(row.list, (totals.get(row.list) ?? 0) + row.total);
    if (row.list === list && (!main || main.total < row.total)) main = row;
    if (row.label) {
      const tag = tagCounts.get(row.list) ?? {
        kind: "tag",
        name: row.label,
        slug: row.list.slice(5),
        path: row.list,
        count: 0,
        feedPath: row.list + "/feed.xml",
      };
      tag.count = (tag.count ?? 0) + row.total;
      tagCounts.set(row.list, tag);
    }
  }
  facts.tags = [...tagCounts.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name));
  for (const s of reading.sections) facts.totals[s.path] = totals.get(s.type === "project" ? "projects" : s.path) ?? 0;
  facts.notes = totals.get(NOTES_PATH) ?? 0;
  const total = totals.get(list) ?? 0;
  const own = route!.results[0] as Item | undefined;
  const window: PageWindow = { ids: [] };
  const pages = Math.max(1, Math.ceil(total / per));
  const validList = !!section || list === NOTES_PATH || !!author || list.startsWith("/tag/");
  const validFeed = feed && (list === "feed" || section?.type === "post" || (total > 0 && (list === NOTES_PATH || list.startsWith("/tag/"))));
  if (own?.standalone) {
    window.ids = [own.entry];
    if (own.kind === "page" || own.kind === "post") window.editableId = own.entry;
    if (own.kind === "post") window.section = own.section;
    const group = own.kind === "note" ? NOTES_PATH : own.kind === "project" ? "projects" : own.section;
    if (group && own.kind !== "page") {
      const adjacent = (newer: boolean) =>
        db
          .prepare(
            `SELECT entry FROM reader_members WHERE slot=? AND list=? AND
        (dated,entry) ${newer ? ">" : "<"} (?,?) ORDER BY dated ${newer ? "ASC" : "DESC"},entry ${newer ? "ASC" : "DESC"} LIMIT 1`,
          )
          .bind(slot, group, own.dated, own.entry);
      const [before, after, latest] = await db.batch([adjacent(true), adjacent(false), top(group, 4, 0, true)]);
      window.ids.push(...ids(before!), ...ids(after!), ...ids(latest!));
    }
  } else if (home) {
    homeRows.forEach((r) => window.ids.push(...ids(r)));
    if (home.kind === "page") {
      window.editableId = home.entryId;
      window.ids.push(home.entryId);
    }
    for (const block of reading.home) if (block.kind === "page") window.ids.push(block.entryId);
  } else if (validFeed) window.ids = ids(records!);
  else if (validList && page <= pages && (!parts || page > 1) && (total || section)) {
    const url = (n: number) => (n === 1 ? base : base + "/page/" + n);
    window.ids = ids(records!);
    window.mainSection = main?.section || null;
    window.list = { total, pagination: { page, pages, previous: page > 1 ? url(page - 1) : null, next: page < pages ? url(page + 1) : null } };
  } else if (path === "/search") {
    const first = reading.sections.find((s) => s.type === "post");
    if (first) window.ids = ids(await top(first.path, SEARCH_LIMITS.recentOnEmpty, 0, true).all());
  }
  window.ids = [...new Set(window.ids)];
  const commentId = own?.standalone && ["post", "note"].includes(own.kind) && reading.comments?.enabled ? own.entry : null;
  const input = Object.assign(await loadEntries(env, head, validFeed ? [] : window.ids, commentId, commentPage), preview);
  // The templates that list all tags get a bounded directory. Other pages
  // only need the counts for terms actually used by the selected entries.
  const navigation: { key: "tags" | "comments"; page: number; more: boolean }[] = [];
  const article = commentId ? input.entries.find((e) => e.entryId === commentId) : undefined;
  if (commentId && article && parseFields(article.fields_json).comments !== false && (commentPage > 1 || (input.comments?.length ?? 0) >= COMMENT_PAGE)) {
    const more = !!(await db
      .prepare("SELECT 1 FROM comments WHERE entry_id=? AND status IN ('approved','deleted') ORDER BY created_at,id LIMIT 1 OFFSET ?")
      .bind(commentId, commentPage * COMMENT_PAGE)
      .first());
    if (more || commentPage > 1) navigation.push({ key: "comments", page: commentPage, more });
  }
  if (!feed && (showTags || input.entries.some((e) => e.tags.length))) {
    const directory = showTags
      ? await db
          .prepare(
            `SELECT list,SUM(total) total,MIN(label) label FROM reader_counts
      WHERE slot=? AND list>='/tag/' AND list<'/tag0' GROUP BY list ORDER BY total DESC, list LIMIT 129 OFFSET ?`,
          )
          .bind(slot, (tagPage - 1) * 128)
          .all<Counts>()
      : null;
    const rows =
      directory ??
      (await db
        .prepare(
          `SELECT list,SUM(total) total,MIN(label) label FROM reader_counts WHERE slot=? AND list IN
      (SELECT list FROM reader_members WHERE slot=? AND entry IN (SELECT value FROM json_each(?)) AND label IS NOT NULL) GROUP BY list`,
        )
        .bind(slot, slot, JSON.stringify(window.ids))
        .all<Counts>());
    if (directory && (tagPage > 1 || rows.results.length > 128)) navigation.push({ key: "tags", page: tagPage, more: rows.results.length > 128 });
    const selected = directory ? rows.results.slice(0, 128) : rows.results;
    for (const row of selected)
      if (row.label)
        tagCounts.set(row.list, {
          kind: "tag",
          name: row.label,
          slug: row.list.slice(5),
          path: row.list,
          count: row.total,
          feedPath: row.list + "/feed.xml",
        });
    facts.tags = [...tagCounts.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name));
  }
  input.remoteSearch = (totals.get("feed") ?? 0) > 512;
  input.videosChangedAt = head.video_date ?? undefined;
  return {
    input,
    window,
    facts,
    validFeed,
    navigation,
    redirect: (aliases!.results[0] as { target: string } | undefined)?.target,
    videos: { youtube: !!(head.videos & 1), vimeo: !!(head.videos & 2) },
  };
}
