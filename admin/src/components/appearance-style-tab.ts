// Appearance › Style (the appearance-style mockup, with the text, details and photo groups of the
// AppearanceStyleText and AppearanceStylePhotos mockups): the theme's palette, fonts and single parts,
// beside the site's own pages. This file puts the tab together; each part has a file of its own.

import { themeOptionValues } from "../../../src/render/theme-options";
import { h, uid } from "../dom";
import { href } from "../router";
import { registerKakuFonts, yourFontsGroup } from "./appearance-fonts";
import { group, row, rowText, settingsLink } from "./appearance-parts";
import type { AppearanceSettings, AppearanceStore, PhotoSettings } from "./appearance-state";
import { stateLabel } from "./appearance-status";
import { advancedGroup, fontButton } from "./style-advanced";
import { StyleEditor } from "./style-editor";
import { paletteGroup } from "./style-palette";
import { stylePreview } from "./style-preview";
import { choice, isNarrow, keepFocus, type StylePanel, type StyleView, toolButton } from "./style-view";
import { button, switchRow, toast } from "./ui";

/** A tab that brings its own page actions and lives on after a save. */
export interface TabView {
  element: HTMLElement;
  actions: HTMLElement[];
  /** Draws again from what a save stored. */
  saved: () => void;
  leave: () => void;
}

const TEXT_SIZES: { value: AppearanceSettings["textSize"]; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

const TEXT_ALIGNMENTS: { value: AppearanceSettings["textAlign"]; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "justify", label: "Justified" },
];

/** A switch row that writes into the draft. `write` gets the new value. */
function draftSwitch(view: StyleView, label: string, checked: boolean, write: (on: boolean) => void, hint?: string): HTMLElement {
  const control = switchRow(label, checked, hint);
  control.input.addEventListener("change", () => view.change(() => write(control.input.checked)));
  control.element.classList.add("ap-row");
  return control.element;
}

const FRAMES: { value: PhotoSettings["frame"]; label: string }[] = [
  { value: "none", label: "None" },
  { value: "thin", label: "Thin border" },
  { value: "wide", label: "Wide border" },
  { value: "polaroid", label: "Polaroid" },
];

const FRAME_COLOURS: { value: PhotoSettings["frameColour"]; label: string }[] = [
  { value: "white", label: "White" },
  { value: "cream", label: "Cream" },
  { value: "black", label: "Black" },
  { value: "accent", label: "Accent colour" },
];

/** The four frame cards, each a small picture of the frame around a photo. */
function frameRow(view: StyleView): HTMLElement {
  const { store } = view.editor;
  const label = rowText("Frame", "Drawn around photos and gallery photos in posts", uid("ap-frame"));
  const name = uid("ap-frame");
  const cards = FRAMES.map((frame) => {
    const input = h("input", { type: "radio", name, value: frame.value, class: "ap-frame-input", checked: store.appearance.photos.frame === frame.value });
    input.addEventListener("change", () => view.change(() => (store.appearance.photos = { ...store.appearance.photos, frame: frame.value })));
    const picture = h("span", { class: ["ap-frame-sample", `ap-frame-sample-${frame.value}`] }, h("span", { class: "ap-frame-photo" }), frame.value === "polaroid" ? h("span", { class: "ap-frame-band" }) : null);
    return h("label", { class: "ap-frame" }, input, h("span", { class: "ap-frame-card", "aria-hidden": "true" }, picture), h("span", { class: "ap-frame-name" }, frame.label));
  });
  return h("div", { class: ["ap-row", "ap-row-stacked"] }, label, h("div", { class: "ap-frames", role: "radiogroup", "aria-labelledby": label.id }, cards));
}

function frameColourRow(view: StyleView): HTMLElement {
  const { store } = view.editor;
  const label = rowText("Frame colour", "For thin, wide and Polaroid frames", uid("ap-frame-colour"));
  const name = uid("ap-frame-colour");
  const swatches = FRAME_COLOURS.map((colour) => {
    const input = h("input", { type: "radio", name, value: colour.value, class: "ap-swatch-input", "aria-label": colour.label, checked: store.appearance.photos.frameColour === colour.value });
    input.addEventListener("change", () => view.change(() => (store.appearance.photos = { ...store.appearance.photos, frameColour: colour.value })));
    const dot = h("span", { class: ["ap-swatch-dot", `ap-frame-colour-${colour.value}`] });
    if (colour.value === "accent") view.live(() => dot.style.setProperty("--swatch", view.editor.style ? view.editor.colourOf("accent") : store.appearance.accent));
    return h("label", { class: "ap-swatch", title: colour.label }, input, dot);
  });
  return row(label, h("div", { class: "ap-swatches", role: "radiogroup", "aria-labelledby": label.id }, swatches));
}

