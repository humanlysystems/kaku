// Minimal: text-first, light, dark or the visitor's setting. Posts grouped by year, Charter for
// reading text and IBM Plex Sans for everything else. Screens: docs/design/themes/ (Minimal table).

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import type { HomeBlockData, ListData, PageContext, PublishedEntry, SectionInfo, Theme, ThemeManifest } from "../../src/render/types";
import { pageBody, postBody, projectBody } from "./entry";
import { cards, datedList, masonry, projectList, projectRows, yearList } from "./lists";
import { frame, numberedPagination, paragraphs } from "./parts";
import { newsletterSignup } from "../shared/forms";
import { css } from "./style";
import manifest from "./theme.json";

const theme = manifest as ThemeManifest;
const LAYOUT_IDS = theme.layouts.map((layout) => layout.id);
/** Photo layouts take the wide frame; text lists keep the reading width. */
const WIDE_LAYOUTS = new Set(["cards", "masonry"]);

const layoutOf = (section: SectionInfo): string => (LAYOUT_IDS.includes(section.layout) ? section.layout : (LAYOUT_IDS[0] ?? "year-list"));

function introBlock(context: PageContext, text: string): SafeHtml {
  const { site } = context;
  return html`<section class="intro" aria-label="Introduction"><h1 class="intro-name">${site.ownerName || site.title}</h1>${site.tagline ? html`<p class="intro-tagline">${site.tagline}</p>` : ""}${paragraphs(text, "intro-text")}</section>`;
}

function listBlock(id: string, title: string, body: SafeHtml, more: { href: string; label: string }): SafeHtml {
  return html`<section class="home-block" aria-labelledby="${id}"><h2 class="label" id="${id}">${title}</h2>${body}<a class="more-link" href="${more.href}">${more.label}</a></section>`;
}

function homeBlock(context: PageContext, block: HomeBlockData, index: number): SafeHtml {
  const id = `home-block-${index + 1}`;
  switch (block.kind) {
    case "intro":
      return introBlock(context, block.text);
    case "latest":
      return listBlock(id, block.section.name, yearList(context, block.entries, { headingLevel: 3, showDates: block.section.showDates }), { href: safeUrl(block.section.path) ?? "/", label: `All ${block.section.name} →` });
    case "projects":
      return listBlock(id, block.section.name, projectRows(block.entries, block.section), { href: safeUrl(block.section.path) ?? "/", label: `All ${block.section.name} →` });
    case "page":
      return html`<section class="home-block" aria-labelledby="${id}"><h2 class="label" id="${id}">${block.entry.title}</h2><div class="prose">${block.entry.html}</div></section>`;
  }
}

function home(context: PageContext, blocks: HomeBlockData[]): SafeHtml {
  // The intro block carries the page's h1; without it the site title is the h1, for screen readers.
  const hasIntro = blocks.some((block) => block.kind === "intro");
  return html`<div class="stack">${hasIntro ? "" : html`<h1 class="visually-hidden">${context.site.title}</h1>`}${blocks.map((block, index) => homeBlock(context, block, index))}${newsletterSignup(context, context.site.appearance.mode)}</div>`;
}

function sectionList(context: PageContext, section: SectionInfo, entries: PublishedEntry[]): SafeHtml {
  if (section.type === "project") return projectList(entries, section);
  const layout = layoutOf(section);
  if (layout === "cards") return cards(context, entries, section);
  if (layout === "masonry") return masonry(context, entries, section);
  return yearList(context, entries, { headingLevel: 2, showDates: section.showDates });
}

function listPage(title: SafeHtml | string, subtitle: string, list: SafeHtml, pager: SafeHtml): SafeHtml {
  return html`<div class="stack"><div class="list-head"><h1 class="list-title">${title}</h1>${subtitle ? html`<p class="list-subtitle">${subtitle}</p>` : ""}</div>${list}${pager}</div>`;
}

/** "38 posts" or "14 posts · page 2 of 3": the whole list's size, and where this page sits in it. */
function countLine(list: ListData, one: string, many: string): string {
  const { page, pages } = list.pagination;
  const count = `${list.total} ${list.total === 1 ? one : many}`;
  return pages > 1 ? `${count} · page ${page} of ${pages}` : count;
}

const sectionCount = (section: SectionInfo, list: ListData): string => (section.type === "project" ? countLine(list, "project", "projects") : countLine(list, "post", "posts"));

const minimal: Theme = {
  manifest: theme,
  css,
  assets: {
    "plex-400": { source: "/_kaku/fonts/ibm-plex-sans-latin-400-normal.woff2", contentType: "font/woff2" },
    "plex-500": { source: "/_kaku/fonts/ibm-plex-sans-latin-500-normal.woff2", contentType: "font/woff2" },
    "plex-600": { source: "/_kaku/fonts/ibm-plex-sans-latin-600-normal.woff2", contentType: "font/woff2" },
  },
  home: (context, blocks) => ({ body: frame(context, home(context, blocks)), bodyClass: "view-home" }),
  entry: (context, entry, related) => {
    if (entry.type === "post") return { body: frame(context, postBody(context, entry, related)), bodyClass: "view-entry" };
    if (entry.type === "project") return { body: frame(context, projectBody(entry)), bodyClass: "view-entry" };
    return { body: frame(context, pageBody(context, entry)), bodyClass: `view-entry width-${entry.pageWidth}` };
  },
  section: (context, section, list) => {
    const wide = section.type === "post" && WIDE_LAYOUTS.has(layoutOf(section));
    const body = listPage(section.name, sectionCount(section, list), sectionList(context, section, list.entries), numberedPagination(section.path, list.pagination));
    return { body: frame(context, body), bodyClass: wide ? "view-list layout-wide" : "view-list" };
  },
  tag: (context, term, list) => {
    const body = listPage(`Tagged “${term.name}”`, countLine(list, "post", "posts"), datedList(context, list.entries), numberedPagination(term.path ?? `/tag/${term.slug}`, list.pagination));
    return { body: frame(context, body), bodyClass: "view-list" };
  },
  notFound: (context) => {
    const { header, footer } = context.site.menus;
    const links = (header.length ? header : footer).filter((link) => safeUrl(link.url) && link.url !== "/");
    const body = html`<div class="not-found"><p class="not-found-code">404</p><h1 class="list-title">This page isn’t here</h1><p class="not-found-text">It may have moved, or the link has a typo.</p><ul class="not-found-links"><li><a href="/">Home</a></li>${links.map((link) => html`<li><a href="${safeUrl(link.url) ?? "/"}">${link.label}</a></li>`)}</ul></div>`;
    return { body: frame(context, body), bodyClass: "view-list" };
  },
};

export default minimal;
