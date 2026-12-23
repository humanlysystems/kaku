// The ways Ma lists entries: numbered feature rows where photo and text swap sides (the alternating
// layout and the home page's projects), the offset grid, the journal list and the plain dated list.

import { html, type SafeHtml } from "../../src/lib/html";
import type { PageContext, PublishedEntry, SectionInfo } from "../../src/render/types";
import { entryHref, groupOf, photo, summaryOf, shortTimeTag } from "./parts";

/** Which details a list shows; the home page shows them all, a section follows its settings. */
export type ListDetails = Pick<SectionInfo, "showCovers" | "showExcerpts" | "showDates">;

export const ALL_DETAILS: ListDetails = { showCovers: true, showExcerpts: true, showDates: true };

// The mock's separator between a row's number and its group.
const NUMBER_SEPARATOR = " \u2014 ";

/** "01", separator, group: a project's number in its list, padded as in the mocks. */
export function numberedGroup(position: number, group: string): string {
  const number = String(position).padStart(2, "0");
  return group ? `${number}${NUMBER_SEPARATOR}${group}` : number;
}

/** The row number and group ("01", separator, group) for projects, the date for posts, as in the home and projects mocks. */
function featureLabel(context: PageContext, entry: PublishedEntry, index: number, details: ListDetails): SafeHtml | string {
  if (entry.type === "post") return details.showDates ? shortTimeTag(context, entry.publishedAt) : groupOf(entry);
  return numberedGroup(index + 1, groupOf(entry));
}

/** A row's title is an h3 under a home page block's h2, and an h2 directly under a section's h1. */
export type HeadingLevel = 2 | 3;

const featureTitle = (entry: PublishedEntry, level: HeadingLevel): SafeHtml => {
  const link = html`<a class="t" href="${entryHref(entry)}">${entry.title}</a>`;
  return level === 2 ? html`<h2 class="feature-title">${link}</h2>` : html`<h3 class="feature-title">${link}</h3>`;
};

function feature(context: PageContext, entry: PublishedEntry, index: number, details: ListDetails, level: HeadingLevel): SafeHtml {
  const cover = details.showCovers ? entry.cover : null;
  const summary = details.showExcerpts ? summaryOf(entry) : "";
  const label = featureLabel(context, entry, index, details);
  const action = entry.type === "project" ? "View project" : "Read";
  return html`<li class="feature${index % 2 === 1 ? " is-reversed" : ""}${cover ? "" : " no-photo"}">
${cover ? html`<div class="feature-photo">${photo(cover, "4x3", "(min-width: 1100px) 50vw, 100vw")}</div>` : ""}
<div class="feature-text">
${label ? html`<span class="label">${label}</span>` : ""}
${featureTitle(entry, level)}
${summary ? html`<p class="feature-summary">${summary}</p>` : ""}
<a class="text-link" href="${entryHref(entry)}">${action}<span class="visually-hidden">: ${entry.title}</span></a>
</div>
</li>`;
}

export const featureRows = (context: PageContext, entries: PublishedEntry[], details: ListDetails, level: HeadingLevel): SafeHtml =>
  html`<ol class="features">${entries.map((entry, index) => feature(context, entry, index, details, level))}</ol>`;

function tile(context: PageContext, entry: PublishedEntry, details: ListDetails): SafeHtml {
  const cover = details.showCovers ? entry.cover : null;
  const meta = entry.type === "post" && details.showDates ? shortTimeTag(context, entry.publishedAt) : groupOf(entry);
  const summary = details.showExcerpts ? summaryOf(entry) : "";
  return html`<li><a class="tile" href="${entryHref(entry)}">
${cover ? photo(cover, "4x5", "(min-width: 1100px) 40vw, (min-width: 721px) 45vw, 100vw") : ""}
<span class="tile-caption"><span class="t">${entry.title}</span>${meta ? html`<span class="tile-meta">${meta}</span>` : ""}</span>
${summary ? html`<span class="tile-summary">${summary}</span>` : ""}
</a></li>`;
}

/** Two columns with every second tile set lower, as in the projects mock. */
export const offsetGrid = (context: PageContext, entries: PublishedEntry[], details: ListDetails): SafeHtml =>
  html`<ul class="offset-grid">${entries.map((entry) => tile(context, entry, details))}</ul>`;

function journalRow(context: PageContext, entry: PublishedEntry, details: ListDetails): SafeHtml {
  const cover = details.showCovers ? entry.cover : null;
  const summary = details.showExcerpts ? summaryOf(entry) : "";
  return html`<li><a class="journal-row${cover ? "" : " no-photo"}" href="${entryHref(entry)}">
<span class="journal-date">${details.showDates && entry.type === "post" ? shortTimeTag(context, entry.publishedAt) : groupOf(entry)}</span>
<span class="journal-main"><span class="journal-title t">${entry.title}</span>${summary ? html`<span class="journal-summary">${summary}</span>` : ""}</span>
${cover ? photo(cover, "3x2", "200px") : ""}
</a></li>`;
}

export const journalList = (context: PageContext, entries: PublishedEntry[], details: ListDetails): SafeHtml =>
  html`<ul class="journal">${entries.map((entry) => journalRow(context, entry, details))}</ul>`;

/** Date and title only, for tag archives. */
export const plainRows = (context: PageContext, entries: PublishedEntry[]): SafeHtml =>
  html`<ul class="plain-rows">${entries.map((entry) => html`<li><a class="plain-row" href="${entryHref(entry)}"><span class="journal-date">${shortTimeTag(context, entry.publishedAt)}</span><span class="plain-title t">${entry.title}</span></a></li>`)}</ul>`;
