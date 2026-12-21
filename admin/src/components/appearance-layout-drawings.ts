// Small drawings for the Layouts tab: the thumbnail on each layout choice, and the preview of a
// section's list in the active theme's colours. Both are decoration and hidden from screen readers;
// the choice's own label names the layout.

import { type Child, h } from "../dom";
import { formatDayMonth } from "./format";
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
      return h("span", { class: "ap-th-rows" }, range(THUMB_ALTERNATING).map((index) => h("span", { class: ["ap-th-row", index % 2 === 1 && "ap-th-reverse"] }, block("ap-th-wide"), h("span", { class: "ap-th-lines" }, bar(), bar("ap-th-short")))));
  }
}

export const layoutThumb = (shape: LayoutShape) => h("span", { class: "ap-lay-thumb", "aria-hidden": "true" }, thumbContent(shape));

const SAMPLE_TITLES = ["Notes on slow mornings", "Walking the ridge", "The lakes above the tree line", "What I keep in my notebook"];
/** Days before today the sample entries are dated, newest first. */
const SAMPLE_DAYS_AGO = [0, 2, 9, 39];
const DAY_MS = 86_400_000;

interface Sample {
  title: string;
  date: string;
}

const samples = (): Sample[] => SAMPLE_TITLES.map((title, index) => ({ title, date: formatDayMonth(new Date(Date.now() - SAMPLE_DAYS_AGO[index]! * DAY_MS).toISOString()) }));

function textList(section: Section, shape: LayoutShape): Child {
  return h(
    "span",
    { class: "ap-pv-list" },
    samples().map((sample, index) =>
      h(
        "span",
        { class: "ap-pv-line" },
        shape === "numbered" ? h("span", { class: "ap-pv-number" }, String(index + 1).padStart(2, "0")) : null,
        shape === "thumb-list" && section.showCovers ? h("span", { class: ["ap-pv-photo", "ap-pv-thumb"] }) : null,
        h("span", { class: "ap-pv-title" }, sample.title),
        section.showDates ? h("span", { class: "ap-pv-date" }, sample.date) : null,
      ),
    ),
  );
}

function photoCard(section: Section, sample: Sample, extraPhotoClass?: string): HTMLElement {
  return h("span", { class: "ap-pv-card" }, section.showCovers ? h("span", { class: ["ap-pv-photo", extraPhotoClass] }) : null, h("span", { class: "ap-pv-title" }, sample.title), section.showDates ? h("span", { class: "ap-pv-date" }, sample.date) : null);
}

function photoGrid(section: Section, shape: LayoutShape): Child {
  const tall = (index: number) => (shape === "masonry" && index % 3 === 1 ? "ap-pv-photo-tall" : undefined);
  return h("span", { class: ["ap-pv-grid", shape === "offset" && "ap-pv-offset"] }, samples().map((sample, index) => photoCard(section, sample, tall(index))));
}

function alternatingList(section: Section): Child {
  const side = String(section.layoutOptions.imageSide ?? "alternate");
  const reversed = (index: number) => side === "right" || (side === "alternate" && index % 2 === 1);
  return h(
    "span",
    { class: "ap-pv-list" },
    samples()
      .slice(0, THUMB_ALTERNATING)
      .map((sample, index) =>
        h("span", { class: ["ap-pv-alt", reversed(index) && "ap-pv-alt-reverse"] }, section.showCovers ? h("span", { class: ["ap-pv-photo", "ap-pv-alt-photo"] }) : null, h("span", { class: "ap-pv-alt-text" }, h("span", { class: "ap-pv-title" }, sample.title), section.showDates ? h("span", { class: "ap-pv-date" }, sample.date) : null)),
      ),
  );
}

/** The section's list page as the active theme draws it, in miniature, with the site's own address. */
export function layoutPreview(theme: ThemeDefinition, section: Section, shape: LayoutShape, siteHost: string, accent: string): HTMLElement {
  const listing = shape === "alternating" ? alternatingList(section) : ["year-list", "thumb-list", "lines", "numbered"].includes(shape) ? textList(section, shape) : photoGrid(section, shape);
  const page = h("div", { class: ["ap-pv-page", `ap-face-${theme.name}`, theme.textCase === "lower" && "ap-pv-lower"] }, h("span", { class: "ap-pv-heading" }, section.name), listing);
  return h(
    "div",
    { class: "ap-pv", "aria-hidden": "true" },
    h("div", { class: "ap-pv-chrome" }, h("span", { class: "ap-pv-dot" }), h("span", { class: "ap-pv-dot" }), h("span", { class: "ap-pv-dot" }), h("span", { class: "ap-pv-address" }, `${siteHost}${section.path}`)),
    themeColours(page, theme, accent),
  );
}
