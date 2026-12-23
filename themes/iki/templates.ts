// Iki's page templates. Each returns the page body inside the shared frame from parts.ts.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { paginationNav } from "../../src/render/document";
import type { HomeBlockData, ListData, PageContext, PublishedEntry, RelatedEntries, RenderedBody, SectionInfo, TermRef } from "../../src/render/types";
import { commentsSection, contactForm, newsletterSignup, supportButton } from "../shared/forms";
import { besideTallPhotos } from "../shared/photo-rows";
import { alternatingRows, cardGrid, photoGrid } from "./lists";
import { authorName, entryHref, frame, joinDots, kicker, kickerText, photo, projectLine, projectLinks, tagList, timeTag, updatedNote } from "./parts";
import manifest from "./theme.json";

type LatestBlock = Extract<HomeBlockData, { kind: "latest" }>;

const LATEST_CARDS = 4;
const NOT_FOUND_LINKS = 3;
const LAYOUT_IDS = manifest.layouts.map((layout) => layout.id);
const DEFAULT_LAYOUT = LAYOUT_IDS[0] ?? "alternating";

/* Home */

function leadStory(context: PageContext, entry: PublishedEntry): SafeHtml {
  return html`<section class="lead${entry.cover ? "" : " no-photo"}" aria-label="Lead story">
<div class="lead-text">
${kicker(kickerText(entry))}
<h1 class="lead-title"><a class="t" href="${entryHref(entry)}">${entry.title}</a></h1>
${entry.excerpt ? html`<p class="lead-excerpt">${entry.excerpt}</p>` : ""}
<a class="text-link" href="${entryHref(entry)}">Read the story<span class="visually-hidden">: ${entry.title}</span></a>
</div>
${entry.cover ? html`<div class="lead-photo">${photo(entry.cover, "4x5", "(min-width: 1240px) 680px, (min-width: 721px) 56vw, 100vw", true)}</div>` : ""}
</section>`;
}

function homeList(context: PageContext, id: string, title: string, section: SectionInfo, entries: PublishedEntry[]): SafeHtml | "" {
  if (entries.length === 0) return "";
  const grid =
    section.type === "project"
      ? cardGrid(context, entries, 2, { shape: "4x3", label: "kicker", showCover: true, showSummary: true, sizes: "(min-width: 721px) 50vw, 100vw" })
      : cardGrid(context, entries.slice(0, LATEST_CARDS), 4, { shape: "3x4", label: "kicker", showCover: section.showCovers, showSummary: false, sizes: "(min-width: 961px) 25vw, 50vw" });
  return html`<section class="block" aria-labelledby="${id}">
<div class="block-head"><h2 class="block-title" id="${id}">${title}</h2><a class="block-more" href="${safeUrl(section.path) ?? "/"}">View all<span class="visually-hidden"> ${section.name}</span></a></div>
${grid}
</section>`;
}

/** The introduction across the page, or on the left with one story beside it. */
function homeIntro(text: string, story: PublishedEntry | null): SafeHtml | "" {
  if (!text.trim()) return story ? html`<section class="home-intro" aria-label="Story">${introStory(story)}</section>` : "";
  return html`<section class="home-intro${story ? " has-story" : ""}" aria-label="Introduction"><p>${text}</p>${story ? introStory(story) : ""}</section>`;
}

const introStory = (entry: PublishedEntry): SafeHtml =>
  html`<a class="intro-story${entry.cover ? "" : " no-photo"}" href="${entryHref(entry)}">${entry.cover ? photo(entry.cover, "1x1", "160px") : ""}<span class="intro-story-text">${kicker(kickerText(entry))}<span class="intro-story-title t">${entry.title}</span></span></a>`;

/**
 * The story that sits beside the introduction: when the block after the introduction is a list of
 * posts showing one post, that post joins the introduction in one band and its own block is not drawn.
 */
function besideIntro(blocks: HomeBlockData[], index: number, leadBlock: LatestBlock | undefined): PublishedEntry | null {
  const [intro, next] = [blocks[index], blocks[index + 1]];
  return intro?.kind === "intro" && next?.kind === "latest" && next !== leadBlock && next.entries.length === 1 ? (next.entries[0] ?? null) : null;
}

const homePage = (entry: PublishedEntry, id: string): SafeHtml =>
  html`<section class="block" aria-labelledby="${id}"><div class="block-head"><h2 class="block-title" id="${id}">${entry.title}</h2></div><div class="prose">${entry.html}</div></section>`;

