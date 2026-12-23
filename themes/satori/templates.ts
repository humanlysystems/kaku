// Satori's page templates. Each returns the <body> content; the shared core adds the document head.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { CONTACT_PAGE_PATH } from "../../src/render/comments";
import { paginationNav, picture, type PagerOptions } from "../../src/render/document";
import type { HomeBlockData, ListData, MenuLink, PageContext, PublishedEntry, RelatedEntries, RenderedBody, SectionInfo, TermRef } from "../../src/render/types";
import { commentsSection, contactForm, newsletterSignup, supportButton } from "../shared/forms";
import { footerPages, frame, menuNumber } from "./frame";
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
const TAG_PAGER: PagerOptions = { previous: "← Newer", next: "Older →" };
const SECTION_PAGER: PagerOptions = { previous: "<- newer", next: "older ->", count: (page, pages) => `page ${page} / ${pages}`, countPlace: "first" };

type ColumnBlock = Exclude<HomeBlockData, { kind: "intro" }>;

const layoutOf = (section: SectionInfo): string => (manifest.layouts.some((layout) => layout.id === section.layout) ? section.layout : (manifest.layouts[0]?.id ?? "numbered-list"));

const numberLabel = (number: string): SafeHtml | "" => (number ? html`<span class="number">${number}</span>` : "");

/** The intro as the owner types it: blank lines separate paragraphs. */
const paragraphs = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

