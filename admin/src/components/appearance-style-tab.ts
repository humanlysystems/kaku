// Appearance › Style (AppearanceStyle mockup): colour mode, accent, fonts, text size and rounded
// image corners, each limited to what the active theme offers, with a live preview beside them.

import { h, uid } from "../dom";
import type { AppearanceSettings, AppearanceStore } from "./appearance-state";
import { aside, columns, fontClass, group, row, rowText, settingsLink, themeColours } from "./appearance-parts";
import { MODE_LABEL, singleModeLabel } from "./appearance-themes";
import { segmented, switchRow } from "./ui";
import { href } from "../router";

const TEXT_SIZES: { value: AppearanceSettings["textSize"]; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

/** A segmented control in a row, writing its value into the draft when it changes. */
function segmentedRow<K extends "mode" | "textSize">(store: AppearanceStore, key: K, label: HTMLElement, choices: { value: AppearanceSettings[K]; label: string }[]): HTMLElement {
  const control = segmented(label.textContent ?? "", store.appearance[key], choices);
  control.element.removeAttribute("aria-label");
  control.element.setAttribute("aria-labelledby", label.id);
  for (const input of control.inputs)
    input.addEventListener("change", () => {
      store.appearance[key] = control.value() as AppearanceSettings[K];
      store.changed();
    });
  return row(label, control.element);
}

function modeRow(store: AppearanceStore): HTMLElement {
  const theme = store.theme;
  const only = singleModeLabel(theme);
  const label = rowText("Mode", only ? `${theme.label} draws one colour mode` : "Automatic follows each visitor’s setting", uid("ap-mode"));
  if (only) return row(label, h("span", { class: ["ap-mode-pill", theme.modes[0] === "dark" && "ap-mode-pill-dark"] }, only));
  return segmentedRow(store, "mode", label, theme.modes.map((mode) => ({ value: mode, label: MODE_LABEL[mode] })));
}

function accentRow(store: AppearanceStore): HTMLElement {
  const label = rowText("Accent colour", "Links, buttons and highlights", uid("ap-accent"));
  const name = uid("ap-accent");
  const swatches = store.theme.accents.map((accent) => {
    const input = h("input", { type: "radio", name, value: accent.value, class: "ap-swatch-input", "aria-label": accent.label, checked: accent.value.toLowerCase() === store.appearance.accent.toLowerCase() });
    input.addEventListener("change", () => {
      store.appearance.accent = accent.value;
      store.changed();
    });
    const dot = h("span", { class: "ap-swatch-dot" });
    dot.style.setProperty("--swatch", accent.value);
    return h("label", { class: "ap-swatch", title: accent.label }, input, dot);
  });
  return row(label, h("div", { class: "ap-swatches", role: "radiogroup", "aria-labelledby": label.id }, swatches));
}

function fontRow(store: AppearanceStore, key: "headingFont" | "bodyFont", label: string, fonts: string[]): HTMLElement {
  const select = h("select", { class: ["inp", "ap-select"] }, fonts.map((font) => h("option", { value: font, selected: font === store.appearance[key] }, font)));
  select.addEventListener("change", () => {
    store.appearance[key] = select.value;
    store.changed();
  });
  return h("label", { class: "ap-row" }, h("span", { class: "ap-row-text" }, label), select);
}

function roundedRow(store: AppearanceStore): HTMLElement {
  const control = switchRow("Rounded corners on images", store.appearance.roundedImages);
  control.input.addEventListener("change", () => {
    store.appearance.roundedImages = control.input.checked;
    store.changed();
  });
  control.element.classList.add("ap-row");
  return control.element;
}

const SAMPLE_TITLE = "Notes on Slow Mornings";
const SAMPLE_MINUTES = 4;
/** "21 December 2026", as the site writes a post's date. */
const sampleDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** The preview redraws on every change, so it always shows the draft's fonts, size and accent. */
function preview(store: AppearanceStore): HTMLElement {
  const holder = h("div", { class: "ap-style-preview-holder" });
  const draw = () => {
    const settings = store.appearance;
    const { paper } = store.theme.preview;
    const sample = h(
      "div",
      { class: ["ap-style-preview", `ap-size-${settings.textSize}`, paper && "ap-style-preview-paper"], "aria-hidden": "true" },
      h("span", { class: ["ap-style-preview-title", fontClass(settings.headingFont)] }, SAMPLE_TITLE),
      h("span", { class: "ap-style-preview-meta" }, `${sampleDate.format(new Date())} · ${SAMPLE_MINUTES} min read`),
      h(
        "span",
        { class: ["ap-style-preview-body", fontClass(settings.bodyFont)] },
        "The first hour sets the pace for the rest of the day, so I ",
        h("span", { class: "ap-style-preview-link" }, "keep it quiet"),
        ": a notebook, a window, and nothing that asks for a reply.",
      ),
    );
    themeColours(sample, store.theme, settings.accent);
    if (paper) sample.style.setProperty("--tp-bg", paper);
    holder.replaceChildren(sample);
  };
  draw();
  store.onChange(draw);
  return holder;
}

export function styleTab(store: AppearanceStore): HTMLElement {
  const theme = store.theme;
  return columns(
    [
      group("Colour", [modeRow(store), accentRow(store)], "Minimal supports light, dark and automatic. Night and Satori are dark only and Iki and Ma are light only; with one of them, this row shows “Dark only” or “Light only” instead of a choice."),
      group("Fonts", [fontRow(store, "headingFont", "Headings", theme.fonts.heading), fontRow(store, "bodyFont", "Body text", theme.fonts.body), segmentedRow(store, "textSize", rowText("Text size", undefined, uid("ap-size")), TEXT_SIZES)], "The fonts each theme offers are bundled with it, two weights each."),
      group("Details", [roundedRow(store)], [
        "Reading time on posts is set in ",
        settingsLink("Settings › Reading"),
        ". Dates and excerpts in lists are set per section in ",
        h("a", { class: "prose-link", href: href("/appearance/layouts") }, "Layouts"),
        ". Both stay when you change theme.",
      ]),
    ],
    aside("Preview", preview(store), h("span", { class: "ap-row-hint" }, "Fonts ship with the theme and are served from your own site, never a font service.")),
  );
}
