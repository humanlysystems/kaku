// Night's building blocks for lists: photo cards with the headline over the photo, cards under a
// photo, rows with a thumbnail, project cards and tag pills.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { picture } from "../../src/render/document";
import type { PageContext, PublishedEntry, SectionInfo, TermRef } from "../../src/render/types";
import { shortDate } from "../shared/dates";

/** Which details a list shows; a section's Layouts switches decide them. */
export interface ListDetails {
  covers: boolean;
  excerpts: boolean;
  dates: boolean;
}

export const ALL_DETAILS: ListDetails = { covers: true, excerpts: true, dates: true };

export const sectionDetails = (section: SectionInfo): ListDetails => ({ covers: section.showCovers, excerpts: section.showExcerpts, dates: section.showDates });

export const entryHref = (entry: PublishedEntry): string => safeUrl(entry.path) ?? "/";

const joinWithDots = (parts: SafeHtml[]): SafeHtml => html`${parts.map((part, index) => (index ? html` · ${part}` : part))}`;

/** The small accent label over a headline: the category, else the first tag. */
export function kicker(entry: PublishedEntry): SafeHtml | "" {
  const label = entry.category?.name ?? entry.tags[0]?.name;
  return label ? html`<span class="kicker">${label}</span>` : "";
}

export const dateTag = (context: PageContext, iso: string): SafeHtml => html`<time datetime="${iso}">${context.formatDate(iso)}</time>`;

const readingTime = (context: PageContext, entry: PublishedEntry): SafeHtml | null =>
  context.site.reading.readingTime && entry.type === "post" ? html`${entry.readingMinutes} min read` : null;

const listDate = (context: PageContext, entry: PublishedEntry): SafeHtml => html`<time datetime="${entry.publishedAt}">${shortDate(context.site, entry.publishedAt)}</time>`;

/** The short date under a card's headline, with the reading time. Rows show the date alone. */
export function listMeta(context: PageContext, entry: PublishedEntry, details: ListDetails, withReadingTime = true): SafeHtml | "" {
  const parts = [details.dates ? listDate(context, entry) : null, withReadingTime ? readingTime(context, entry) : null].filter((part): part is SafeHtml => part !== null);
  return parts.length ? html`<span class="meta">${joinWithDots(parts)}</span>` : "";
}

/** Author, date and reading time at the top of a post. */
export function postMeta(context: PageContext, entry: PublishedEntry): SafeHtml {
  const author = entry.author || context.site.ownerName;
  const parts = [author ? html`By ${author}` : null, dateTag(context, entry.publishedAt), readingTime(context, entry)].filter((part): part is SafeHtml => part !== null);
  return joinWithDots(parts);
}

/** Answer engines read the last update from the text as well as the structured data. */
export const updatedLine = (context: PageContext, entry: PublishedEntry): SafeHtml => html`<p class="updated">Last updated ${dateTag(context, entry.updatedAt)}</p>`;

const coverFor = (entry: PublishedEntry, details: ListDetails, sizes: string): SafeHtml | null => (details.covers && entry.cover ? picture(entry.cover, sizes) : null);

const textCardExcerpt = (entry: PublishedEntry, details: ListDetails): SafeHtml | "" => (details.excerpts && entry.excerpt ? html`<span class="excerpt">${entry.excerpt}</span>` : "");

/** A tall card with the headline over the photo. Without a photo it stays a text card. */
export function overlayCard(context: PageContext, entry: PublishedEntry, details: ListDetails): SafeHtml {
  const cover = coverFor(entry, details, "(max-width: 759px) 100vw, 400px");
  return html`<li class="overlay-card${cover ? "" : " text-card"}"><a href="${entryHref(entry)}">${cover ?? ""}<span class="overlay-text">${kicker(entry)}<span class="card-title t">${entry.title}</span>${cover ? "" : textCardExcerpt(entry, details)}${listMeta(context, entry, details)}</span></a></li>`;
}

