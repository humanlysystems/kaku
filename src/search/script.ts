// The live search script: the header's search box shows the first results as the reader types, from
// the same index the /search page reads and with the same matching (tools.ts). Without the script the
// search button is a plain link to /search and the box is a plain form, so search still works.

import { SEARCH_LIMITS } from "../config";
import { type SearchIndex, type SearchTools, searchTools } from "./tools";

/** Results the box lists before "See all N results" (MinimalSearchOpen mockup). */
export const LIVE_RESULTS = 5;

/** The parts of the browser the script touches, named so a test can stand in for them. */
export interface LiveSearchElement {
  hidden: boolean;
  textContent: string | null;
  innerHTML: string;
  value: string;
  href: string;
  dataset: Record<string, string | undefined>;
  querySelector(selector: string): LiveSearchElement | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: { key?: string; preventDefault(): void }) => void): void;
  focus(): void;
}

export interface LiveSearchPage {
  document: { querySelector(selector: string): LiveSearchElement | null };
  fetch: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
}

export interface LiveSearchSettings {
  liveResults: number;
  queryChars: number;
  queryWords: number;
}

/** What the box says for a query: the status line and whether "See all" shows. */
export function liveStatus(total: number, query: string, shown: number): { status: string; seeAll: boolean } {
  if (!query) return { status: "", seeAll: false };
  if (total === 0) return { status: `No results for “${query}”.`, seeAll: false };
  if (total > shown) return { status: `${total} results. Showing the first ${shown}.`, seeAll: true };
  return { status: total === 1 ? "1 result." : `${total} results.`, seeAll: false };
}

export function runLiveSearch(page: LiveSearchPage, tools: SearchTools, settings: LiveSearchSettings, status: typeof liveStatus): void {
  const { document } = page;
  const box = document.querySelector("[data-search-box]");
  const toggle = document.querySelector("[data-search-toggle]");
  const input = box?.querySelector("input[name=q]");
  const list = box?.querySelector("[data-search-list]");
  const line = box?.querySelector("[data-search-status]");
  const all = box?.querySelector("[data-search-all]");
  if (!box || !toggle || !input || !list || !line || !all) return;
  let index: Promise<SearchIndex | null> | null = null;
  // One read per page; a failed read leaves the box as a plain form that goes to the results page.
  const load = () => (index ??= page.fetch(box.dataset.searchIndex ?? "/search-index.json").then((response) => (response.ok ? (response.json() as Promise<SearchIndex>) : null)).catch(() => null));

  const open = (shown: boolean) => {
    box.hidden = !shown;
    toggle.setAttribute("aria-expanded", String(shown));
    if (shown) input.focus();
    else toggle.focus();
  };
  toggle.setAttribute("role", "button");
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", (event) => {
    event.preventDefault();
    open(box.hidden);
    if (!remote) void load();
  });
  box.querySelector("[data-search-close]")?.addEventListener("click", () => open(false));
  box.addEventListener("keydown", (event) => {
    if (event.key === "Escape") open(false);
  });

  const item = (entry: SearchIndex["entries"][number], stems: string[]) => {
    const meta = [entry.s, entry.d].filter(Boolean).join(" · ");
    // markWords escapes every character it does not mark, so the HTML holds only <mark> tags.
    return `<li><span><a href="${encodeURI(entry.p)}">${tools.markWords(entry.t, stems)}</a>${meta ? `<span class="search-result-meta">${tools.markWords(meta, [])}</span>` : ""}</span><span class="search-result-excerpt">${tools.markWords(entry.e, stems)}</span></li>`;
  };

  const endpoint = box.dataset.searchIndex;
  const remote = endpoint?.endsWith("?q=");
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  input.addEventListener("input", () => {
    const query = input.value.replace(/\s+/g, " ").trim().slice(0, settings.queryChars);
    const asked = ++latest;
    const show = (loaded: (SearchIndex & { total?: number }) | null) => {
      // A slower answer for an older query never replaces a newer one.
      if (asked !== latest || !loaded) return;
      const found = query ? tools.findEntries(loaded, query, settings) : { entries: [], stems: [] };
      const shown = found.entries.slice(0, settings.liveResults);
      const total = loaded.total ?? found.entries.length;
      const said = status(total, query, shown.length);
      list.innerHTML = shown.map((entry) => item(entry, found.stems)).join("");
      line.textContent = said.status;
      all.hidden = !said.seeAll;
      all.textContent = `See all ${total} results`;
      all.href = `/search?q=${encodeURIComponent(query)}`;
    };
    if (!remote) return void load().then(show);
    if (timer !== undefined) clearTimeout(timer);
    if (!query) return show({ v: 1, entries: [], c: [] });
    timer = setTimeout(() => {
      void page.fetch(endpoint + encodeURIComponent(query)).then((r) => r.ok ? r.json() as Promise<SearchIndex> : null).then(show).catch(() => show(null));
    }, 250);
  });
}

/** The file the browser loads. `__name` stands in for the helper the Worker's bundler wraps inner functions in. */
export const LIVE_SEARCH_SCRIPT = `(() => {
const __name = (value) => value;
(${runLiveSearch.toString()})({ document, fetch: (url) => fetch(url, { credentials: "omit" }) }, (${searchTools.toString()})(), ${JSON.stringify({ liveResults: LIVE_RESULTS, queryChars: SEARCH_LIMITS.queryChars, queryWords: SEARCH_LIMITS.queryWords })}, ${liveStatus.toString()});
})();
`;
