// Site search on the server: the index each publish builds into the site version, and the results
// the /search page shows for one query. Matching itself is in tools.ts, shared with the browser.

import { SEARCH_LIMITS } from "../config";
import type { SearchSettings, SearchType } from "../db/settings";
import { plainExcerpt } from "../lib/excerpt";
import { raw } from "../lib/html";
import type { PiecedFile } from "../render/generated";
import type { PublishedEntry, SearchPageData, SectionInfo } from "../render/types";
import { type SearchIndex, type SearchIndexEntry, searchTools } from "./tools";

const tools = searchTools();

const TYPE_WORDS: Record<SearchType, string> = { post: "posts", page: "pages", project: "projects" };

/** Notes are short posts, so search covers them whenever it covers posts (docs/design.md, "Notes"). */
const searchTypeOf = (type: PublishedEntry["type"]): SearchType => (type === "note" ? "post" : type);

/** Posts and notes carry a date and come first, newest first. */
const isDated = (entry: PublishedEntry): boolean => entry.type === "post" || entry.type === "note";

/** What search covers, in words: "posts, pages and projects". */
export function coversText(covers: readonly SearchType[]): string {
  const words = covers.map((type) => TYPE_WORDS[type]);
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? "");
}

/** Shared by the archived search index and the D1 reader. */
export function searchText(title:string, subtitle:string, excerpt:string, text:string, tags: readonly string[]) {
  return {
    e: plainExcerpt(excerpt || text, SEARCH_LIMITS.excerptChars),
    w: tools.stemsOf(`${title} ${subtitle} ${excerpt} ${text} ${tags.join(" ")}`, SEARCH_LIMITS.wordsPerEntry),
  };
}

/** The label under a result's title, as the results list writes it (MinimalSearchResults mockup). */
function sectionLabel(entry: PublishedEntry, sections: readonly SectionInfo[]): string {
  if (entry.type === "page") return "Page";
  if (entry.type === "project") return sections.find((section) => section.type === "project")?.name ?? "Projects";
  if (entry.type === "note") return "Notes";
  return sections.find((section) => section.path === entry.section)?.name ?? "";
}

/**
 * The index for one site version: every published entry of the kinds search covers, newest posts
 * first, then pages and projects. Drafts and scheduled posts never reach a build input, so they are
 * never in it. Entries without a page of their own are left out by the caller.
 */
export function searchIndexFile(entries: readonly PublishedEntry[], sections: readonly SectionInfo[], settings: SearchSettings, formatDate: (iso: string) => string): PiecedFile {
  const covered = entries.filter((entry) => settings.covers.includes(searchTypeOf(entry.type)));
  const ordered = [...covered].sort((a, b) => Number(isDated(b)) - Number(isDated(a)) || b.publishedAt.localeCompare(a.publishedAt));
  const indexed = (entry: PublishedEntry): SearchIndexEntry => ({
    t: entry.title,
    p: entry.path,
    s: sectionLabel(entry, sections),
    d: isDated(entry) ? formatDate(entry.publishedAt) : "",
    ...searchText(entry.title, entry.subtitle, entry.excerpt, entry.text, entry.tags.map((tag) => tag.name)),
  });
  // The list of entries is the last field, so the text ends with the end of the list and of the index.
  const end = "]}";
  const empty: SearchIndex = { v: 1, c: [...settings.covers], entries: [] };
  return { before: JSON.stringify(empty).slice(0, -end.length), between: ",", after: end, pieces: ordered.map((entry) => ({ entry, draw: () => JSON.stringify(indexed(entry)) })) };
}

/** The query as the page reads it: trimmed, and no longer than SEARCH_LIMITS.queryChars. */
export const cleanQuery = (sent: string | null): string => (sent ?? "").replace(/\s+/g, " ").trim().slice(0, SEARCH_LIMITS.queryChars);

/** What the search page shows for a query: at most SEARCH_LIMITS.results results, matched words marked. */
export function searchPage(index: SearchIndex, sent: string | null, covers: readonly SearchType[]): SearchPageData {
  const query = cleanQuery(sent);
  const found = tools.findEntries(index, query, SEARCH_LIMITS);
  return {
    query,
    total: found.entries.length,
    covers: coversText(covers),
    results: found.entries.slice(0, SEARCH_LIMITS.results).map((entry) => ({
      title: raw(tools.markWords(entry.t, found.stems)),
      path: entry.p,
      section: entry.s,
      date: entry.d,
      excerpt: raw(tools.markWords(entry.e, found.stems)),
    })),
  };
}

/** Reads an index file; null when it is not one this code understands. */
export function parseSearchIndex(text: string): SearchIndex | null {
  try {
    const parsed = JSON.parse(text) as Partial<SearchIndex>;
    return parsed.v === 1 && Array.isArray(parsed.entries) && Array.isArray(parsed.c) ? (parsed as SearchIndex) : null;
  } catch {
    // An index that does not parse is treated as missing: /search then serves its page without results.
    return null;
  }
}
