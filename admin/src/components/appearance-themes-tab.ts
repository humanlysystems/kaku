// Appearance › Themes (Appearance, AppearanceThemesMine and AppearanceThemesFilter mockups): a filter
// row (All, My themes, then the bundled themes' categories), the uploaded themes under My themes, and
// one card per bundled theme with a small preview, what it offers, Preview (the site in that theme,
// ThemePreview mockup) and Use this theme. Picking a theme changes the draft; Save changes lists what moves.

import { type Child, h } from "../dom";
import { href } from "../router";
import { can } from "../session";
import type { AppearanceStore } from "./appearance-state";
import { settingsLink, themeColours } from "./appearance-parts";
import { menuPlacesText, MODE_LABEL, singleModeLabel, type ThemeDefinition, themeByName, themePreviewPath, THEMES } from "./appearance-themes";
import { button, linkButton } from "./ui";
import { CATEGORY_LABELS, dayText, kindText, STARTER_THEME_ADDRESS, themeShot, type UploadedTheme } from "./uploaded-themes";

/** "all", "mine", or a category. Kept while the person stays in the admin, like the draft. */
let shown = "all";

const categoriesOf = (theme: ThemeDefinition): string[] => theme.categories;

function preview(theme: ThemeDefinition): HTMLElement {
  const lines = h("span", { class: "ap-tile-lines" }, h("span", { class: "ap-tile-line" }), h("span", { class: ["ap-tile-line", "ap-tile-line-short"] }), h("span", { class: "ap-tile-button" }));
  const tile = h("div", { class: ["ap-tile", `ap-face-${theme.name}`, theme.preview.sideMenu && "ap-tile-side"], "aria-hidden": "true" }, h("span", { class: "ap-tile-name" }, theme.preview.siteName), lines);
  return themeColours(tile, theme);
}

function colourValue(theme: ThemeDefinition): Child {
  const only = singleModeLabel(theme);
  if (!only) return theme.modes.map((mode) => MODE_LABEL[mode]).join(" · ");
  return h("span", { class: ["ap-mode-pill", theme.modes[0] === "dark" && "ap-mode-pill-dark"] }, only);
}

const factList = (pairs: [string, Child][]): HTMLElement => h("dl", { class: "ap-facts" }, pairs.map(([term, value]) => [h("dt", {}, term), h("dd", {}, value)]));

const sentenceCase = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const layoutNames = (theme: ThemeDefinition): string => theme.layouts.map((item) => item.label).join(", ");
const fontNames = (theme: ThemeDefinition): string => [...new Set([...theme.fonts.heading, ...theme.fonts.body])].join(", ");

/**
 * A bundled theme's facts: under All, the rows its card has in the Appearance mockup (what it offers, or
 * its kind and fonts); under a category, always its kind and fonts (AppearanceThemesFilter mockup).
 */
export function factRows(theme: ThemeDefinition, byCategory: boolean): [string, Child][] {
  if (byCategory || theme.cardFacts === "kind") return [["Kind", kindText(categoriesOf(theme))], ["Fonts", fontNames(theme)]];
  return [
    ["Colour", colourValue(theme)],
    ["Home page", theme.homePage],
    ["List layouts", layoutNames(theme)],
    ["Header menu", sentenceCase(menuPlacesText(theme))],
  ];
}

const facts = (theme: ThemeDefinition, byCategory: boolean): HTMLElement => factList(factRows(theme, byCategory));

/** Active, Not saved, or Use this theme: the saved theme reads Active, and a theme picked but not saved never claims the site uses it. */
function status(store: AppearanceStore, theme: ThemeDefinition, redraw: () => void): { element: HTMLElement; chosen: boolean; saved: boolean } {
  const saved = store.saved.appearance.theme === theme.name;
  const chosen = store.appearance.theme === theme.name;
  const element = chosen
    ? h("span", { class: ["pill", saved ? "pill-ok" : "pill-warn"] }, saved ? "Active" : "Not saved")
    : button("Use this theme", () => (store.switchTheme(theme.name), redraw()), { kind: "btn2", extraClass: "ap-small-button" });
  return { element, chosen, saved };
}

function previewLink(theme: ThemeDefinition): HTMLElement {
  const link = linkButton("Preview", themePreviewPath(theme.name), { kind: "btn2", extraClass: "ap-small-button" });
  link.setAttribute("aria-label", `Preview ${theme.label}`);
  return link;
}

function card(store: AppearanceStore, theme: ThemeDefinition, redraw: () => void, byCategory: boolean): HTMLElement {
  const state = status(store, theme, redraw);
  return h(
    "article",
    { class: ["ap-theme", state.chosen && "ap-theme-chosen"], "aria-label": `${theme.label} theme${state.saved ? ", active" : ""}` },
    preview(theme),
    h(
      "div",
      { class: "ap-theme-body" },
      h("span", { class: "ap-theme-text" }, h("h3", { class: "ap-theme-name" }, theme.label), h("span", { class: "ap-row-hint" }, theme.description)),
      h("div", { class: "ap-theme-actions" }, previewLink(theme), state.element),
      facts(theme, byCategory),
    ),
  );
}

