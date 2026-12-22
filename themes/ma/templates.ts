// Ma's page templates. Each returns the page body inside the shared frame from parts.ts.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { paginationNav } from "../../src/render/document";
import type { HomeBlockData, ListData, PageContext, PublishedEntry, RelatedEntries, RenderedBody, SectionInfo, TermRef } from "../../src/render/types";
import { commentsSection, contactForm, newsletterSignup, supportButton } from "../shared/forms";
import { ALL_DETAILS, featureRows, journalList, offsetGrid, plainRows } from "./lists";
import { authorName, entryHref, frame, groupOf, joinDots, photo, projectLine, projectLinks, sectionOf, tagList, textField, timeTag, updatedNote } from "./parts";
import manifest from "./theme.json";

const LAYOUT_IDS = manifest.layouts.map((layout) => layout.id);
const DEFAULT_LAYOUT = LAYOUT_IDS[0] ?? "offset-grid";

/* Home */

/** The opening statement: the tagline (or the site title) as the page's h1, the intro under it. */
function homeIntro(context: PageContext, text: string): SafeHtml {
  const { title, tagline } = context.site;
  return html`<section class="intro" aria-label="Introduction">
${tagline ? html`<span class="label">${title}</span>` : ""}
<h1 class="intro-title">${tagline || title}</h1>
${text.trim() ? html`<p class="intro-text">${text}</p>` : ""}
</section>`;
}

function homeSection(id: string, section: SectionInfo, content: SafeHtml, visibleHeading: boolean): SafeHtml {
  const more = html`<a class="text-link" href="${safeUrl(section.path) ?? "/"}">All<span class="visually-hidden"> ${section.name}</span></a>`;
  return html`<section class="block" aria-labelledby="${id}">
<div class="block-head${visibleHeading ? "" : " is-quiet"}"><h2 class="block-title${visibleHeading ? "" : " visually-hidden"}" id="${id}">${section.name}</h2>${visibleHeading ? more : ""}</div>
${content}
</section>`;
}

function homeBlock(context: PageContext, block: HomeBlockData, index: number): SafeHtml | "" {
  const id = `block-${index + 1}`;
  if (block.kind === "intro") return homeIntro(context, block.text);
  if (block.kind === "page") return html`<section class="block" aria-labelledby="${id}"><h2 class="block-title" id="${id}">${block.entry.title}</h2><div class="prose">${block.entry.html}</div></section>`;
  if (block.entries.length === 0) return "";
  // Projects open the portfolio as numbered feature rows with no visible heading, as in the mock.
  if (block.kind === "projects") return homeSection(id, block.section, featureRows(context, block.entries, ALL_DETAILS, 3), false);
  return homeSection(id, block.section, journalList(context, block.entries, block.section), true);
}

export function home(context: PageContext, blocks: HomeBlockData[]): RenderedBody {
  const hasIntro = blocks.some((block) => block.kind === "intro");
  // Without the intro block the site title is the page's one h1, kept for screen readers and search.
  const hiddenTitle = hasIntro ? "" : html`<h1 class="visually-hidden">${context.site.title}</h1>`;
  return { body: frame(context, html`${hiddenTitle}<div class="home-blocks">${blocks.map((block, index) => homeBlock(context, block, index))}</div>${newsletterSignup(context, "light")}`), bodyClass: "is-home" };
}

/* Entries */

function readingTime(context: PageContext, entry: PublishedEntry): string {
  return context.site.reading.readingTime && entry.readingMinutes > 0 ? `${entry.readingMinutes} min read` : "";
}

/** The link back to the entry's list at the foot of a post or project. */
function backLink(context: PageContext, entry: PublishedEntry): SafeHtml | "" {
  const list = sectionOf(context, entry);
  const href = list ? safeUrl(list.path) : null;
  return list && href ? html`<nav class="entry-nav" aria-label="${list.name}"><a href="${href}">All ${list.name}</a></nav>` : "";
}

