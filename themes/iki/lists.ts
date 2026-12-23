// The ways Iki lists entries: photo cards in a grid (latest stories, tag archives, the photo grid
// layout, projects) and the alternating rows where photo and text swap sides.

import { html, type SafeHtml } from "../../src/lib/html";
import type { PageContext, PublishedEntry, SectionInfo } from "../../src/render/types";
import { entryHref, kicker, kickerText, photo, projectLine, shortTimeTag, type PhotoShape } from "./parts";

export type ImageSide = "alternate" | "left" | "right";

export interface CardOptions {
  shape: PhotoShape;
  /** The label over the title: the entry's kicker in the accent colour, or its date in grey. */
  label: "kicker" | "date";
  showCover: boolean;
  showSummary: boolean;
  sizes: string;
}

/** A post's excerpt or a project's one line, the short text under a title. */
const summaryOf = (entry: PublishedEntry): string => (entry.type === "project" ? projectLine(entry) || entry.excerpt : entry.excerpt);

function cardLabel(context: PageContext, entry: PublishedEntry, label: CardOptions["label"]): SafeHtml | "" {
  if (label === "date") return html`<span class="kicker kicker-muted">${shortTimeTag(context, entry.publishedAt)}</span>`;
  return kicker(kickerText(entry));
}

export function card(context: PageContext, entry: PublishedEntry, options: CardOptions): SafeHtml {
  const summary = options.showSummary ? summaryOf(entry) : "";
  return html`<li><a class="card" href="${entryHref(entry)}">
${options.showCover && entry.cover ? photo(entry.cover, options.shape, options.sizes) : ""}
${cardLabel(context, entry, options.label)}
<span class="card-title t">${entry.title}</span>
${summary ? html`<span class="card-summary">${summary}</span>` : ""}
</a></li>`;
}

/** A grid of cards; `columns` picks the desktop column count from the mocks (2, 3 or 4). */
export const cardGrid = (context: PageContext, entries: PublishedEntry[], columns: 2 | 3 | 4, options: CardOptions): SafeHtml =>
  html`<ul class="cards cards-${columns}">${entries.map((entry) => card(context, entry, options))}</ul>`;

/** The side the photo takes on one row: the first row starts on the left when sides alternate. */
const sideFor = (imageSide: ImageSide, index: number): "left" | "right" => (imageSide === "alternate" ? (index % 2 === 0 ? "left" : "right") : imageSide);

function row(context: PageContext, section: SectionInfo, entry: PublishedEntry, side: "left" | "right"): SafeHtml {
  const cover = section.showCovers ? entry.cover : null;
  const summary = section.showExcerpts ? summaryOf(entry) : "";
  const date = section.showDates && entry.type === "post" ? html`<span class="row-date">${shortTimeTag(context, entry.publishedAt)}</span>` : "";
  return html`<li class="row ${cover ? `photo-${side}` : "no-photo"}"><a class="row-link" href="${entryHref(entry)}">
${cover ? html`<div class="row-photo">${photo(cover, "3x2", "(min-width: 1240px) 680px, (min-width: 721px) 56vw, 100vw")}</div>` : ""}
<div class="row-text">${kicker(kickerText(entry))}<span class="row-title t">${entry.title}</span>${date}${summary ? html`<span class="row-summary">${summary}</span>` : ""}</div>
</a></li>`;
}

export function readImageSide(section: SectionInfo): ImageSide {
  const value = section.layoutOptions.imageSide;
  return value === "left" || value === "right" ? value : "alternate";
}

export const alternatingRows = (context: PageContext, section: SectionInfo, entries: PublishedEntry[]): SafeHtml =>
  html`<ul class="rows">${entries.map((entry, index) => row(context, section, entry, sideFor(readImageSide(section), index)))}</ul>`;

/** The photo grid layout: projects use the two-column project cards, posts the three-column story cards. */
export function photoGrid(context: PageContext, section: SectionInfo, entries: PublishedEntry[]): SafeHtml {
  if (section.type === "project") {
    return cardGrid(context, entries, 2, { shape: "4x3", label: "kicker", showCover: section.showCovers, showSummary: section.showExcerpts, sizes: "(min-width: 721px) 50vw, 100vw" });
  }
  return cardGrid(context, entries, 3, { shape: "3x4", label: section.showDates ? "date" : "kicker", showCover: section.showCovers, showSummary: section.showExcerpts, sizes: "(min-width: 721px) 33vw, 50vw" });
}
