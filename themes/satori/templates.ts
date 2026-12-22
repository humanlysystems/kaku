// Satori's page templates. Each returns the <body> content; the shared core adds the document head.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { paginationNav, picture } from "../../src/render/document";
import type { HomeBlockData, ListData, PageContext, PublishedEntry, RelatedEntries, RenderedBody, SectionInfo, TermRef } from "../../src/render/types";
import { commentsSection, contactForm, newsletterSignup, supportButton } from "../shared/forms";
import { frame, menuNumber } from "./frame";
import manifest from "./theme.json";
import {
  ALL_DETAILS,
  dateTag,
  entryHref,
  entryLabel,
  numberedRow,
  plainRow,
  projectLinkList,
  projectName,
  projectOneLine,
  projectRow,
  projectStatus,
  readingTime,
  sectionDetails,
  tagLinks,
} from "./parts";

/** A home column lists at most this many entries; the column's link leads to the rest. */
const COLUMN_ITEMS = 5;
const MAX_COLUMNS = 4;
const PAGE_LABELS = { previous: "← Newer", next: "Older →" };

type ColumnBlock = Exclude<HomeBlockData, { kind: "intro" }>;

const layoutOf = (section: SectionInfo): string => (manifest.layouts.some((layout) => layout.id === section.layout) ? section.layout : (manifest.layouts[0]?.id ?? "numbered-list"));

const numberLabel = (number: string): SafeHtml | "" => (number ? html`<span class="number">${number}</span>` : "");

/** The intro as the owner types it: blank lines separate paragraphs. */
const paragraphs = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

function homeHero(context: PageContext, text: string, exploreHref: string | null): SafeHtml {
  const { title, tagline, ownerName } = context.site;
  return html`<section class="hero" aria-labelledby="hero-title">
<h1 class="hero-title" id="hero-title">${title}</h1>
${tagline ? html`<p class="hero-tagline">${tagline}</p>` : ""}
<span class="hero-rule" aria-hidden="true">_</span>
${paragraphs(text).map((paragraph) => html`<p class="hero-intro"><span class="marked">${paragraph}</span></p>`)}
${ownerName ? html`<p class="hero-byline">By ${ownerName}.</p>` : ""}
${exploreHref ? html`<a class="explore" href="${exploreHref}">+ explore</a>` : ""}
</section>`;
}

interface Column {
  href: string;
  heading: string;
  items: SafeHtml | "";
  more: string;
}

function columnOf(block: ColumnBlock): Column {
  if (block.kind === "page") {
    const { entry } = block;
    return { href: entryHref(entry), heading: entry.title, items: entry.excerpt ? html`<p class="column-text">${entry.excerpt}</p>` : "", more: "Read →" };
  }
  const href = safeUrl(block.section.path) ?? "/";
  const entries = block.entries.slice(0, COLUMN_ITEMS);
  const linkFor = (entry: PublishedEntry) => (block.kind === "projects" && !entry.fields.ownPage ? href : entryHref(entry));
  const items = entries.length ? html`<ul class="column-items">${entries.map((entry) => html`<li><a href="${linkFor(entry)}"><span class="t">${entry.title}</span><span class="arrow" aria-hidden="true">→</span></a></li>`)}</ul>` : "";
  return { href, heading: block.section.name, items, more: block.kind === "projects" ? "View all projects →" : "Read all →" };
}

function homeColumns(blocks: readonly ColumnBlock[]): SafeHtml | "" {
  if (!blocks.length) return "";
  const columns = blocks.map(columnOf);
  return html`<ul class="columns columns-${Math.min(columns.length, MAX_COLUMNS)}">${columns.map(
    (column, index) =>
      html`<li class="column"><span class="number">${String(index + 1).padStart(2, "0")}.</span><h2 class="column-heading"><a href="${column.href}">${column.heading}</a></h2><span class="column-rule" aria-hidden="true">_</span>${column.items}<a class="column-more" href="${column.href}">${column.more}</a></li>`,
  )}</ul>`;
}

export function home(context: PageContext, blocks: HomeBlockData[]): RenderedBody {
  const columnBlocks = blocks.filter((block): block is ColumnBlock => block.kind !== "intro");
  const intro = blocks.find((block) => block.kind === "intro");
  const firstColumn = columnBlocks[0] ? columnOf(columnBlocks[0]).href : null;
  // Without an intro block the page still needs one h1, so the site name carries it out of sight.
  const hero = intro ? homeHero(context, intro.text, firstColumn) : html`<h1 class="visually-hidden">${context.site.title}</h1>`;
  return { body: frame(context, html`${hero}${homeColumns(columnBlocks)}${newsletterSignup(context, "dark")}`, "main main-home") };
}

