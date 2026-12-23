// Building blocks the Appearance tabs share: grouped rows as the Style and Menus mockups draw them,
// and the theme colours that preview tiles take from the catalogue.

import { type Child, h, uid } from "../dom";
import { href } from "../router";
import { can } from "../session";
import type { ThemeDefinition } from "./appearance-themes";

/** A titled white group of rows, with an optional note under it. */
export const group = (title: string, rows: Child[], note?: Child) => {
  const titleId = uid("ap-group");
  return h("section", { class: "ap-section", "aria-labelledby": titleId }, h("h2", { class: "ap-section-title", id: titleId }, title), h("div", { class: "ap-group" }, rows), note ? h("p", { class: "ap-note" }, note) : null);
};

/** A row's text: a label with an optional line of explanation under it. */
export const rowText = (label: string, hint?: string, id?: string) => h("span", { class: "ap-row-text", id }, label, hint ? h("span", { class: "ap-row-hint" }, hint) : null);

export const row = (...children: Child[]) => h("div", { class: "ap-row" }, children);

/** The side column next to a tab's groups. */
export const aside = (title: string, ...children: Child[]) => h("aside", { class: "ap-aside" }, h("section", { class: ["panel", "ap-aside-card"] }, h("h2", { class: "ap-section-title" }, title), children));

export const columns = (main: Child[], side: Child) => h("div", { class: "ap-columns" }, h("div", { class: "ap-main" }, main), side);

/**
 * Gives an element the theme's own colours as CSS variables. These are data from the theme
 * catalogue, not admin colours, so they are set at run time rather than written in the stylesheet.
 */
export function themeColours<T extends HTMLElement>(element: T, theme: ThemeDefinition, accent = theme.preview.accent): T {
  element.style.setProperty("--tp-bg", theme.preview.background);
  element.style.setProperty("--tp-ink", theme.preview.ink);
  element.style.setProperty("--tp-accent", accent);
  return element;
}

/** A link to Settings › Reading for owners; editors cannot open Settings, so they get the words only. */
export const settingsLink = (label: string): Child => (can("settings") ? h("a", { class: "prose-link", href: href("/settings/reading") }, label) : label);

/** The CSS class for a font name the appearance settings accept. */
export const fontClass = (font: string): string => `ap-font-${font.toLowerCase().replace(/\s+/g, "-")}`;
