// Appearance › Themes (gallery-trash-publish, AppearanceThemesMine and AppearanceThemesFilter mockups): a filter
// row (All, My themes, then the bundled themes' categories) with a search field, and one card per theme with its
// picture, Preview (the site in that theme, ThemePreview mockup), Use this theme and what it offers. Picking a theme
// changes the draft, and a bar at the bottom saves it or takes it back.

import { type Child, h } from "../dom";
import { icon } from "../icons";
import { href } from "../router";
import { can } from "../session";
import { sendUnsavedChanges } from "./appearance-preview-draft";
import type { AppearanceStore } from "./appearance-state";
import { settingsLink, themeColours } from "./appearance-parts";
import { menuPlacesText, MODE_LABEL, singleModeLabel, type ThemeDefinition, type ThemeName, themeByName, themePreviewPath, THEMES } from "./appearance-themes";
import { THEME_PICTURE, themePicture } from "./theme-pictures";
import { button, linkButton } from "./ui";
import { CATEGORY_LABELS, dayText, kindText, pictureFrame, STARTER_THEME_ADDRESS, themeShot, type UploadedTheme } from "./uploaded-themes";

/** "all", "mine", or a category. Kept while the person stays in the admin, like the draft. */
let shown = "all";
/** The words in the search field, kept the same way. */
let searched = "";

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

/** One theme's card. It stays on the page while the person filters, searches and picks, so pictures and open facts stay too. */
interface ThemeCard {
  name: ThemeName;
  /** What the search field looks through. */
  words: string;
  /** Uploaded themes are under All and My themes; the categories list bundled themes only. */
  isUploaded: boolean;
  categories: string[];
  element: HTMLElement;
  use: HTMLButtonElement;
  update: () => void;
}

function previewLink(theme: ThemeDefinition): HTMLElement {
  const link = linkButton("Preview", themePreviewPath(theme.name), { kind: "btn2", extraClass: "ap-small-button" });
  link.setAttribute("aria-label", `Preview ${theme.label}`);
  return link;
}

/** The theme as Kaku draws it, an uploaded theme's own screenshot, or the small drawing when its zip had none. */
function picture(theme: ThemeDefinition, uploaded: UploadedTheme | null): HTMLElement {
  const address = themePicture(theme.name);
  if (address) return pictureFrame(address, `${theme.label} home page`, THEME_PICTURE);
  return uploaded?.current.screenshot ? themeShot(uploaded.current.screenshot, theme.label) : preview(theme);
}

/**
 * A card (gallery-trash-publish mockup): the picture, the name and line, Preview and Use this theme, and the facts
 * folded away. An uploaded theme's has an Uploaded pill and a Details link too (AppearanceThemesMine mockup).
 */