function homeBlock(context: PageContext, blocks: HomeBlockData[], block: HomeBlockData, index: number, leadBlock: LatestBlock | undefined): SafeHtml | "" {
  const id = `block-${index + 1}`;
  if (besideIntro(blocks, index - 1, leadBlock)) return "";
  if (block.kind === "intro") return homeIntro(block.text, besideIntro(blocks, index, leadBlock));
  if (block.kind === "page") return homePage(block.entry, id);
  if (block.kind === "projects") return homeList(context, id, block.section.name, block.section, block.entries);
  // The first list of posts opens the page: its newest entry is the lead story and the page's heading.
  if (block === leadBlock) {
    const [lead, ...rest] = block.entries;
    return html`${lead ? leadStory(context, lead) : ""}${homeList(context, id, "Latest stories", block.section, rest)}`;
  }
  return homeList(context, id, block.section.name, block.section, block.entries);
}

export function home(context: PageContext, blocks: HomeBlockData[]): RenderedBody {
  const leadBlock = blocks.find((block): block is LatestBlock => block.kind === "latest" && block.entries.length > 0);
  // Without a lead story the site title is the page's one h1, kept for screen readers and search.
  const hiddenTitle = leadBlock ? "" : html`<h1 class="visually-hidden">${context.site.title}</h1>`;
  return { body: frame(context, html`${hiddenTitle}<div class="home-blocks">${blocks.map((block, index) => homeBlock(context, blocks, block, index, leadBlock))}</div>${newsletterSignup(context, "light")}`), bodyClass: "is-home" };
}

/* Entries */

function readingTime(context: PageContext, entry: PublishedEntry): string {
  return context.site.reading.readingTime && entry.readingMinutes > 0 ? `${entry.readingMinutes} min read` : "";
}

/** The strip under a post: other recent stories from its section, so a reader goes on reading. */
function latestStories(context: PageContext, latest: PublishedEntry[]): SafeHtml | "" {
  if (latest.length === 0) return "";
  return html`<section class="more-stories" aria-labelledby="more-stories">
<h2 class="block-title" id="more-stories">Latest stories</h2>
${cardGrid(context, latest, 3, { shape: "4x5", label: "kicker", showCover: true, showSummary: false, sizes: "(min-width: 721px) 33vw, 50vw" })}
</section>`;
}

