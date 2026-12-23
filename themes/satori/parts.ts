// Satori's building blocks for lists: dated rows with an arrow, project rows and tag links.
// Satori's lists are text only (noImage "hide-image"), so entry covers show on entry pages alone.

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

export const dateTag = (context: PageContext, iso: string): SafeHtml => html`<time datetime="${iso}">${context.formatDate(iso)}</time>`;

const listDate = (context: PageContext, entry: PublishedEntry): SafeHtml => html`<span class="row-date"><time datetime="${entry.publishedAt}">${shortDate(context.site, entry.publishedAt)}</time></span>`;

export const readingTime = (context: PageContext, entry: PublishedEntry): string | null =>
  context.site.reading.readingTime && entry.type === "post" ? `${entry.readingMinutes} min read` : null;

/** The row's label: the category, else the first tag. */
export const entryLabel = (entry: PublishedEntry): string => entry.category?.name ?? entry.tags[0]?.name ?? "";

const ARROW = html`<span class="arrow" aria-hidden="true">→</span>`;

const rowExcerpt = (entry: PublishedEntry, details: ListDetails): SafeHtml | "" => (details.excerpts && entry.excerpt ? html`<span class="row-excerpt">${entry.excerpt}</span>` : "");

/** The numbered list row: date, title, label and an arrow (the section list mock). */
export function numberedRow(context: PageContext, entry: PublishedEntry, details: ListDetails): SafeHtml {
  return html`<li><a class="entry-row${details.dates ? "" : " no-date"}" href="${entryHref(entry)}">${details.dates ? listDate(context, entry) : ""}<span class="row-title t">${entry.title}</span><span class="row-label">${entryLabel(entry)}</span>${ARROW}${rowExcerpt(entry, details)}</a></li>`;
}

/** The plain list row: date, title and an arrow (the tag archive mock). */
export function plainRow(context: PageContext, entry: PublishedEntry, details: ListDetails): SafeHtml {
  return html`<li><a class="plain-row${details.dates ? "" : " no-date"}" href="${entryHref(entry)}">${details.dates ? listDate(context, entry) : ""}<span class="row-title t">${entry.title}</span>${ARROW}${rowExcerpt(entry, details)}</a></li>`;
}

const PROJECT_STATUS_LABELS: Record<string, string> = { active: "Active", paused: "Paused", archived: "Archived" };

const fieldText = (entry: PublishedEntry, key: string): string => {
  const value = entry.fields[key];
  return typeof value === "string" ? value : "";
};

/** The admin stores the one line as fields.line; oneLine is accepted too. */
export const projectOneLine = (entry: PublishedEntry): string => fieldText(entry, "line") || fieldText(entry, "oneLine") || entry.excerpt;

export function projectStatus(entry: PublishedEntry): string {
  return PROJECT_STATUS_LABELS[fieldText(entry, "status")] ?? "";
}

/** A project links to its own page only when the owner gave it one. */
export const projectHasPage = (entry: PublishedEntry): boolean => entry.fields.ownPage === true;

export const projectName = (entry: PublishedEntry, className: string): SafeHtml =>
  projectHasPage(entry) ? html`<a class="${className}" href="${entryHref(entry)}">${entry.title}</a>` : html`<span class="${className}">${entry.title}</span>`;

/** A project's links, dropping any whose address safeUrl refuses. */
function projectLinks(entry: PublishedEntry): { label: string; url: string }[] {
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
  return links.length ? html`<span class="project-links">${links.map((link) => html`<a href="${link.url}">${link.label} →</a>`)}</span>` : "";
};

/** A project row: name, status, one line and links. Details map to icon, one line and status. */
export function projectRow(entry: PublishedEntry, details: ListDetails): SafeHtml {
  const status = details.dates ? projectStatus(entry) : "";
  const oneLine = details.excerpts ? projectOneLine(entry) : "";
  const icon = details.covers && entry.cover ? html`<span class="project-icon">${picture(entry.cover, "48px")}</span>` : "";
  return html`<li class="project-row"><span class="project-title">${icon}${projectName(entry, "project-name")}</span>${status ? html`<span class="status">${status}</span>` : html`<span></span>`}${oneLine ? html`<span class="one-line">${oneLine}</span>` : ""}${projectLinkList(entry)}</li>`;
}

/** Tags as #name links to their archives. */
export function tagLinks(terms: readonly TermRef[]): SafeHtml | "" {
  const linked = terms.filter((term) => term.path);
  return linked.length ? html`<ul class="tag-links">${linked.map((term) => html`<li><a href="${safeUrl(term.path ?? "") ?? "/"}">${term.name}</a></li>`)}</ul>` : "";
}
