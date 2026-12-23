// Minimal's lists: posts grouped by year (the default), cards in two or three columns, masonry, the
// flat dated list of a tag archive, and the projects list with its groups.

import { html, safeUrl, type SafeHtml } from "../../src/lib/html";
import { picture } from "../../src/render/document";
import type { PageContext, PublishedEntry, SectionInfo } from "../../src/render/types";
import { monthDay, shortDate, yearOf } from "../shared/dates";
import { entryHref } from "./parts";

const timeTag = (iso: string, text: string): SafeHtml => html`<time datetime="${iso}">${text}</time>`;

function groupByYear(context: PageContext, entries: readonly PublishedEntry[]): { year: string; entries: PublishedEntry[] }[] {
  const groups: { year: string; entries: PublishedEntry[] }[] = [];
  for (const entry of entries) {
    const year = yearOf(context.site, entry.publishedAt);
    const last = groups[groups.length - 1];
    if (last && last.year === year) last.entries.push(entry);
    else groups.push({ year, entries: [entry] });
  }
  return groups;
}

/**
 * Posts under year headings, each row a month and day beside the title. On the home page the years
 * sit under the block's h2, so they are h3; on a section page they are h2 under the page's h1.
 */
export function yearList(context: PageContext, entries: readonly PublishedEntry[], options: { headingLevel: 2 | 3; showDates: boolean }): SafeHtml {
  const rowClass = options.showDates ? "dated-row" : "dated-row no-date";
  const groups = groupByYear(context, entries).map((group) => {
    const heading = options.headingLevel === 2 ? html`<h2 class="year">${group.year}</h2>` : html`<h3 class="year">${group.year}</h3>`;
    const rows = group.entries.map(
      (entry) => html`<li class="${rowClass}">${options.showDates ? timeTag(entry.publishedAt, monthDay(context.site, entry.publishedAt)) : ""}<a href="${entryHref(entry)}">${entry.title}</a></li>`,
    );
    return html`<div class="year-group">${heading}<ol class="dated-list">${rows}</ol></div>`;
  });
  return html`<div class="year-list">${groups}</div>`;
}

/** A flat list with the year in each date, for tag archives that mix years. */
export function datedList(context: PageContext, entries: readonly PublishedEntry[]): SafeHtml {
  return html`<ol class="dated-list dated-list-long">${entries.map(
    (entry) => html`<li class="dated-row">${timeTag(entry.publishedAt, shortDate(context.site, entry.publishedAt))}<a href="${entryHref(entry)}">${entry.title}</a></li>`,
  )}</ol>`;
}

/** Card details shared by cards and masonry: the section's switches for dates and excerpts. */
function cardText(context: PageContext, entry: PublishedEntry, section: SectionInfo, titleClass: string): SafeHtml {
  return html`${section.showDates ? html`<span class="card-date">${timeTag(entry.publishedAt, shortDate(context.site, entry.publishedAt))}</span>` : ""}<span class="${titleClass}">${entry.title}</span>${section.showExcerpts && entry.excerpt ? html`<span class="card-excerpt">${entry.excerpt}</span>` : ""}`;
}

/**
 * Cards in two or three columns. A post without a cover, or with covers switched off, keeps a quiet
 * text card (the manifest's noImage "text-card"), so the grid never shows an empty box.
 */
export function cards(context: PageContext, entries: readonly PublishedEntry[], section: SectionInfo): SafeHtml {
  const columns = Number(section.layoutOptions.columns) === 2 ? 2 : 3;
  const items = entries.map((entry) => {
    const cover = section.showCovers && entry.cover ? entry.cover : null;
    const sizes = columns === 2 ? "(min-width: 1040px) 484px, (min-width: 560px) 50vw, 100vw" : "(min-width: 1040px) 312px, (min-width: 900px) 33vw, (min-width: 560px) 50vw, 100vw";
    return html`<li><a class="${cover ? "card" : "card card-text"}" href="${entryHref(entry)}">${cover ? picture(cover, sizes, { className: "card-image" }) : ""}${cardText(context, entry, section, "card-title")}</a></li>`;
  });
  return html`<ul class="cards cards-${columns}" aria-label="Posts">${items}</ul>`;
}

