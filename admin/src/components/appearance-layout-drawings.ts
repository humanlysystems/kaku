// Small drawings for the Layouts tab: the thumbnail on each layout choice, and the preview of a
// section's list in the active theme's colours. Both are decoration and hidden from screen readers;
// the choice's own label names the layout.

import { type Child, h } from "../dom";
import { formatDate, formatDayMonth } from "./format";
import { themeColours } from "./appearance-parts";
import type { Section } from "./appearance-state";
import type { LayoutShape, ThemeDefinition } from "./appearance-themes";

const range = (count: number) => Array.from({ length: count }, (_, index) => index);
const block = (...classes: string[]) => h("span", { class: ["ap-th-block", ...classes] });
const bar = (...classes: string[]) => h("span", { class: ["ap-th-bar", ...classes] });

const THUMB_ROWS = 4;
const THUMB_CARDS = 6;
const THUMB_GRID = 3;
const THUMB_ALTERNATING = 3;
/** Masonry columns, each a list of block heights as size classes. */
const MASONRY_COLUMNS = [
  ["l", "s", "m"],
  ["s", "xl", "s"],
  ["m", "s", "l"],
];

function thumbContent(shape: LayoutShape): Child {
  switch (shape) {
    case "year-list":
    case "thumb-list":
      return h("span", { class: "ap-th-rows" }, range(THUMB_ROWS).map(() => h("span", { class: "ap-th-row" }, block("ap-th-square"), bar())));
    case "numbered":
      return h("span", { class: "ap-th-rows" }, range(THUMB_ROWS).map(() => h("span", { class: "ap-th-row" }, bar("ap-th-number"), bar())));
    case "lines":
      return h("span", { class: "ap-th-rows" }, range(THUMB_ROWS).map((index) => h("span", { class: "ap-th-row" }, bar(index % 2 ? "ap-th-short" : ""))));
    case "cards":
      return h("span", { class: ["ap-th-grid", "ap-th-grid-3"] }, range(THUMB_CARDS).map(() => h("span", { class: "ap-th-card" }, block("ap-th-photo"), bar("ap-th-caption"))));
    case "grid":
      return h("span", { class: ["ap-th-grid", "ap-th-grid-3"] }, range(THUMB_GRID).map(() => h("span", { class: "ap-th-card" }, block("ap-th-tall"), bar("ap-th-caption"))));
    case "masonry":
      return h("span", { class: ["ap-th-grid", "ap-th-grid-3", "ap-th-masonry"] }, MASONRY_COLUMNS.map((sizes) => h("span", { class: "ap-th-column" }, sizes.map((size) => block(`ap-th-h-${size}`)))));
    case "offset":
      return h("span", { class: ["ap-th-grid", "ap-th-grid-2"] }, h("span", { class: "ap-th-column" }, block("ap-th-h-xl")), h("span", { class: ["ap-th-column", "ap-th-offset"] }, block("ap-th-h-xl")));
    case "alternating":
      return h("span", { class: ["ap-th-rows", "ap-th-spaced"] }, range(THUMB_ALTERNATING).map((index) => h("span", { class: ["ap-th-row", index % 2 === 1 && "ap-th-reverse"] }, block("ap-th-wide"), h("span", { class: "ap-th-lines" }, bar(), bar("ap-th-short")))));
  }
}

export const layoutThumb = (shape: LayoutShape) => h("span", { class: "ap-lay-thumb", "aria-hidden": "true" }, thumbContent(shape));

interface Sample {
  title: string;
  /** Days before today the sample entry is dated. */
  daysAgo: number;
}

const SAMPLES: Sample[] = [
  { title: "Notes on Slow Mornings", daysAgo: 0 },
  { title: "Walking the Ridge", daysAgo: 2 },
  { title: "The Lakes Above the Tree Line", daysAgo: 9 },
  { title: "What I Keep in My Notebook", daysAgo: 39 },
];
const ALTERNATING_SAMPLES: Sample[] = [
  { title: "Best street style from the autumn shows", daysAgo: 3 },
  { title: "Winter accessories worth keeping", daysAgo: 11 },
  { title: "A week of linen in Lisbon", daysAgo: 20 },
];
const DAY_MS = 86_400_000;

const dayOf = (sample: Sample): string => new Date(Date.now() - sample.daysAgo * DAY_MS).toISOString();
const samplePhoto = (index: number, ...classes: (string | undefined)[]) => h("span", { class: ["ap-pv-photo", `ap-pv-photo-${index + 1}`, ...classes] });

