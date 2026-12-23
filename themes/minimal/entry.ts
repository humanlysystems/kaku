// Single entries: a post (date and reading time, serif title, the excerpt as a short answer, cover,
// body, author and last update, tags), a page at its chosen width, and a project's own page.

import { html, type SafeHtml } from "../../src/lib/html";
import { picture } from "../../src/render/document";
import type { ContactFormData, PageContext, PublishedEntry, RelatedEntries } from "../../src/render/types";
import { commentsSection, contactForm, newsletterSignup, supportButton } from "../shared/forms";
import { projectFields } from "./lists";
import { entryHref } from "./parts";

/** The cover as the post asks for it: across the wide column, inside the text column, or not at all. */
function cover(entry: PublishedEntry): { full: SafeHtml | ""; inline: SafeHtml | "" } {
  if (!entry.cover || entry.coverStyle === "none") return { full: "", inline: "" };
  if (entry.coverStyle === "inline") return { full: "", inline: html`<figure class="cover cover-inline">${picture(entry.cover, "(min-width: 680px) 632px, 100vw", { eager: true })}</figure>` };
  return { full: html`<figure class="cover cover-full">${picture(entry.cover, "(min-width: 960px) 912px, 100vw", { eager: true })}</figure>`, inline: "" };
}

/** The opening short answer: the excerpt, or the subtitle when there is no excerpt. */
function standfirst(entry: PublishedEntry): SafeHtml | "" {
  const text = entry.excerpt || entry.subtitle;
  return text ? html`<p class="standfirst">${text}</p>` : "";
}

function postMeta(context: PageContext, entry: PublishedEntry): SafeHtml {
  const minutes = context.site.reading.readingTime ? html` · ${entry.readingMinutes} min read` : "";
  return html`<p class="post-meta"><time datetime="${entry.publishedAt}">${context.formatDate(entry.publishedAt)}</time>${minutes}</p>`;
}

/** Author and last update in the text, as answer engines read them alongside the structured data. */
function byline(context: PageContext, entry: PublishedEntry): SafeHtml {
  const author = entry.author || context.site.ownerName || context.site.title;
  return html`<p class="byline">By ${author} · Updated <time datetime="${entry.updatedAt}">${context.formatDate(entry.updatedAt)}</time></p>`;
}

function tagList(entry: PublishedEntry): SafeHtml | "" {
  const tags = entry.tags.filter((term) => term.path);
  if (tags.length === 0) return "";
  return html`<ul class="tags" aria-label="Tags">${tags.map((term) => html`<li><a href="${term.path ?? ""}">${term.name}</a></li>`)}</ul>`;
}

/** The older post on the left and the newer one on the right, each with its title. */
function moreWriting(related: RelatedEntries): SafeHtml | "" {
  const { older, newer } = related;
  if (!older && !newer) return "";
  const link = (target: PublishedEntry, label: string, side: string) => html`<a class="post-nav-${side}" href="${entryHref(target)}"><span class="post-nav-label">${label}</span><span class="post-nav-title">${target.title}</span></a>`;
  return html`<nav class="post-nav" aria-label="More writing">${older ? link(older, "← Older", "older") : ""}${newer ? link(newer, "Newer →", "newer") : ""}</nav>`;
}

export function postBody(context: PageContext, entry: PublishedEntry, related: RelatedEntries): SafeHtml {
  const { full, inline } = cover(entry);
  // The Turnstile widget follows the site's mode; "auto" lets it follow the visitor's system as the page does.
  const comments = related.comments ? html`<div class="col post-comments">${commentsSection(context, related.comments, context.site.appearance.mode)}</div>` : "";
  return html`<article class="post">
<header class="col entry-head">${postMeta(context, entry)}<h1 class="entry-title">${entry.title}</h1>${standfirst(entry)}</header>
${full}
<div class="col prose">${inline}${entry.html}</div>
<footer class="col post-foot">${supportButton(context.site)}${newsletterSignup(context, context.site.appearance.mode)}${byline(context, entry)}${tagList(entry)}${moreWriting(related)}</footer>
</article>
${comments}`;
}

/** The contact page opens like a list page, with its form close under the line about it. */
function contactBody(context: PageContext, entry: PublishedEntry, form: ContactFormData): SafeHtml {
  const intro = entry.subtitle || entry.excerpt;
  return html`<article class="page-entry">
<header class="col list-head"><h1 class="list-title">${entry.title}</h1>${intro ? html`<p class="list-subtitle">${intro}</p>` : ""}</header>
${entry.markdown.trim() ? html`<div class="col prose">${entry.html}</div>` : ""}
<div class="col">${contactForm(form, context.site.appearance.mode)}</div>
</article>`;
}

/** A page at its chosen width, with its cover as a round portrait. The page at /contact carries the contact form when it is on. */
export function pageBody(context: PageContext, entry: PublishedEntry): SafeHtml {
  if (context.contactForm) return contactBody(context, entry, context.contactForm);
  const portrait = entry.cover ? html`<div class="col"><div class="page-portrait">${picture(entry.cover, "160px", { eager: true })}</div></div>` : "";
  return html`<article class="page-entry">
<header class="col entry-head">${entry.subtitle ? html`<h1 class="entry-title">${entry.title}</h1><p class="standfirst">${entry.subtitle}</p>` : html`<h1 class="entry-title">${entry.title}</h1>`}</header>
${portrait}
<div class="col prose${context.policyPage ? " prose-policy" : ""}">${entry.html}</div>
</article>`;
}

export function projectBody(entry: PublishedEntry): SafeHtml {
  const project = projectFields(entry);
  const icon = entry.cover ? picture({ ...entry.cover, alt: "" }, "56px", { className: "project-icon", eager: true }) : "";
  const links = project.links.map((link) => html`<a class="project-link" href="${link.url}" rel="noopener">${link.label}</a>`);
  return html`<article class="project-entry">
<header class="col entry-head">${icon}<p class="post-meta">${project.status}</p><h1 class="entry-title">${entry.title}</h1>${project.line ? html`<p class="standfirst">${project.line}</p>` : ""}${links.length ? html`<p class="project-links">${links}</p>` : ""}</header>
<div class="col prose">${entry.html}</div>
</article>`;
}
