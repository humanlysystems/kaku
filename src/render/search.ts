// The two search parts Kaku draws (docs/design.md, "Parts Kaku draws"): the header search box and the
// search page's form and results. Both are plain HTML that works without scripts; the classes are
// stable for theme stylesheets. A theme places the box with {{> kaku/search-box}} (src/theme-format/parts.ts).

import { SEARCH_LIMITS } from "../config";
import type { SearchSettings } from "../db/settings";
import { html, raw, type SafeHtml } from "../lib/html";
import type { SearchPageData, SiteSearchData } from "./types";

export const SEARCH_PATH = "/search";
export const SEARCH_INDEX_PATH = "/search-index.json";

/**
 * Where the Worker writes the form and results into the search page. The page is drawn once per site
 * version by the theme, with this comment as its text; each query only fills it in.
 */
export const SEARCH_MARKER = "<!--kaku:search-results-->";

export const siteSearchData = (search: SearchSettings | undefined, remote = false): SiteSearchData | undefined =>
  search?.enabled && search.covers.length > 0 ? { action: SEARCH_PATH, indexUrl: remote ? `${SEARCH_INDEX_PATH}?q=` : SEARCH_INDEX_PATH, maxQueryChars: SEARCH_LIMITS.queryChars } : undefined;

/** The magnifier the Minimal search mocks draw; a theme sizes it with CSS. */
const SEARCH_ICON = raw('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"></circle><path d="m16 16 4 4"></path></svg>');

/**
 * The header's search button and box (MinimalSearchOpen mockup). Without scripts the button is a link
 * to the results page and the box stays hidden; the live search script opens the box in place.
 */
export function searchBoxHtml(search: SiteSearchData | undefined): SafeHtml {
  if (!search) return html``;
  return html`<a class="search-toggle" href="${search.action}" aria-label="Search" aria-controls="site-search" data-search-toggle>${SEARCH_ICON}</a>
<search class="search-box" id="site-search" data-search-box data-search-index="${search.indexUrl}" hidden>
<form action="${search.action}" method="get" role="search"><label for="site-search-q">Search this site</label><span class="search-field">${SEARCH_ICON}<input id="site-search-q" name="q" type="search" maxlength="${search.maxQueryChars}" autocomplete="off" aria-describedby="site-search-status"></span><button type="button" data-search-close>Close</button></form>
<p id="site-search-status" class="search-status" role="status" data-search-status></p>
<ul class="search-live" aria-label="Search results" data-search-list></ul>
<a class="search-all" href="${search.action}" data-search-all hidden></a>
</search>`;
}

const resultsHeading = (data: SearchPageData): string => `${data.total} ${data.total === 1 ? "result" : "results"} for “${data.query}”`;

/** The no-results note. Its suggestion names the query's first word when there are several (MinimalSearchEmpty mockup). */
function emptyNote(data: SearchPageData): SafeHtml {
  const words = data.query.split(" ");
  const suggestion = words.length > 1 ? `Try one word, such as “${words[0]}”, or check the spelling.` : "Check the spelling, or try another word.";
  return html`<div class="search-empty" role="status"><p>No results for “${data.query}”</p><p>${suggestion} Search looks at titles and the text of ${data.covers}.</p></div>`;
}

/** The search page's form and, once there is a query, its results (MinimalSearchResults mockup). */
export function searchPageHtml(data: SearchPageData): SafeHtml {
  const form = html`<form class="search-form" action="${SEARCH_PATH}" method="get" role="search"><label for="search-q">Search this site</label><span class="search-field">${SEARCH_ICON}<input id="search-q" name="q" type="search" value="${data.query}" maxlength="${SEARCH_LIMITS.queryChars}"></span><button type="submit">Search</button></form>`;
  if (!data.query) return form;
  if (data.total === 0) return html`${form}\n${emptyNote(data)}`;
  const items = data.results.map(
    (result) => html`<li><a href="${result.path}">${result.title}</a><span class="search-result-meta">${result.section}${result.section && result.date ? " · " : ""}${result.date ? html`<time>${result.date}</time>` : ""}</span><p>${result.excerpt}</p></li>`,
  );
  return html`${form}
<section class="search-results" aria-labelledby="search-results-title"><h2 id="search-results-title">${resultsHeading(data)}</h2><ol>${items}</ol></section>`;
}
