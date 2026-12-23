// Night's page templates. Each returns the <body> content; the shared core adds the document head.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { paginationNav, picture, type PagerOptions } from "../../src/render/document";
import type { HomeBlockData, ListData, PageContext, PublishedEntry, RelatedEntries, RenderedBody, SectionInfo, TermRef } from "../../src/render/types";
import { commentsSection, contactForm, newsletterSignup, supportButton } from "../shared/forms";
import { nameInSentence } from "../shared/labels";
import { frame } from "./frame";
import manifest from "./theme.json";
import {
  ALL_DETAILS,
  entryHref,
  gridCard,
  kicker,
  overlayCard,
  postMeta,
  projectName,
  projectCard,
  projectLinkList,
  projectOneLine,
  projectStatus,
  sectionDetails,
  tagPills,
  thumbRow,
  updatedLine,
} from "./parts";

/** The home page's lead block shows its first three entries as photo cards. */
const LEAD_CARDS = 3;
const HOME_TOPICS = 12;
const PAGER: PagerOptions = { previous: "← Newer", next: "Older →" };
/** A section's pager opens with the count and names its stories. */
const STORIES_PAGER: PagerOptions = { previous: "← Newer stories", next: "Older stories →", countPlace: "first" };

type LatestBlock = Extract<HomeBlockData, { kind: "latest" }>;
type ProjectsBlock = Extract<HomeBlockData, { kind: "projects" }>;

const allLabel = (section: SectionInfo): string => `All ${nameInSentence(section.name)} →`;

const layoutOf = (section: SectionInfo): string => (manifest.layouts.some((layout) => layout.id === section.layout) ? section.layout : (manifest.layouts[0]?.id ?? "photo-cards"));

function leadCards(context: PageContext, block: LatestBlock): SafeHtml {
  return html`<section class="lead" aria-labelledby="lead-heading"><h1 class="label-heading" id="lead-heading">Latest</h1><ul class="overlay-cards">${block.entries.slice(0, LEAD_CARDS).map((entry) => overlayCard(context, entry, sectionDetails(block.section)))}</ul></section>`;
}

function recentStories(context: PageContext, block: LatestBlock, skip: number, heading: string): SafeHtml | "" {
  const entries = block.entries.slice(skip);
  if (!entries.length) return "";
  return html`<section class="recent"><h2 class="rule-heading">${heading}</h2><ul class="thumb-list home-thumbs">${entries.map((entry) => thumbRow(context, entry, sectionDetails(block.section), true))}</ul><a class="more-link" href="${safeUrl(block.section.path) ?? "/"}">${allLabel(block.section)}</a></section>`;
}

function asideProjects(block: ProjectsBlock): SafeHtml | "" {
  if (!block.entries.length) return "";
  return html`<section><h2 class="aside-heading">${block.section.name}</h2><ul class="aside-projects">${block.entries.map((entry) => html`<li>${projectName(entry, "aside-project")}${projectOneLine(entry) ? html`<span>${projectOneLine(entry)}</span>` : ""}</li>`)}</ul></section>`;
}

/** Every tag used by the posts on the home page, once each. */
function homeTopics(blocks: readonly HomeBlockData[]): TermRef[] {
  const bySlug = new Map<string, TermRef>();
  for (const block of blocks) if (block.kind === "latest") for (const entry of block.entries) for (const term of entry.tags) if (!bySlug.has(term.slug)) bySlug.set(term.slug, term);
  return [...bySlug.values()].slice(0, HOME_TOPICS);
}

function homeAside(blocks: readonly HomeBlockData[]): SafeHtml | "" {
  const projects = blocks.filter((block): block is ProjectsBlock => block.kind === "projects").map(asideProjects);
  const pills = tagPills(homeTopics(blocks));
  const topics = pills ? html`<section><h2 class="aside-heading">Topics</h2>${pills}</section>` : "";
  return projects.some(Boolean) || topics ? html`<aside class="home-aside">${projects}${topics}</aside>` : "";
}

/** The intro as the owner types it: blank lines separate paragraphs. */
const introParagraphs = (text: string): SafeHtml[] =>
  text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => html`<p class="home-intro">${paragraph}</p>`);