function postArticle(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml {
  const author = authorName(context, entry);
  const byline = joinDots([author ? `By ${author}` : "", timeTag(context, entry.publishedAt), readingTime(context, entry), updatedNote(context, entry)]);
  const fullCover = entry.coverStyle === "full" && entry.cover;
  const inlineCover = entry.coverStyle === "inline" && entry.cover;
  return html`<article class="post-article">
<header class="post-head">
${kicker(kickerText(entry))}
<h1 class="post-title">${entry.title}</h1>
${entry.excerpt ? html`<p class="standfirst">${entry.excerpt}</p>` : ""}
<p class="byline">${byline}</p>
</header>
${fullCover ? html`<figure class="cover-full">${photo(fullCover, "21x9", "100vw", true)}</figure>` : ""}
<div class="prose-column">
${inlineCover ? html`<figure class="cover-inline">${photo(inlineCover, "3x2", "(min-width: 721px) 600px, 100vw", true)}</figure>` : ""}
<div class="prose prose-drop">${besideTallPhotos(entry.html, "quote")}</div>
${supportButton(context.site)}${newsletterSignup(context, "light")}
${tagList(entry)}
${related.comments ? commentsSection(context, related.comments, "light") : ""}
</div>
${latestStories(context, related.latest)}
</article>`;
}

/** The note at the foot of a page or project: who wrote it and when it last changed. */
function entryFoot(context: PageContext, entry: PublishedEntry): SafeHtml {
  const author = authorName(context, entry);
  return html`<p class="entry-foot">${joinDots([author ? `By ${author}` : "", html`Updated ${timeTag(context, entry.updatedAt)}`])}</p>`;
}

/** A page at its width; the page at /contact carries the contact form under its text when it is on. */
function pageArticle(context: PageContext, entry: PublishedEntry): SafeHtml {
  // A page with no text and no photo, such as a contact page that is only its form, leaves no gap for them.
  const hasBody = entry.cover !== null || entry.html.value.trim() !== "";
  return html`<article class="page-article width-${entry.pageWidth}${context.policyPage ? " is-policy" : ""}">
<header class="page-head"><h1 class="page-title">${entry.title}</h1>${entry.excerpt ? html`<p class="page-lede">${entry.excerpt}</p>` : ""}</header>
${hasBody ? html`<div class="page-body${entry.cover ? "" : " no-portrait"}">
${entry.cover ? html`<div class="portrait">${photo(entry.cover, "4x5", "280px", true)}</div>` : ""}
<div class="prose">${entry.html}</div>
</div>` : ""}
${context.contactForm ? contactForm(context.contactForm, "light") : ""}
${context.policyPage ? "" : entryFoot(context, entry)}
</article>`;
}

function projectArticle(context: PageContext, entry: PublishedEntry): SafeHtml {
  const oneLine = projectLine(entry) || entry.excerpt;
  const links = projectLinks(entry);
  return html`<article class="page-article project-article">
<header class="page-head">${kicker(kickerText(entry))}<h1 class="page-title">${entry.title}</h1>${oneLine ? html`<p class="page-lede">${oneLine}</p>` : ""}</header>
${entry.cover ? html`<div class="project-cover">${photo(entry.cover, "3x2", "(min-width: 1240px) 1160px, 100vw", true)}</div>` : ""}
<div class="page-body no-portrait"><div class="prose">${entry.html}</div></div>
${links.length ? html`<ul class="project-links">${links.map((link) => html`<li><a href="${link.url}">${link.label}</a></li>`)}</ul>` : ""}
${entryFoot(context, entry)}
</article>`;
}

export function entry(context: PageContext, entry: PublishedEntry, related: RelatedEntries): RenderedBody {
  if (entry.type === "post") return { body: frame(context, postArticle(context, entry, related)), bodyClass: "is-post" };
  if (entry.type === "project") return { body: frame(context, projectArticle(context, entry)), bodyClass: "is-project" };
  return { body: frame(context, pageArticle(context, entry)), bodyClass: "is-page" };
}

/* Lists */

const emptyList = html`<p class="empty">Nothing here yet.</p>`;

/** A section's pager: the count and the links together in the centre, worded for its stories. */
const sectionPager = (section: SectionInfo, list: ListData): SafeHtml =>
  paginationNav(list.pagination, { ...(section.type === "post" ? { previous: "Newer stories", next: "Older stories" } : { previous: "Newer", next: "Older" }), countPlace: "first" });

/** "14 posts · page 2 of 3": the whole archive's size, and where this page sits in it. */
function countLine(list: ListData): string {
  const { page, pages } = list.pagination;
  const count = `${list.total} ${list.total === 1 ? "post" : "posts"}`;
  return pages > 1 ? `${count} · page ${page} of ${pages}` : count;
}

export function section(context: PageContext, section: SectionInfo, list: ListData): RenderedBody {
  // A layout id from another theme falls back to Iki's first layout.
  const layout = LAYOUT_IDS.includes(section.layout) ? section.layout : DEFAULT_LAYOUT;
  const entries = list.entries.length === 0 ? emptyList : layout === "alternating" ? alternatingRows(context, section, list.entries) : photoGrid(context, section, list.entries);
  const isPosts = section.type === "post";
  return {
    body: frame(context, html`<div class="listing">
<header class="list-head">${isPosts ? html`<span class="kicker kicker-muted">Section</span>` : ""}<h1 class="list-title">${section.name}</h1></header>
${entries}
${sectionPager(section, list)}
</div>`),
    bodyClass: `is-section is-${isPosts ? "stories" : "projects"} layout-${layout}`,
  };
}

export function tag(context: PageContext, term: TermRef, list: ListData): RenderedBody {
  const grid = cardGrid(context, list.entries, 3, { shape: "3x4", label: "date", showCover: true, showSummary: false, sizes: "(min-width: 721px) 33vw, 50vw" });
  return {
    body: frame(context, html`<div class="listing">
<header class="list-head"><h1 class="list-title">Tagged “${term.name}”</h1><p class="list-note">${countLine(list)}</p></header>
${list.entries.length ? grid : emptyList}
${paginationNav(list.pagination)}
</div>`),
    bodyClass: "is-tag",
  };
}

/** The 404 page: a short message and the first links of the header menu, or the home page without a menu. */
export function notFound(context: PageContext): RenderedBody {
  const menuLinks = context.site.menus.header.flatMap((link) => {
    const url = safeUrl(link.url);
    return url ? [{ label: link.label, url }] : [];
  });
  const links = menuLinks.length > 0 ? menuLinks.slice(0, NOT_FOUND_LINKS) : [{ label: "Home", url: "/" }];
  return {
    body: frame(context, html`<div class="not-found">
<p class="kicker kicker-muted">404</p>
<h1 class="page-title">This page isn’t here</h1>
<p class="not-found-text">It may have moved, or the link has a typo. Everything else is where it was.</p>
<ul class="not-found-links">${links.map((link) => html`<li><a href="${link.url}">${link.label}</a></li>`)}</ul>
</div>`),
    bodyClass: "is-not-found",
  };
}