function textList(section: Section, shape: LayoutShape): Child {
  return h(
    "span",
    { class: "ap-pv-list" },
    SAMPLES.map((sample, index) =>
      h(
        "span",
        { class: "ap-pv-line" },
        shape === "numbered" ? h("span", { class: "ap-pv-number" }, String(index + 1).padStart(2, "0")) : null,
        shape === "thumb-list" && section.showCovers ? samplePhoto(index, "ap-pv-thumb") : null,
        h("span", { class: "ap-pv-title" }, sample.title),
        section.showDates ? h("span", { class: "ap-pv-date" }, formatDayMonth(dayOf(sample))) : null,
      ),
    ),
  );
}

function photoCard(section: Section, sample: Sample, index: number, extraPhotoClass?: string): HTMLElement {
  return h("span", { class: "ap-pv-card" }, section.showCovers ? samplePhoto(index, extraPhotoClass) : null, h("span", { class: "ap-pv-title" }, sample.title), section.showDates ? h("span", { class: "ap-pv-date" }, formatDayMonth(dayOf(sample))) : null);
}

function photoGrid(section: Section, shape: LayoutShape): Child {
  const tall = (index: number) => (shape === "masonry" && index % 3 === 1 ? "ap-pv-photo-tall" : undefined);
  return h("span", { class: ["ap-pv-grid", shape === "offset" && "ap-pv-offset"] }, SAMPLES.map((sample, index) => photoCard(section, sample, index, tall(index))));
}

/** `kicker` is the small category line that Iki puts above each title. */
function alternatingList(section: Section, kicker: string | null): Child {
  const side = String(section.layoutOptions.imageSide ?? "alternate");
  const reversed = (index: number) => side === "right" || (side === "alternate" && index % 2 === 1);
  return h(
    "span",
    { class: "ap-pv-list" },
    ALTERNATING_SAMPLES.map((sample, index) =>
      h(
        "span",
        { class: ["ap-pv-alt", reversed(index) && "ap-pv-alt-reverse"] },
        section.showCovers ? samplePhoto(index, "ap-pv-alt-photo") : null,
        h("span", { class: "ap-pv-alt-text" }, kicker ? h("span", { class: "ap-pv-kicker" }, kicker) : null, h("span", { class: "ap-pv-title" }, sample.title), section.showDates ? h("span", { class: "ap-pv-date" }, formatDate(dayOf(sample))) : null),
      ),
    ),
  );
}

export interface PageCounts {
  published: number;
  perPage: number;
}

/** Page numbers written out before the pager shortens to "1 2 3 … 12". */
const PAGER_NUMBERS = 3;

/** The list's page links and how many posts its first page holds; nothing while everything fits on one page. */
function pagerLine({ published, perPage }: PageCounts): Child {
  const pages = Math.ceil(published / perPage);
  if (pages < 2) return null;
  const others = range(Math.min(pages, PAGER_NUMBERS)).slice(1).map((index) => String(index + 1));
  const last = pages > PAGER_NUMBERS ? ` … ${pages}` : "";
  return h("span", { class: "ap-pv-pager" }, "‹ ", h("b", {}, "1"), ` ${others.join(" ")}${last} › · ${perPage} of ${published} published`);
}

/** The section's list page as the active theme draws it, in miniature, with the site's own address. */
export function layoutPreview(theme: ThemeDefinition, section: Section, shape: LayoutShape, siteHost: string, accent: string, counts: PageCounts | null): HTMLElement {
  const pageClasses = ["ap-pv-page", `ap-face-${theme.name}`, theme.textCase === "lower" && "ap-pv-lower"];
  const heading = h("span", { class: "ap-pv-heading" }, section.name);
  // Alternating rows need the width, so their preview has no browser bar.
  if (shape === "alternating") return h("div", { class: "ap-pv", "aria-hidden": "true" }, themeColours(h("div", { class: [...pageClasses, "ap-pv-alternating"] }, heading, alternatingList(section, theme.name === "iki" ? "STYLE" : null)), theme, accent));
  const listing = ["year-list", "thumb-list", "lines", "numbered"].includes(shape) ? textList(section, shape) : photoGrid(section, shape);
  const page = h("div", { class: pageClasses }, heading, listing, counts ? pagerLine(counts) : null);
  return h(
    "div",
    { class: "ap-pv", "aria-hidden": "true" },
    h("div", { class: "ap-pv-chrome" }, h("span", { class: "ap-pv-dot" }), h("span", { class: "ap-pv-dot" }), h("span", { class: "ap-pv-dot" }), h("span", { class: "ap-pv-address" }, `${siteHost}${section.path}`)),
    themeColours(page, theme, accent),
  );
}