export function home(context: PageContext, blocks: HomeBlockData[]): RenderedBody {
  const lead = blocks.find((block): block is LatestBlock => block.kind === "latest");
  const intro = blocks.map((block) => (block.kind === "intro" ? introParagraphs(block.text) : ""));
  const columnParts = blocks.map((block) => {
    if (block.kind === "latest") return block === lead ? recentStories(context, block, LEAD_CARDS, "Recent stories") : recentStories(context, block, 0, block.section.name);
    if (block.kind === "page") return html`<section class="home-page"><h2 class="rule-heading">${block.entry.title}</h2><div class="prose">${block.entry.html}</div></section>`;
    return "";
  });
  const aside = homeAside(blocks);
  const split = columnParts.some(Boolean) || aside ? html`<div class="home-split"><div class="home-column">${columnParts}</div>${aside}</div>` : "";
  // Without a lead block the page still needs one h1, so the site name carries it out of sight.
  const heading = lead ? leadCards(context, lead) : html`<h1 class="visually-hidden">${context.site.title}</h1>`;
  return { body: frame(context, html`${intro}${heading}${split}${newsletterSignup(context, "dark")}`, "main main-home") };
}

function postHeader(context: PageContext, entry: PublishedEntry): SafeHtml {
  return html`${kicker(entry)}<h1 class="post-title">${entry.title}</h1>${entry.subtitle ? html`<p class="post-subtitle">${entry.subtitle}</p>` : ""}<p class="post-meta">${postMeta(context, entry)}</p>`;
}

/** Previous (the older post) on the left and next (the newer one) on the right, each with its title. */
function postNav(related: RelatedEntries): SafeHtml | "" {
  const { older, newer } = related;
  if (!older && !newer) return "";
  const link = (target: PublishedEntry, label: string, side: string) => html`<a class="post-nav-${side}" href="${entryHref(target)}"><span class="post-nav-label">${label}</span><strong>${target.title}</strong></a>`;
  return html`<nav class="post-nav" aria-label="More stories">${older ? link(older, "← Previous", "older") : ""}${newer ? link(newer, "Next →", "newer") : ""}</nav>`;
}