/** A paragraph that is one quotation, with whatever follows its dash as the person quoted. */
const QUOTATION = /^(["“«„][^"”»]+["”»])(?:\s*[-–—]\s*(.+))?$/s;

/** The intro's quotation stands beside the title. The intro is the only home text a site has, so its quote comes from there. */
function homeQuote(paragraph: string): SafeHtml {
  const [, quote = paragraph, person] = QUOTATION.exec(paragraph) ?? [];
  return html`<figure class="hero-quote"><blockquote>${quote}</blockquote>${person ? html`<figcaption>- ${person}</figcaption>` : ""}</figure>`;
}

function homeHero(context: PageContext, text: string, exploreHref: string | null): SafeHtml {
  const { title, tagline, ownerName } = context.site;
  const intro = paragraphs(text);
  const quotation = intro.find((paragraph) => QUOTATION.test(paragraph));
  return html`<section class="hero-row" aria-labelledby="hero-title"><div class="hero">
<h1 class="hero-title" id="hero-title">${title}</h1>
${tagline ? html`<p class="hero-tagline">${tagline}</p>` : ""}
<span class="hero-rule" aria-hidden="true">_</span>
${intro.filter((paragraph) => paragraph !== quotation).map((paragraph) => html`<p class="hero-intro"><span class="marked">${paragraph}</span></p>`)}
${ownerName ? html`<p class="hero-byline">By ${ownerName}.</p>` : ""}
${exploreHref ? html`<a class="explore" href="${exploreHref}">+ explore</a>` : ""}
</div>${quotation ? homeQuote(quotation) : ""}</section>`;
}

interface Column {
  href: string;
  heading: string;
  items: SafeHtml | "";
  more: ColumnLink;
}

interface ColumnLink {
  label: string;
  url: string;
}

const columnItems = (links: readonly ColumnLink[]): SafeHtml | "" =>
  links.length ? html`<ul class="column-items">${links.map((link) => html`<li><a href="${link.url}"><span class="t">${link.label}</span><span class="arrow" aria-hidden="true">→</span></a></li>`)}</ul>` : "";

/** A post that is only photos: nothing is left of its text once the images are taken out. */
const isPhotoPost = (entry: PublishedEntry): boolean => entry.markdown.includes("![") && entry.markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim() === "";

/** The column of a page leads to the page and to the pages of the footer menu, and ends at the contact page when the site has one there. */
function pageColumn(entry: PublishedEntry, pages: readonly MenuLink[]): Column {
  const contact = pages.find((page) => page.url === CONTACT_PAGE_PATH);
  const links = [{ label: entry.title, url: entryHref(entry) }, ...pages.flatMap((page) => (page.url !== entry.path && safeUrl(page.url) ? [{ label: page.label, url: page.url }] : []))];
  return { href: entryHref(entry), heading: entry.title, items: columnItems(links), more: contact ? { label: "Say hello →", url: contact.url } : { label: "Read →", url: entryHref(entry) } };
}

function columnOf(block: ColumnBlock, pages: readonly MenuLink[]): Column {
  if (block.kind === "page" && pages.length) return pageColumn(block.entry, pages);
  if (block.kind === "page") {
    const { entry } = block;
    return { href: entryHref(entry), heading: entry.title, items: entry.excerpt ? html`<p class="column-text">${entry.excerpt}</p>` : "", more: { label: "Read →", url: entryHref(entry) } };
  }
  const href = safeUrl(block.section.path) ?? "/";
  const entries = block.entries.slice(0, COLUMN_ITEMS);
  const linkFor = (entry: PublishedEntry) => (block.kind === "projects" && !entry.fields.ownPage ? href : entryHref(entry));
  const moreLabel = block.kind === "projects" ? "View all projects →" : entries.length && entries.every(isPhotoPost) ? "View gallery →" : "Read all →";
  return { href, heading: block.section.name, items: columnItems(entries.map((entry) => ({ label: entry.title, url: linkFor(entry) }))), more: { label: moreLabel, url: href } };
}

function homeColumns(context: PageContext, blocks: readonly ColumnBlock[]): SafeHtml | "" {
  if (!blocks.length) return "";
  // With several pages on the home page the menu's pages belong to none of them.
  const pages = blocks.filter((block) => block.kind === "page").length === 1 ? footerPages(context) : [];
  const columns = blocks.map((block) => columnOf(block, pages));
  return html`<ul class="columns columns-${Math.min(columns.length, MAX_COLUMNS)}">${columns.map(
    (column, index) =>
      html`<li class="column"><span class="number">${String(index + 1).padStart(2, "0")}.</span><h2 class="column-heading"><a href="${column.href}">${column.heading}</a></h2><span class="column-rule" aria-hidden="true">_</span>${column.items}<a class="column-more" href="${column.more.url}">${column.more.label}</a></li>`,
  )}</ul>`;
}

export function home(context: PageContext, blocks: HomeBlockData[]): RenderedBody {
  const columnBlocks = blocks.filter((block): block is ColumnBlock => block.kind !== "intro");
  const intro = blocks.find((block) => block.kind === "intro");
  const firstColumn = columnBlocks[0] ? columnOf(columnBlocks[0], []).href : null;
  // Without an intro block the page still needs one h1, so the site name carries it out of sight.
  const hero = intro ? homeHero(context, intro.text, firstColumn) : html`<h1 class="visually-hidden">${context.site.title}</h1>`;
  return { body: frame(context, html`${hero}${homeColumns(context, columnBlocks)}${newsletterSignup(context, "dark")}`, "main main-home") };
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
<div class="page-layout width-${entry.pageWidth}">${portrait}<div class="page-body">${context.policyPage || entry.markdown.trim() ? html`<div class="prose${context.policyPage ? " prose-policy" : ""}">${entry.html}</div>` : ""}${context.contactForm ? contactForm(context.contactForm, "dark", "Send") : ""}${context.policyPage ? "" : updatedLine(context, entry)}</div></div>`;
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

const plural = (total: number, one: string, many: string): string => `${total} ${total === 1 ? one : many}`;

const sectionCount = (info: SectionInfo, list: ListData): string => (info.type === "project" ? plural(list.total, "project", "projects") : `${plural(list.total, "entry", "entries")}, newest first`);

/** "14 posts · page 2 of 3": how many posts carry the tag, and where this page sits among them. */
function tagCount(list: ListData): string {
  const { page, pages } = list.pagination;
  const count = plural(list.total, "post", "posts");
  return pages > 1 ? `${count} · page ${page} of ${pages}` : count;
}

function sectionItems(context: PageContext, section: SectionInfo, list: ListData): SafeHtml {
  const details = sectionDetails(section);
  if (!list.entries.length) return emptyList;
  // Projects keep their row design in both layouts: the mocks draw projects only one way.
  if (section.type === "project") return html`<ul class="project-list">${list.entries.map((item) => projectRow(item, details))}</ul>`;
  if (layoutOf(section) === "plain-list") return html`<ul class="row-list">${list.entries.map((item) => plainRow(context, item, details))}</ul>`;
  return html`<ol class="row-list">${list.entries.map((item) => numberedRow(context, item, details))}</ol>`;
}

export function section(context: PageContext, info: SectionInfo, list: ListData): RenderedBody {
  const body = html`<header class="list-intro">${numberLabel(menuNumber(context, info.path))}<h1 class="list-title">${info.name}</h1><p class="list-lead">${sectionCount(info, list)}</p></header>${sectionItems(context, info, list)}${paginationNav(list.pagination, SECTION_PAGER)}`;
  return { body: frame(context, body, "main"), bodyClass: `layout-${layoutOf(info)}` };
}

export function tag(context: PageContext, term: TermRef, list: ListData): RenderedBody {
  const details = { ...ALL_DETAILS, excerpts: false };
  const items = list.entries.length ? html`<ul class="row-list">${list.entries.map((item) => plainRow(context, item, details))}</ul>` : emptyList;
  const body = html`<header class="list-intro"><h1 class="list-title tag-title">${term.name}</h1><p class="list-lead">${tagCount(list)}</p></header>${items}${paginationNav(list.pagination, TAG_PAGER)}`;
  return { body: frame(context, body, "main") };
}

/** The first header menu links, so a visitor has somewhere to go; the home page when the menu is empty. The site name leads home as well. */
function notFoundLinks(context: PageContext): SafeHtml {
  const menu = context.site.menus.header.filter((link) => link.url !== "/" && safeUrl(link.url)).slice(0, 3);
  const links = menu.length ? menu : [{ label: "Home", url: "/" }];
  return html`<ul class="not-found-links">${links.map((link) => html`<li><a href="${safeUrl(link.url) ?? "/"}">${link.label} →</a></li>`)}</ul>`;
}

export function notFound(context: PageContext): RenderedBody {
  const body = html`<div class="not-found"><h1 class="list-title">404</h1><p class="not-found-text">It may have moved, or the link has a typo. Everything else is where it was.</p>${notFoundLinks(context)}</div>`;
  return { body: frame(context, body, "main") };
}