function postArticle(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml {
  const list = sectionOf(context, entry);
  const author = authorName(context, entry);
  const fullCover = entry.coverStyle === "full" && entry.cover;
  const inlineCover = entry.coverStyle === "inline" && entry.cover;
  return html`<article class="post-article">
<header class="post-head">
<span class="label">${joinDots([list?.name ?? "", timeTag(context, entry.publishedAt)])}</span>
<h1 class="post-title">${entry.title}</h1>
${entry.excerpt ? html`<p class="standfirst">${entry.excerpt}</p>` : ""}
<p class="byline">${joinDots([author ? `By ${author}` : "", readingTime(context, entry), updatedNote(context, entry)])}</p>
</header>
${fullCover ? photo(fullCover, "16x9", "(min-width: 1100px) 75vw, 100vw", true) : ""}
<div class="prose">${inlineCover ? html`<figure>${photo(inlineCover, "3x2", "(min-width: 721px) 640px, 100vw", true)}</figure>` : ""}${entry.html}</div>
${supportButton(context.site)}${newsletterSignup(context, "light")}
${tagList(entry)}
${related.comments ? commentsSection(context, related.comments, "light") : ""}
${backLink(context, entry)}
</article>`;
}

/** Status and last update as a small definition list beside a project's title. */
function projectFacts(context: PageContext, entry: PublishedEntry): SafeHtml {
  const status = textField(entry, "status");
  return html`<dl class="facts">${status ? html`<dt>Status</dt><dd>${status}</dd>` : ""}<dt>Updated</dt><dd>${timeTag(context, entry.updatedAt)}</dd></dl>`;
}

/**
 * The neighbouring projects in the owner's order, the one before on the left and the one after on
 * the right. With neither, the foot links back to the list so the page is never a dead end.
 */
function projectNav(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml | "" {
  const { newer: before, older: after } = related;
  if (!before && !after) return backLink(context, entry);
  const label = sectionOf(context, entry)?.name ?? "Projects";
  return html`<nav class="project-nav" aria-label="${label}">${before ? html`<a class="project-nav-before" href="${entryHref(before)}"><span aria-hidden="true">← </span>${before.title}</a>` : ""}${after ? html`<a class="project-nav-after" href="${entryHref(after)}">${after.title}<span aria-hidden="true"> →</span></a>` : ""}</nav>`;
}

function projectArticle(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml {
  const oneLine = projectLine(entry) || entry.excerpt;
  const links = projectLinks(entry);
  const year = new Date(entry.publishedAt).getUTCFullYear();
  return html`<article class="project-article">
<header class="project-head">
<div class="project-heading"><span class="label">${joinDots([groupOf(entry), String(year)])}</span><h1 class="project-title">${entry.title}</h1></div>
${projectFacts(context, entry)}
</header>
${oneLine ? html`<p class="standfirst">${oneLine}</p>` : ""}
${entry.cover ? photo(entry.cover, "16x9", "(min-width: 1100px) 75vw, 100vw", true) : ""}
<div class="prose">${entry.html}</div>
${links.length ? html`<ul class="project-links">${links.map((link) => html`<li><a class="text-link" href="${link.url}">${link.label}</a></li>`)}</ul>` : ""}
${projectNav(context, entry, related)}
</article>`;
}

/** A page at its width; the page at /contact carries the contact form under its text when it is on. */
function pageArticle(context: PageContext, entry: PublishedEntry): SafeHtml {
  const author = authorName(context, entry);
  return html`<article class="page-article width-${entry.pageWidth}">
<header class="page-head"><h1 class="page-title">${entry.title}</h1>${entry.excerpt ? html`<p class="page-lede">${entry.excerpt}</p>` : ""}</header>
<div class="page-body">
${entry.cover ? html`<div class="portrait">${photo(entry.cover, "4x5", "280px", true)}</div>` : ""}
<div class="prose">${entry.html}</div>
</div>
${context.contactForm ? contactForm(context.contactForm, "light") : ""}
${context.policyPage ? "" : html`<p class="entry-foot">${joinDots([author ? `By ${author}` : "", html`Updated ${timeTag(context, entry.updatedAt)}`])}</p>`}
</article>`;
}

export function entry(context: PageContext, entry: PublishedEntry, related: RelatedEntries): RenderedBody {
  if (entry.type === "post") return { body: frame(context, postArticle(context, entry, related)), bodyClass: "is-post" };
  if (entry.type === "project") return { body: frame(context, projectArticle(context, entry, related)), bodyClass: "is-project" };
  return { body: frame(context, pageArticle(context, entry)), bodyClass: "is-page" };
}

/* Lists */

const emptyList = html`<p class="empty">Nothing here yet.</p>`;

function sectionEntries(context: PageContext, section: SectionInfo, layout: string, entries: PublishedEntry[]): SafeHtml {
  if (entries.length === 0) return emptyList;
  if (layout === "alternating") return featureRows(context, entries, section, 2);
  if (layout === "journal-list") return journalList(context, entries, section);
  return offsetGrid(context, entries, section);
}

export function section(context: PageContext, section: SectionInfo, list: ListData): RenderedBody {
  // A layout id from another theme falls back to Ma's first layout.
  const layout = LAYOUT_IDS.includes(section.layout) ? section.layout : DEFAULT_LAYOUT;
  return {
    body: frame(context, html`<div class="listing">
<header class="list-head"><h1 class="list-title">${section.name}</h1></header>
${sectionEntries(context, section, layout, list.entries)}
${paginationNav(list.pagination)}
</div>`),
    bodyClass: `is-section layout-${layout}`,
  };
}

/** "14 posts · page 2 of 3": the whole archive's size, and where this page sits in it. */
function countLine(list: ListData): string {
  const { page, pages } = list.pagination;
  const count = `${list.total} ${list.total === 1 ? "post" : "posts"}`;
  return pages > 1 ? `${count} · page ${page} of ${pages}` : count;
}

export function tag(context: PageContext, term: TermRef, list: ListData): RenderedBody {
  return {
    body: frame(context, html`<div class="listing">
<header class="list-head"><h1 class="list-title">Tagged “${term.name}”</h1><p class="list-note">${countLine(list)}</p></header>
${list.entries.length ? plainRows(context, list.entries) : emptyList}
${paginationNav(list.pagination)}
</div>`),
    bodyClass: "is-tag",
  };
}

/** The 404 page: a short message, the home page and the top level of the header menu. */
export function notFound(context: PageContext): RenderedBody {
  const menuLinks = context.site.menus.header.flatMap((link) => {
    const url = safeUrl(link.url);
    return url ? [{ label: link.label, url }] : [];
  });
  const links = [{ label: "Home", url: "/" }, ...menuLinks];
  return {
    body: frame(context, html`<div class="not-found">
<p class="label">404</p>
<h1 class="page-title">This page isn’t here</h1>
<p class="not-found-text">It may have moved, or the link has a typo. Everything else is where it was.</p>
<ul class="not-found-links">${links.map((link) => html`<li><a href="${link.url}">${link.label}</a></li>`)}</ul>
</div>`),
    bodyClass: "is-not-found",
  };
}