/** Photos at their own shape in three columns; the title sits under each photo. */
export function masonry(context: PageContext, entries: readonly PublishedEntry[], section: SectionInfo): SafeHtml {
  const items = entries.map((entry) => {
    const cover = section.showCovers && entry.cover ? entry.cover : null;
    return html`<li><a class="${cover ? "tile" : "tile card-text"}" href="${entryHref(entry)}">${cover ? picture(cover, "(min-width: 1040px) 315px, (min-width: 560px) 50vw, 100vw", { className: "tile-image" }) : ""}${cardText(context, entry, section, "tile-title")}</a></li>`;
  });
  return html`<ul class="masonry" aria-label="Posts">${items}</ul>`;
}

const STATUS_LABELS: Record<string, string> = { active: "Active", paused: "Paused", archived: "Archived" };

export interface ProjectFields {
  line: string;
  group: string;
  status: string;
  links: { label: string; url: string }[];
  ownPage: boolean;
}

const asText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** A project's card fields as the admin stores them (fields.line, group, status, links, ownPage). */
export function projectFields(entry: PublishedEntry): ProjectFields {
  const { fields } = entry;
  const links = Array.isArray(fields.links)
    ? fields.links.flatMap((link: unknown) => {
        const { label, url } = (link ?? {}) as { label?: unknown; url?: unknown };
        const safe = safeUrl(asText(url));
        return safe && asText(label) ? [{ label: asText(label), url: safe }] : [];
      })
    : [];
  return { line: asText(fields.line) || asText(fields.oneLine), group: asText(fields.group), status: STATUS_LABELS[asText(fields.status)] ?? "Active", links, ownPage: fields.ownPage === true };
}

/** The compact rows on the home page: title, status and the one line. */
export function projectRows(entries: readonly PublishedEntry[], section: SectionInfo): SafeHtml {
  return html`<ul class="project-rows">${entries.map((entry) => {
    const project = projectFields(entry);
    const href = project.ownPage ? entryHref(entry) : (safeUrl(section.path) ?? "/");
    return html`<li><a class="project-name" href="${href}">${entry.title}</a><span class="project-status">${project.status}</span>${project.line ? html`<span class="project-line">${project.line}</span>` : ""}</li>`;
  })}</ul>`;
}

function projectIcon(entry: PublishedEntry): SafeHtml {
  // The icon repeats the project's name beside it, so it is decorative to a screen reader.
  return entry.cover
    ? picture({ ...entry.cover, alt: "" }, "56px", { className: "project-icon" })
    : html`<span class="project-icon project-icon-empty" aria-hidden="true">${Array.from(entry.title)[0] ?? ""}</span>`;
}

function projectItem(entry: PublishedEntry, section: SectionInfo): SafeHtml {
  const project = projectFields(entry);
  const links = project.links.map((link) => html`<a class="project-link" href="${link.url}" rel="noopener">${link.label}</a>`);
  const more = project.ownPage ? html`<a class="more-link" href="${entryHref(entry)}">Read more →</a>` : "";
  return html`<li class="${section.showCovers ? "project" : "project no-icon"}">${section.showCovers ? projectIcon(entry) : ""}<span class="project-title">${entry.title}</span><span class="project-status">${project.status}</span>${section.showExcerpts && project.line ? html`<span class="project-line">${project.line}</span>` : ""}${links.length || more ? html`<span class="project-links">${links}${more}</span>` : ""}</li>`;
}

/** The projects page: projects in their own order, under their group names when they have groups. */
export function projectList(entries: readonly PublishedEntry[], section: SectionInfo): SafeHtml {
  const groups: { name: string; entries: PublishedEntry[] }[] = [];
  for (const entry of entries) {
    const name = projectFields(entry).group;
    const existing = groups.find((group) => group.name === name);
    if (existing) existing.entries.push(entry);
    else groups.push({ name, entries: [entry] });
  }
  return html`${groups.map((group, index) => {
    const list = html`<ul class="projects">${group.entries.map((entry) => projectItem(entry, section))}</ul>`;
    return group.name
      ? html`<section class="project-group" aria-labelledby="project-group-${index}"><h2 class="label" id="project-group-${index}">${group.name}</h2>${list}</section>`
      : html`<div class="project-group">${list}</div>`;
  })}`;
}