function themeCard(store: AppearanceStore, theme: ThemeDefinition, uploaded: UploadedTheme | null, pick: (card: ThemeCard) => void): ThemeCard {
  const categories = categoriesOf(theme);
  const use = button("Use this theme", () => pick(card), { kind: "btn2", extraClass: "ap-small-button" });
  use.setAttribute("aria-label", `Use this theme: ${theme.label}`);
  const pill = h("span", { class: "pill" });
  const facts = h("div", {});
  const details = uploaded ? h("a", { class: "ap-details-link", href: href(`/appearance/themes/${uploaded.id}`), "aria-label": `${theme.label} details` }, "Details") : null;
  const element = h(
    "article",
    { class: "ap-theme" },
    picture(theme, uploaded),
    h(
      "div",
      { class: "ap-theme-body" },
      h("span", { class: "ap-theme-text" }, h("h3", { class: "ap-theme-name" }, theme.label, uploaded ? [" ", h("span", { class: ["pill", "pill-muted"] }, "Uploaded")] : null), h("span", { class: "ap-row-hint" }, theme.description)),
      h("div", { class: "ap-theme-actions" }, previewLink(theme), use, pill, details),
      h("details", { class: "ap-more" }, h("summary", {}, "What it offers"), facts),
    ),
  );
  /** Active is the saved theme. One picked but not saved never claims the site uses it. */
  const update = () => {
    const isSaved = store.saved.appearance.theme === theme.name;
    const isPicked = store.appearance.theme === theme.name;
    element.classList.toggle("ap-theme-chosen", isPicked);
    element.setAttribute("aria-label", `${theme.label} theme${uploaded ? ", uploaded" : ""}${isSaved ? ", active" : isPicked ? ", not saved" : ""}`);
    // The saved theme can be picked again while another is: Undo in the bar does that, so its card just says Active.
    use.hidden = isSaved || isPicked;
    pill.hidden = !use.hidden;
    pill.className = `pill ${isSaved ? "pill-ok" : "pill-warn"}`;
    pill.textContent = isSaved ? "Active" : "Not saved";
    facts.replaceChildren(factList(uploaded ? uploadedFactRows(theme, uploaded) : factRows(theme, shown !== "all" && shown !== "mine")));
  };
  const card: ThemeCard = { name: theme.name, words: `${theme.label} ${theme.description} ${kindText(categories)}`.toLowerCase(), isUploaded: uploaded !== null, categories, element, use, update };
  return card;
}