/** An uploaded theme's card (AppearanceThemesMine mockup): its screenshot, an Uploaded pill and a Details link to ThemeUploadedDetail. */
function uploadedCard(store: AppearanceStore, uploaded: UploadedTheme, redraw: () => void): HTMLElement {
  const theme = themeByName(uploaded.current.key);
  const state = status(store, theme, redraw);
  const details = h("a", { class: "ap-details-link", href: href(`/appearance/themes/${uploaded.id}`), "aria-label": `${theme.label} details` }, "Details");
  return h(
    "article",
    { class: ["ap-theme", state.chosen && "ap-theme-chosen"], "aria-label": `${theme.label} theme, uploaded${state.saved ? ", active" : ""}` },
    uploaded.current.screenshot ? themeShot(uploaded.current.screenshot, theme.label) : preview(theme),
    h(
      "div",
      { class: "ap-theme-body" },
      h("span", { class: "ap-theme-text" }, h("h3", { class: "ap-theme-name" }, theme.label, " ", h("span", { class: ["pill", "pill-muted"] }, "Uploaded")), h("span", { class: "ap-row-hint" }, theme.description)),
      h("div", { class: "ap-theme-actions" }, previewLink(theme), state.element, details),
      factList([
        ["Colour", colourValue(theme)],
        ["Kind", kindText(categoriesOf(theme))],
        ["List layouts", layoutNames(theme)],
        ["Uploaded", `${dayText(uploaded.current.uploadedAt)}${uploaded.current.uploadedBy ? ` by ${uploaded.current.uploadedBy}` : ""}`],
      ]),
    ),
  );
}

const starterLink = (): HTMLElement => h("a", { class: "ap-link", href: STARTER_THEME_ADDRESS, download: "" }, "Download starter theme");

/** Under My themes for owners: Upload theme and the starter theme (AppearanceThemesMine mockup). */
function uploadPanel(zipMb: number): HTMLElement {
  return h(
    "div",
    { class: "ap-upload" },
    h("h3", { class: "ap-theme-name" }, "Upload a theme"),
    h("p", { class: "ap-row-hint" }, `Choose a theme zip of up to ${zipMb} MB. Kaku checks every file before anything is installed, and the theme stays private to this site.`),
    h("div", { class: "ap-theme-actions" }, linkButton("Upload theme", "/appearance/themes/upload", { kind: "btn2", extraClass: "ap-small-button" }), h("a", { class: ["btn2", "ap-small-button"], href: STARTER_THEME_ADDRESS, download: "" }, "Download starter theme")),
    h("p", { class: "ap-row-hint" }, "The starter theme has a theme.json to fill in and every template Kaku needs, with comments on the placeholders each one can use."),
  );
}

/** All, My themes, a divider, then the categories the bundled themes have; category counts cover bundled themes only. */
function filterRow(store: AppearanceStore, choose: (value: string) => void): HTMLElement {
  const chip = (value: string, label: string, count: number) => h("button", { type: "button", class: "chip", "aria-pressed": String(shown === value), onclick: () => choose(value) }, label, h("b", {}, String(count)));
  const categories = Object.keys(CATEGORY_LABELS).map((category) => [category, THEMES.filter((theme) => categoriesOf(theme).includes(category)).length] as const).filter(([, count]) => count > 0);
  return h(
    "div",
    { class: "ap-filter", role: "group", "aria-label": "Show themes" },
    chip("all", "All", THEMES.length + store.uploadedThemes.length),
    chip("mine", "My themes", store.uploadedThemes.length),
    h("span", { class: "ap-filter-divider", role: "separator", "aria-orientation": "vertical" }),
    categories.map(([category, count]) => chip(category, CATEGORY_LABELS[category]!, count)),
  );
}

const ZIP_MB = 10;

function themeLists(store: AppearanceStore, redraw: () => void): Child[] {
  const owner = can("uploadThemes");
  const mine = store.uploadedThemes.map((uploaded) => uploadedCard(store, uploaded, redraw));
  const builtIn = (byCategory: boolean, list: ThemeDefinition[]) => [h("h3", { class: "ap-subhead" }, "Built in"), h("div", { class: "ap-themes" }, list.map((theme) => card(store, theme, redraw, byCategory)))];
  if (shown === "mine") return [h("h3", { class: "ap-subhead" }, "My themes"), mine.length ? h("div", { class: "ap-themes" }, mine) : null, owner ? uploadPanel(ZIP_MB) : null];
  if (shown !== "all") return builtIn(true, THEMES.filter((theme) => categoriesOf(theme).includes(shown)));
  return [
    mine.length ? [h("h3", { class: "ap-subhead" }, "My themes"), h("div", { class: "ap-themes" }, mine)] : null,
    owner ? h("p", { class: "ap-note" }, "Themes you upload are private to this site. To make one, start from the starter theme: it has a theme.json to fill in and every template Kaku needs, with comments on the placeholders each one can use. ", starterLink()) : null,
    builtIn(false, THEMES),
  ];
}

export function themesTab(store: AppearanceStore): HTMLElement {
  const holder = h("div", { class: "ap-section-body" });
  const redraw = (): void => {
    if (shown !== "all" && shown !== "mine" && !(shown in CATEGORY_LABELS)) shown = "all";
    holder.replaceChildren(
      filterRow(store, (value) => ((shown = value), redraw())),
      ...themeLists(store, redraw).flat(2).filter((child): child is Node => child instanceof Node),
    );
  };
  redraw();
  return h(
    "section",
    { class: ["ap-section", "ap-section-themes"], "aria-labelledby": "ap-theme-title" },
    h("h2", { class: "ap-section-title", id: "ap-theme-title" }, "Theme"),
    holder,
    h(
      "p",
      { class: "ap-note" },
      "Built-in themes ship with Kaku. Owners can upload their own theme as a zip; Kaku checks it first and keeps earlier versions to roll back to. Each theme declares its colour modes, list layouts and where the header menu starts. Changing theme rebuilds every page, and Kaku first lists the settings that change (for example, a section using Masonry moves to the closest layout the new theme has).",
    ),
    h("p", { class: "ap-note" }, "What the home page shows, and in which order, is set in ", settingsLink("Settings › Reading › Home page"), ". Switching theme sets it out the way the new theme does."),
  );
}
