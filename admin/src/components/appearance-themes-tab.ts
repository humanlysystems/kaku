// Appearance › Themes (Appearance mockup): one card per bundled theme with a small preview, what it
// offers, Preview (the site in that theme, ThemePreview mockup) and Use this theme. Picking a theme
// changes the draft; Save changes lists what moves.

import { type Child, h } from "../dom";
import type { AppearanceStore } from "./appearance-state";
import { settingsLink, themeColours } from "./appearance-parts";
import { MODE_LABEL, singleModeLabel, type ThemeDefinition, themePreviewPath, THEMES } from "./appearance-themes";
import { button, linkButton } from "./ui";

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

function facts(theme: ThemeDefinition): HTMLElement {
  const pairs: [string, Child][] = [
    ["Colour", colourValue(theme)],
    ["Home page", theme.homePage],
    ["List layouts", theme.layouts.map((item) => item.label).join(", ")],
    ["Header menu", `Starts ${theme.menuDefault}`],
  ];
  return h("dl", { class: "ap-facts" }, pairs.map(([term, value]) => [h("dt", {}, term), h("dd", {}, value)]));
}

function card(store: AppearanceStore, theme: ThemeDefinition, redraw: () => void): HTMLElement {
  const isSaved = store.saved.appearance.theme === theme.name;
  const isChosen = store.appearance.theme === theme.name;
  // The saved theme reads Active; a theme picked but not yet saved reads Not saved, so the card never
  // claims the site already uses it.
  const status = isChosen
    ? h("span", { class: ["pill", isSaved ? "pill-ok" : "pill-warn"] }, isSaved ? "Active" : "Not saved")
    : button(
        "Use this theme",
        () => {
          store.switchTheme(theme.name);
          redraw();
        },
        { kind: "btn2", extraClass: "ap-small-button" },
      );
  const previewLink = linkButton("Preview", themePreviewPath(theme.name), { kind: "btn2", extraClass: "ap-small-button" });
  previewLink.setAttribute("aria-label", `Preview ${theme.label}`);
  return h(
    "article",
    { class: ["ap-theme", isChosen && "ap-theme-chosen"], "aria-label": `${theme.label} theme${isSaved ? ", active" : ""}` },
    preview(theme),
    h(
      "div",
      { class: "ap-theme-body" },
      h("span", { class: "ap-theme-text" }, h("h3", { class: "ap-theme-name" }, theme.label), h("span", { class: "ap-row-hint" }, theme.description)),
      h("div", { class: "ap-theme-actions" }, previewLink, status),
      facts(theme),
    ),
  );
}

export function themesTab(store: AppearanceStore): HTMLElement {
  const grid = h("div", { class: "ap-themes" });
  const redraw = () => grid.replaceChildren(...THEMES.map((theme) => card(store, theme, redraw)));
  redraw();
  return h(
    "section",
    { class: ["ap-section", "ap-section-themes"], "aria-labelledby": "ap-theme-title" },
    h("h2", { class: "ap-section-title", id: "ap-theme-title" }, "Theme"),
    grid,
    h(
      "p",
      { class: "ap-note" },
      "Themes ship with Kaku; third-party themes cannot be installed. Each theme declares its colour modes, list layouts and where the header menu starts. Changing theme rebuilds every page, and Kaku first lists the settings that change (for example, a section using Masonry moves to the closest layout the new theme has).",
    ),
    h("p", { class: "ap-note" }, "What the home page shows, and in which order, is set in ", settingsLink("Settings › Reading › Home page"), ". Switching theme sets it out the way the new theme does."),
  );
}