/** A card with the photo above the headline (the photo cards layout). */
export function gridCard(context: PageContext, entry: PublishedEntry, details: ListDetails): SafeHtml {
  const cover = coverFor(entry, details, "(max-width: 759px) 100vw, (max-width: 1023px) 50vw, 380px");
  return html`<li class="grid-card${cover ? "" : " text-card"}"><a href="${entryHref(entry)}">${cover ? html`<span class="card-photo">${cover}</span>` : ""}${kicker(entry)}<span class="card-title t">${entry.title}</span>${cover ? "" : textCardExcerpt(entry, details)}${listMeta(context, entry, details)}</a></li>`;
}

/** A row with a thumbnail beside the headline. `withKicker` adds the category label above it. */
export function thumbRow(context: PageContext, entry: PublishedEntry, details: ListDetails, withKicker: boolean): SafeHtml {
  const cover = coverFor(entry, details, "(max-width: 759px) 96px, 220px");
  return html`<li class="thumb-row"><a href="${entryHref(entry)}"${cover ? "" : html` class="no-image"`}>${cover ? html`<span class="thumb">${cover}</span>` : ""}<span class="row-text">${withKicker ? kicker(entry) : ""}<span class="row-title t">${entry.title}</span>${details.excerpts && entry.excerpt ? html`<span class="excerpt">${entry.excerpt}</span>` : ""}${listMeta(context, entry, details, false)}</span></a></li>`;
}

const PROJECT_STATUS_LABELS: Record<string, string> = { active: "Active", paused: "Paused", archived: "Archived" };

const fieldText = (entry: PublishedEntry, key: string): string => {
  const value = entry.fields[key];
  return typeof value === "string" ? value : "";
};

/** The admin stores the one line as fields.line; oneLine is accepted too. */
export const projectOneLine = (entry: PublishedEntry): string => fieldText(entry, "line") || fieldText(entry, "oneLine") || entry.excerpt;

/** A project links to its own page only when the owner gave it one. */
export const projectHasPage = (entry: PublishedEntry): boolean => entry.fields.ownPage === true;

/** The project's name, linked to its page when it has one. */
export const projectName = (entry: PublishedEntry, className: string): SafeHtml =>
  projectHasPage(entry) ? html`<a class="${className}" href="${entryHref(entry)}">${entry.title}</a>` : html`<span class="${className}">${entry.title}</span>`;

export function projectStatus(entry: PublishedEntry): string {
  return PROJECT_STATUS_LABELS[fieldText(entry, "status")] ?? "";
}

/** A project's links, dropping any whose address safeUrl refuses. */
export function projectLinks(entry: PublishedEntry): { label: string; url: string }[] {
  const links = entry.fields.links;
  if (!Array.isArray(links)) return [];
  return links.flatMap((link: unknown) => {
    if (!link || typeof link !== "object") return [];
    const { label, url } = link as Record<string, unknown>;
    const safe = typeof url === "string" ? safeUrl(url) : null;
    return safe && typeof label === "string" && label ? [{ label, url: safe }] : [];
  });
}

export const projectLinkList = (entry: PublishedEntry): SafeHtml | "" => {
  const links = projectLinks(entry);
  return links.length ? html`<span class="project-links">${links.map((link) => html`<a href="${link.url}">${link.label}</a>`)}</span>` : "";
};

/** A project card: icon, name and status, one line and links. Details map to icon, one line and status. */
export function projectCard(entry: PublishedEntry, details: ListDetails): SafeHtml {
  const status = details.dates ? projectStatus(entry) : "";
  const oneLine = details.excerpts ? projectOneLine(entry) : "";
  return html`<li class="project-card">${details.covers && entry.cover ? html`<span class="project-icon">${picture(entry.cover, "64px")}</span>` : ""}<span class="project-head">${projectName(entry, "project-name")}${status ? html`<span class="status">${status}</span>` : ""}</span>${oneLine ? html`<span class="one-line">${oneLine}</span>` : ""}${projectLinkList(entry)}</li>`;
}

/** Tags as rounded pills linking to their archives. */
export function tagPills(terms: readonly TermRef[]): SafeHtml | "" {
  const linked = terms.filter((term) => term.path);
  return linked.length ? html`<ul class="pill-list">${linked.map((term) => html`<li><a class="pill" href="${safeUrl(term.path ?? "") ?? "/"}">${term.name}</a></li>`)}</ul>` : "";
}