const uploadedFactRows = (theme: ThemeDefinition, { current }: UploadedTheme): [string, Child][] => [
  ["Colour", colourValue(theme)],
  ["Kind", kindText(categoriesOf(theme))],
  ["List layouts", layoutNames(theme)],
  ["Uploaded", `${dayText(current.uploadedAt)}${current.uploadedBy ? ` by ${current.uploadedBy}` : ""}`],
];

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
function filterRow(store: AppearanceStore, choose: () => void): HTMLElement {
  const chips: HTMLElement[] = [];
  const chip = (value: string, label: string, count: number) => {
    const element = h("button", { type: "button", class: "chip", "aria-pressed": String(shown === value), onclick: () => pick(value) }, label, h("b", {}, String(count)));
    element.dataset.value = value;
    chips.push(element);
    return element;
  };
  const pick = (value: string) => {
    shown = value;
    for (const one of chips) one.setAttribute("aria-pressed", String(one.dataset.value === shown));
    choose();
  };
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

function searchField(onInput: () => void): HTMLElement {
  const input = h("input", { type: "search", placeholder: "Search themes", autocomplete: "off", value: searched, oninput: () => ((searched = input.value), onInput()) });
  return h("label", { class: "search" }, icon("search", 15, 2), h("span", { class: "vh" }, "Search themes"), input);
}

interface SaveBar {
  element: HTMLElement;
  save: HTMLButtonElement;
  update: () => void;
}

/** The bar at the bottom of the screen while a picked theme is not saved. It is always there, so the message is read out. */
function saveBar(store: AppearanceStore, undo: () => void, save: (control: HTMLButtonElement) => void): SaveBar {
  const text = h("p", { role: "status" });
  const saveButton = button("Save changes", () => save(saveButton));
  const element = h("div", { class: "ap-save-bar" }, text, h("span", {}, button("Undo", undo, { kind: "btn2" }), saveButton));
  const update = () => {
    const isPicked = store.appearance.theme !== store.saved.appearance.theme;
    element.inert = !isPicked;
    text.replaceChildren(...(isPicked ? [h("b", {}, `${store.theme.label} is not saved yet`), h("small", {}, `Your site still uses ${themeByName(store.saved.appearance.theme).label}.`)] : []));
  };
  return { element, save: saveButton, update };
}

const ZIP_MB = 10;

/** The theme cards with their filter and search, and the bar that saves or undoes a picked theme. */
function gallery(store: AppearanceStore, save: (control: HTMLButtonElement) => void): Child[] {
  /** A picked theme is given to the server at once, so its pages are drawn by the time it is saved. The save works without it, so a failure stays quiet. */
  const drawAhead = () => void sendUnsavedChanges(store.appearance.theme).catch(() => undefined);
  const pick = (card: ThemeCard) => {
    store.switchTheme(card.name);
    drawAhead();
    update();
    // The pressed button is gone now; the next step is in the bar.
    bar.save.focus();
  };
  const cards = [
    ...store.uploadedThemes.map((uploaded) => themeCard(store, themeByName(uploaded.current.key), uploaded, pick)),
    ...THEMES.map((theme) => themeCard(store, theme, null, pick)),
  ];
  const undo = () => {
    const picked = cards.find((card) => card.name === store.appearance.theme);
    store.switchTheme(store.saved.appearance.theme);
    drawAhead();
    update();
    picked?.use.focus();
  };
  const bar = saveBar(store, undo, save);
  const isActive = (card: ThemeCard) => card.name === store.saved.appearance.theme;
  /** A heading over its cards, the active theme first; both go when none of the cards is shown. */
  const group = (title: string, list: ThemeCard[]) => {
    const element = h("div", { class: "ap-theme-group" }, h("h3", { class: "ap-subhead" }, title), h("div", { class: "ap-themes" }, [...list.filter(isActive), ...list.filter((card) => !isActive(card))].map((card) => card.element)));
    return { element, update: () => (element.hidden = list.every((card) => card.element.hidden)) };
  };
  const groups = [group("My themes", cards.filter((card) => card.isUploaded)), group("Built in", cards.filter((card) => !card.isUploaded))];
  const owner = can("uploadThemes");
  const starter = owner ? h("p", { class: "ap-note" }, "Themes you upload are private to this site. To make one, start from the starter theme: it has a theme.json to fill in and every template Kaku needs, with comments on the placeholders each one can use. ", starterLink()) : null;
  const upload = owner ? uploadPanel(ZIP_MB) : null;
  const empty = h("p", { class: "ap-themes-empty", role: "status" });

  const isShown = (card: ThemeCard, words: string) => (shown === "all" || (shown === "mine" ? card.isUploaded : !card.isUploaded && card.categories.includes(shown))) && card.words.includes(words);
  const update = () => {
    const words = searched.trim().toLowerCase();
    for (const card of cards) {
      card.element.hidden = !isShown(card, words);
      card.update();
    }
    for (const one of groups) one.update();
    empty.textContent = cards.some((card) => !card.element.hidden) ? "" : words ? `No theme matches “${words}”. Try a word such as photo, dark or magazine.` : "You have not uploaded a theme yet.";
    if (starter) starter.hidden = shown !== "all" || words !== "";
    if (upload) upload.hidden = shown !== "mine";
    bar.update();
  };
  const tools = h("div", { class: "ap-theme-tools" }, filterRow(store, update), searchField(update));
  update();
  return [tools, groups[0]!.element, starter, groups[1]!.element, empty, upload, bar.element];
}

export function themesTab(store: AppearanceStore, save: (control: HTMLButtonElement) => void): HTMLElement {
  return h(
    "section",
    { class: ["ap-section", "ap-section-themes"], "aria-labelledby": "ap-theme-title" },
    h("h2", { class: "ap-section-title", id: "ap-theme-title" }, "Theme"),
    h("div", { class: "ap-section-body" }, gallery(store, save)),
    h(
      "p",
      { class: "ap-note" },
      "Built-in themes ship with Kaku. Owners can upload their own theme as a zip; Kaku checks it first and keeps earlier versions to roll back to. Each theme declares its colour modes, list layouts and where the header menu starts. Changing theme rebuilds every page. Each theme opens with its own layouts, colours and fonts, and keeps what you change in it.",
    ),
    h("p", { class: "ap-note" }, "What the home page shows, and in which order, is set in ", settingsLink("Settings › Reading › Home page"), ". Switching theme sets it out the way the new theme does, unless you have changed it."),
  );
}