/** Answer engines read the last update from the text as well as the structured data. */
const updatedLine = (context: PageContext, entry: PublishedEntry): SafeHtml => html`<p class="updated">Last updated ${dateTag(context, entry.updatedAt)}</p>`;

const sectionOf = (context: PageContext, entry: PublishedEntry) => context.site.reading.sections.find((section) => section.path === entry.section);

function postDetails(context: PageContext, entry: PublishedEntry): SafeHtml {
  const author = entry.author || context.site.ownerName;
  const minutes = readingTime(context, entry);
  const label = entryLabel(entry);
  const rows: [string, SafeHtml | string][] = [
    ["Date", dateTag(context, entry.publishedAt)],
    ...(label ? [["Category", label] as [string, string]] : []),
    ...(minutes ? [["Read time", minutes] as [string, string]] : []),
    ...(author ? [["By", author] as [string, string]] : []),
    ["Updated", dateTag(context, entry.updatedAt)],
  ];
  return html`<aside class="post-details" aria-label="Post details"><dl>${rows.map(([term, value]) => html`<div><dt>${term}</dt><dd>${value}</dd></div>`)}</dl></aside>`;
}

/** The one-line summary phones show in place of the details column. */
function postMetaLine(context: PageContext, entry: PublishedEntry): SafeHtml {
  const author = entry.author || context.site.ownerName;
  const minutes = readingTime(context, entry);
  return html`<p class="post-meta-line">${author ? html`By ${author} · ` : ""}${dateTag(context, entry.publishedAt)}${minutes ? html` · ${minutes}` : ""}</p>`;
}

/** Previous (the older post) on the left and next (the newer one) on the right, each with its title. */
function postNav(related: RelatedEntries): SafeHtml | "" {
  const { older, newer } = related;
  if (!older && !newer) return "";
  const link = (target: PublishedEntry, label: string, side: string) => html`<a class="post-nav-${side}" href="${entryHref(target)}"><span class="post-nav-label">${label}</span>${target.title}</a>`;
  return html`<nav class="post-nav" aria-label="Post navigation">${older ? link(older, "<- previous", "older") : ""}${newer ? link(newer, "next ->", "newer") : ""}</nav>`;
}