function post(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml {
  const fullCover = entry.coverStyle === "full" ? entry.cover : null;
  const inlineCover = entry.coverStyle === "inline" ? entry.cover : null;
  const hero = fullCover
    ? html`<header class="post-hero">${picture(fullCover, "100vw", { eager: true })}<div class="post-hero-text"><div class="post-hero-inner">${postHeader(context, entry)}</div></div></header>`
    : "";
  return html`<article class="post">${hero}<div class="post-column">
${fullCover ? "" : html`<header class="post-head">${postHeader(context, entry)}</header>`}
${inlineCover ? html`<figure class="post-cover">${picture(inlineCover, "(max-width: 759px) 100vw, 700px", { eager: true })}</figure>` : ""}
${entry.excerpt ? html`<p class="standfirst">${entry.excerpt}</p>` : ""}
<div class="prose">${entry.html}</div>
${supportButton(context.site)}${newsletterSignup(context, "dark")}
${entry.tags.length ? html`<div class="post-tags">${tagPills(entry.tags)}</div>` : ""}
${updatedLine(context, entry)}
${postNav(related)}
${related.comments ? commentsSection(context, related.comments, "dark") : ""}
</div></article>`;
}

const pageIntro = (title: string, lead: string): SafeHtml => html`<header class="page-intro"><h1 class="page-title">${title}</h1>${lead ? html`<p class="page-lead">${lead}</p>` : ""}</header>`;

/** A page at its width; the page at /contact carries the contact form under its text when it is on. */
function page(context: PageContext, entry: PublishedEntry): SafeHtml {
  const lead = entry.subtitle || entry.excerpt;
  const portrait = entry.cover ? html`<div class="page-portrait">${picture(entry.cover, "280px", { eager: true })}</div>` : "";
  return html`${pageIntro(entry.title, lead)}
<div class="page-layout width-${entry.pageWidth}">${portrait}<div class="page-body">${context.policyPage || entry.markdown.trim() ? html`<div class="prose${context.policyPage ? " prose-policy" : ""}">${entry.html}</div>` : ""}${context.contactForm ? contactForm(context.contactForm, "dark") : ""}${context.policyPage ? "" : updatedLine(context, entry)}</div></div>`;
}

function project(context: PageContext, entry: PublishedEntry): SafeHtml {
  const status = projectStatus(entry);
  return html`<header class="page-intro project-intro">${entry.cover ? html`<span class="project-icon">${picture(entry.cover, "64px", { eager: true })}</span>` : ""}<h1 class="page-title">${entry.title}</h1>${status ? html`<span class="status">${status}</span>` : ""}${projectOneLine(entry) ? html`<p class="page-lead">${projectOneLine(entry)}</p>` : ""}${projectLinkList(entry)}</header>
<div class="page-layout width-standard"><div class="page-body"><div class="prose">${entry.html}</div>${updatedLine(context, entry)}</div></div>`;
}

export function entry(context: PageContext, item: PublishedEntry, related: RelatedEntries): RenderedBody {
  if (item.type === "post") return { body: frame(context, post(context, item, related), "main main-post"), bodyClass: "type-post" };
  if (item.type === "project") return { body: frame(context, project(context, item), "main"), bodyClass: "type-project" };
  return { body: frame(context, page(context, item), item.pageWidth === "full" ? "main main-full" : "main"), bodyClass: "type-page" };
}

const plural = (total: number, one: string, many: string): string => `${total} ${total === 1 ? one : many}`;

/** "14 posts · page 2 of 3": how many posts carry the tag, and where this page sits among them. */
function tagCount(list: ListData): string {
  const { page, pages } = list.pagination;
  const count = plural(list.total, "post", "posts");
  return pages > 1 ? `${count} · page ${page} of ${pages}` : count;
}

const emptyList = html`<p class="empty">Nothing here yet.</p>`;

function sectionItems(context: PageContext, section: SectionInfo, list: ListData): SafeHtml {
  const details = sectionDetails(section);
  if (!list.entries.length) return emptyList;
  // Projects keep their card design in both layouts: the mocks draw projects only one way.
  if (section.type === "project") return html`<ul class="project-grid">${list.entries.map((item) => projectCard(item, details))}</ul>`;
  if (layoutOf(section) === "thumb-list") return html`<ul class="thumb-list">${list.entries.map((item) => thumbRow(context, item, details, true))}</ul>`;
  return html`<ul class="card-grid">${list.entries.map((item) => gridCard(context, item, details))}</ul>`;
}

export function section(context: PageContext, info: SectionInfo, list: ListData): RenderedBody {
  const items = sectionItems(context, info, list);
  // The mocks open the projects list like a page and a list of stories more closely.
  if (info.type === "project") {
    const projects = html`${pageIntro(info.name, plural(list.total, "project", "projects"))}${items}${paginationNav(list.pagination, PAGER)}`;
    return { body: frame(context, projects, "main"), bodyClass: `layout-${layoutOf(info)}` };
  }
  const stories = html`<header class="list-intro"><h1 class="list-title">${info.name}</h1><p class="list-count">${plural(list.total, "story", "stories")}</p></header>${items}${paginationNav(list.pagination, STORIES_PAGER)}`;
  return { body: frame(context, stories, "main main-list"), bodyClass: `layout-${layoutOf(info)}` };
}

export function tag(context: PageContext, term: TermRef, list: ListData): RenderedBody {
  const details = { ...ALL_DETAILS, excerpts: false };
  const items = list.entries.length ? html`<ul class="thumb-list tag-list">${list.entries.map((item) => thumbRow(context, item, details, false))}</ul>` : emptyList;
  const body = html`${pageIntro(`Tagged “${term.name}”`, tagCount(list))}${items}${paginationNav(list.pagination, PAGER)}`;
  return { body: frame(context, body, "main") };
}

/** Home plus the first header menu links, so a visitor has somewhere to go. */
function notFoundLinks(context: PageContext): SafeHtml {
  const links = context.site.menus.header.filter((link) => link.url !== "/" && safeUrl(link.url)).slice(0, 2);
  return html`<ul class="not-found-links"><li><a href="/">Home →</a></li>${links.map((link) => html`<li><a href="${safeUrl(link.url) ?? "/"}">${link.label} →</a></li>`)}</ul>`;
}

export function notFound(context: PageContext): RenderedBody {
  const body = html`<div class="not-found"><p class="eyebrow">404</p><h1 class="page-title">This page isn’t here</h1><p class="not-found-text">It may have moved, or the link has a typo. Everything else is where it was.</p>${notFoundLinks(context)}</div>`;
  return { body: frame(context, body, "main") };
}