function photosGroup(view: StyleView): HTMLElement {
  const { store } = view.editor;
  const photos = () => store.appearance.photos;
  return group(
    "Photos",
    [
      draftSwitch(view, "Full-screen view", photos().fullScreen, (on) => (store.appearance.photos = { ...photos(), fullScreen: on }), "Clicking a photo in a post opens it full screen, with previous and next"),
      frameRow(view),
      frameColourRow(view),
      draftSwitch(view, "Show caption in the Polaroid band", photos().polaroidCaption, (on) => (store.appearance.photos = { ...photos(), polaroidCaption: on }), "Off puts the caption under the frame, as with other photos"),
    ],
    "Covers are not framed, and the full-screen view shows each photo without its frame.",
  );
}

function fontsGroup(view: StyleView): HTMLElement {
  const { appearance } = view.editor.store;
  const font = (label: string, key: "headingFont" | "bodyFont") => row(rowText(label), fontButton(view, label, appearance[key], label, (picked) => view.change(() => (view.editor.store.appearance[key] = picked))));
  return group("Fonts", [font("Headings", "headingFont"), font("Body text", "bodyFont"), row(rowText("Text size"), choice("Text size", appearance.textSize, TEXT_SIZES, (value) => view.change(() => (view.editor.store.appearance.textSize = value))))]);
}

function textGroup(view: StyleView): HTMLElement {
  const { store } = view.editor;
  return group(
    "Text",
    [row(rowText("Text alignment", "For post and page text. Justified text is hyphenated so the gaps between words stay even"), choice("Text alignment", store.appearance.textAlign, TEXT_ALIGNMENTS, (value) => view.change(() => (store.appearance.textAlign = value))))],
    "Left is the default. Justified applies on screens wider than a phone; on phones text stays left aligned. Headings, captions, lists and quotes stay left either way.",
  );
}

const detailsGroup = (view: StyleView): HTMLElement =>
  group("Details", [draftSwitch(view, "Rounded corners on images", view.editor.store.appearance.roundedImages, (on) => (view.editor.store.appearance.roundedImages = on))], [
    "Reading time on posts is set in ",
    settingsLink("Settings › Reading"),
    ". Dates and excerpts in lists are set per section in ",
    h("a", { class: "prose-link", href: href("/appearance/layouts") }, "Layouts"),
    ". Both stay when you change theme.",
  ]);

/** "wide-photo" as an owner reads it: "Wide photo". */
const inWords = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1).replaceAll("-", " ");

/** The switches and choices the theme itself declares; most themes have none and show no group. */
function optionsGroup(view: StyleView): HTMLElement | null {
  const { theme, store } = view.editor;
  if (!theme.options.length) return null;
  const now = themeOptionValues(store.appearance.themeOptions, theme.options);
  const rows = theme.options.map(({ name, label, values }) => {
    const set = (value: string | boolean) => view.editor.setOption(name, value);
    if (typeof values[0] === "boolean") return draftSwitch(view, label, now[name] === true, set);
    const select = h("select", { class: "inp ap-select", id: uid("ap-option"), onchange: () => view.change(() => set(select.value)) }, (values as string[]).map((value) => h("option", { value, selected: value === now[name] }, inWords(value))));
    return row(h("label", { class: "ap-row-text", for: select.id }, label), select);
  });
  return group(`${theme.label}’s options`, rows);
}

const isTyping = (target: EventTarget | null): boolean => target instanceof HTMLElement && target.matches("input:not([type=range]):not([type=radio]):not([type=checkbox]), textarea, select");