function post(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml {
  const section = sectionOf(context, entry);
  const back = section ? html`<a class="back-link" href="${safeUrl(section.path) ?? "/"}">&lt;- back to ${section.name}</a>` : "";
  const cover = entry.coverStyle !== "none" ? entry.cover : null;
  return html`<article class="post">${back}<div class="post-grid">${postDetails(context, entry)}<div class="post-body">
<h1 class="post-title">${entry.title}</h1>
${entry.subtitle ? html`<p class="post-subtitle">${entry.subtitle}</p>` : ""}
${postMetaLine(context, entry)}
<span class="title-rule" aria-hidden="true">_</span>
${cover ? html`<figure class="post-cover cover-${entry.coverStyle}">${picture(cover, "(max-width: 759px) 100vw, 760px", { eager: true })}</figure>` : ""}
${entry.excerpt ? html`<p class="standfirst">${entry.excerpt}</p>` : ""}
<div class="prose">${entry.html}</div>
${supportButton(context.site)}${newsletterSignup(context, "dark")}
${tagLinks(entry.tags)}
${updatedLine(context, entry)}
${postNav(related)}
${related.comments ? commentsSection(context, related.comments, "dark") : ""}
</div></div></article>`;
}

/** A page at its width; the page at /contact carries the contact form under its text when it is on. */
function page(context: PageContext, entry: PublishedEntry): SafeHtml {
  const lead = entry.subtitle || entry.excerpt;
  const portrait = entry.cover ? html`<div class="page-portrait">${picture(entry.cover, "280px", { eager: true })}</div>` : "";
  return html`<header class="list-intro">${numberLabel(menuNumber(context, entry.path))}<h1 class="list-title">${context.policyPage ? "Privacy" : entry.title}</h1>${lead ? html`<p class="list-lead">${lead}</p>` : ""}</header>
<div class="page-layout width-${entry.pageWidth}">${portrait}<div class="page-body"><div class="prose">${entry.html}</div>${context.contactForm ? contactForm(context.contactForm, "dark") : ""}${context.policyPage ? "" : updatedLine(context, entry)}</div></div>`;
}

function project(context: PageContext, entry: PublishedEntry): SafeHtml {
  const status = projectStatus(entry);
  return html`<header class="list-intro">${entry.cover ? html`<span class="project-icon">${picture(entry.cover, "64px", { eager: true })}</span>` : ""}<h1 class="list-title">${entry.title}</h1>${status ? html`<span class="status">${status}</span>` : ""}${projectOneLine(entry) ? html`<p class="list-lead">${projectOneLine(entry)}</p>` : ""}${projectLinkList(entry)}</header>
<div class="page-layout width-standard"><div class="page-body"><div class="prose">${entry.html}</div>${updatedLine(context, entry)}</div></div>`;
}

export function entry(context: PageContext, item: PublishedEntry, related: RelatedEntries): RenderedBody {
  if (item.type === "post") return { body: frame(context, post(context, item, related), "main main-post"), bodyClass: "type-post" };
  if (item.type === "project") return { body: frame(context, project(context, item), "main"), bodyClass: "type-project" };
  return { body: frame(context, page(context, item), item.pageWidth === "full" ? "main main-full" : "main"), bodyClass: "type-page" };
}

const emptyList = html`<p class="empty">Nothing here yet.</p>`;

/** "38 entries, newest first" or "14 posts · page 2 of 3": the whole list's size, and where this page sits in it. */
function countLine(list: ListData, count: string): SafeHtml {
  const { page, pages } = list.pagination;
  return html`<p class="list-lead">${pages > 1 ? `${count} · page ${page} of ${pages}` : count}</p>`;
}

const plural = (total: number, one: string, many: string): string => `${total} ${total === 1 ? one : many}`;

const sectionCount = (info: SectionInfo, list: ListData): string => (info.type === "project" ? plural(list.total, "project", "projects") : `${plural(list.total, "entry", "entries")}, newest first`);

function sectionItems(context: PageContext, section: SectionInfo, list: ListData): SafeHtml {
  const details = sectionDetails(section);
  if (!list.entries.length) return emptyList;
  // Projects keep their row design in both layouts: the mocks draw projects only one way.
  if (section.type === "project") return html`<ul class="project-list">${list.entries.map((item) => projectRow(item, details))}</ul>`;
  if (layoutOf(section) === "plain-list") return html`<ul class="row-list">${list.entries.map((item) => plainRow(context, item, details))}</ul>`;
  return html`<ol class="row-list">${list.entries.map((item) => numberedRow(context, item, details))}</ol>`;
}

export function section(context: PageContext, info: SectionInfo, list: ListData): RenderedBody {
  const body = html`<header class="list-intro">${numberLabel(menuNumber(context, info.path))}<h1 class="list-title">${info.name}</h1>${countLine(list, sectionCount(info, list))}</header>${sectionItems(context, info, list)}${paginationNav(list.pagination, PAGE_LABELS)}`;
  return { body: frame(context, body, "main"), bodyClass: `layout-${layoutOf(info)}` };
}

export function tag(context: PageContext, term: TermRef, list: ListData): RenderedBody {
  const details = { ...ALL_DETAILS, excerpts: false };
  const items = list.entries.length ? html`<ul class="row-list">${list.entries.map((item) => plainRow(context, item, details))}</ul>` : emptyList;
  const body = html`<header class="list-intro"><h1 class="list-title tag-title">${term.name}</h1>${countLine(list, plural(list.total, "post", "posts"))}</header>${items}${paginationNav(list.pagination, PAGE_LABELS)}`;
  return { body: frame(context, body, "main") };
}

/** Home plus the first header menu links, so a visitor has somewhere to go. */
function notFoundLinks(context: PageContext): SafeHtml {
  const links = context.site.menus.header.filter((link) => link.url !== "/" && safeUrl(link.url)).slice(0, 2);
  return html`<ul class="not-found-links"><li><a href="/">Home →</a></li>${links.map((link) => html`<li><a href="${safeUrl(link.url) ?? "/"}">${link.label} →</a></li>`)}</ul>`;
}

export function notFound(context: PageContext): RenderedBody {
  const body = html`<div class="not-found"><h1 class="list-title">404</h1><p class="not-found-text">It may have moved, or the link has a typo. Everything else is where it was.</p>${notFoundLinks(context)}</div>`;
  return { body: frame(context, body, "main") };
}