export function styleTab(store: AppearanceStore, save: (control: HTMLButtonElement) => void): TabView {
  registerKakuFonts();
  const editor = new StyleEditor(store);
  const main = h("div", { class: "st-main" });
  let updates: (() => void)[] = [];
  let panel: StylePanel | null = null;
  let scrolledTo = 0;
  let uploads: HTMLElement | null = null;

  const travel = (go: () => void) => {
    if (panel) return;
    go();
    view.redraw();
  };
  const undo = toolButton("undo", "Undo", () => travel(editor.undo));
  const redo = toolButton("redo", "Redo", () => travel(editor.redo));
  const saveButtons = [0, 1].map(() => {
    const control: HTMLButtonElement = button("Save changes", () => save(control));
    return control;
  });
  const [saveInHead, saveInBar] = saveButtons as [HTMLButtonElement, HTMLButtonElement];
  const drawHead = () => {
    undo.disabled = !editor.canUndo || panel !== null;
    redo.disabled = !editor.canRedo || panel !== null;
    for (const control of saveButtons) control.disabled = !store.dirty() || store.stage === "saving" || panel !== null;
  };

  const view: StyleView = {
    editor,
    openSwatch: null,
    openGroup: null,
    openPart: null,
    showsMore: false,
    change(work) {
      editor.change(work);
      view.redraw();
    },
    redraw() {
      updates = [];
      element.toggleAttribute("data-panel", panel !== null);
      keepFocus(main, () => main.replaceChildren(...(panel ? [panel.element] : groups())));
      preview.paint();
      drawHead();
    },
    live(update) {
      updates.push(update);
      update();
    },
    moved() {
      store.changed();
      for (const update of updates) update();
    },
    show(next) {
      panel = next;
      setView("controls");
      // The panel's own live parts joined the list while it was built, so it is not emptied here.
      element.toggleAttribute("data-panel", true);
      main.replaceChildren(next.element);
      drawHead();
      scrollTo(0, 0);
      next.element.querySelector("h2")?.focus({ preventScroll: true });
    },
    closePanel() {
      panel = null;
      view.redraw();
      store.changed();
    },
    keep(before, message) {
      editor.keepAsOneStep(before);
      view.closePanel();
      toast(message);
    },
    showPart(id) {
      panel?.leave();
      view.openGroup = editor.groups.find(({ parts }) => parts.some((part) => part.id === id))!.name;
      view.openPart = id;
      setView("controls");
      view.redraw();
      const head = main.querySelector<HTMLElement>(`[data-part="${id}"]`);
      head?.scrollIntoView({ block: "center" });
      head?.focus({ preventScroll: true });
    },
    lightUp: (parts) => preview.lightUp(parts),
    showPreview: () => setView("preview"),
    showUploads: () => uploads?.scrollIntoView({ block: "center" }),
  };
  const groups = (): HTMLElement[] => {
    uploads = yourFontsGroup(store, view.redraw);
    const options = optionsGroup(view);
    return [paletteGroup(view), fontsGroup(view), ...(editor.style ? [advancedGroup(view)] : []), uploads, textGroup(view), detailsGroup(view), photosGroup(view), ...(options ? [options] : [])];
  };

  const preview = stylePreview(editor, (part) => view.showPart(part.id));
  const viewButton = h("button", { type: "button", class: "btn2", onclick: () => setView(element.dataset.view === "controls" ? "preview" : "controls") }, "Preview");
  const element = h("div", { class: "st", dataset: { view: "controls" } }, h("div", { class: "st-columns" }, main, preview.element), h("div", { class: "st-phone-bar" }, stateLabel(store, false), viewButton, saveInBar));
  /** On a phone the page takes the place of the controls; on a wider screen both are there and nothing moves. */
  function setView(next: "controls" | "preview"): void {
    if (element.dataset.view === next) return;
    if (next === "preview") scrolledTo = scrollY;
    element.dataset.view = next;
    viewButton.textContent = next === "preview" ? "Back to controls" : "Preview";
    if (isNarrow()) scrollTo(0, next === "controls" ? scrolledTo : 0);
    preview.fit();
  }

  const listening = new AbortController();
  document.addEventListener("click", (event) => {
    for (const menu of main.querySelectorAll<HTMLDetailsElement>(".st-menu[open]")) if (!menu.contains(event.target as Node)) menu.open = false;
  }, { signal: listening.signal });
  document.addEventListener("keydown", (event) => {
    // A dialog in front has the keys to itself.
    if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !isTyping(event.target)) {
      event.preventDefault();
      travel(event.shiftKey ? editor.redo : editor.undo);
    }
    if (event.key !== "Escape") return;
    const menu = main.querySelector<HTMLDetailsElement>(".st-menu[open]");
    if (menu) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    } else if (panel) panel.leave();
    else if (view.openSwatch) {
      const was = view.openSwatch;
      view.openSwatch = null;
      view.redraw();
      main.querySelector<HTMLElement>(`[data-swatch="${was}"]`)?.focus();
    }
  }, { signal: listening.signal });

  store.onChange(() => {
    preview.paint();
    drawHead();
  });
  view.redraw();
  return {
    element,
    actions: [stateLabel(store, true), undo, redo, saveInHead],
    saved: view.redraw,
    leave() {
      // What an open panel tries out is not part of the draft until it is kept.
      panel?.leave();
      listening.abort();
      preview.leave();
    },
  };
}
