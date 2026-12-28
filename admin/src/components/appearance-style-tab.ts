// Appearance › Style (AppearanceStyle, AppearanceStyleText and AppearanceStylePhotos mockups): colour
// mode, accent, fonts, uploaded fonts, text alignment, rounded image corners and photo frames, each
// limited to what the active theme offers, with a live preview beside them.

import { h, uid } from "../dom";
import type { AppearanceSettings, AppearanceStore, PhotoSettings } from "./appearance-state";
import { yourFontsGroup } from "./appearance-fonts";
import { aside, columns, fontClass, group, row, rowText, settingsLink, themeColours } from "./appearance-parts";
import { MODE_LABEL, singleModeLabel } from "./appearance-themes";
import { segmented, switchRow } from "./ui";
import { href } from "../router";

const TEXT_SIZES: { value: AppearanceSettings["textSize"]; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

const TEXT_ALIGNMENTS: { value: AppearanceSettings["textAlign"]; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "justify", label: "Justified" },
];

/** A segmented control in a row, writing its value into the draft when it changes. */
function segmentedRow<K extends "mode" | "textSize" | "textAlign">(store: AppearanceStore, key: K, label: HTMLElement, choices: { value: AppearanceSettings[K]; label: string }[]): HTMLElement {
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

/** The theme's fonts first, then the uploaded ones, each under its own heading (AppearanceStyleText mockup). */
function fontRow(store: AppearanceStore, key: "headingFont" | "bodyFont", label: string, fonts: string[]): HTMLElement {
  const option = (font: string) => h("option", { value: font, selected: font === store.appearance[key] }, font);
  const uploaded = store.uploadedFamilies();
  const select = h(
    "select",
    { class: ["inp", "ap-select"] },
    h("optgroup", { label: "Theme fonts" }, fonts.map(option)),
    uploaded.length ? h("optgroup", { label: "Your fonts" }, uploaded.map(option)) : null,
  );
  select.addEventListener("change", () => {
    store.appearance[key] = select.value;
    store.changed();
  });
  return h("label", { class: "ap-row" }, h("span", { class: "ap-row-text" }, label), select);
}

/** A switch row that writes into the draft. `write` gets the new value. */
function draftSwitch(store: AppearanceStore, label: string, checked: boolean, write: (on: boolean) => void, hint?: string): HTMLElement {
  const control = switchRow(label, checked, hint);
  control.input.addEventListener("change", () => {
    write(control.input.checked);
    store.changed();
  });
  control.element.classList.add("ap-row");
  return control.element;
}

const roundedRow = (store: AppearanceStore): HTMLElement => draftSwitch(store, "Rounded corners on images", store.appearance.roundedImages, (on) => (store.appearance.roundedImages = on));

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
function frameRow(store: AppearanceStore): HTMLElement {
  const label = rowText("Frame", "Drawn around photos and gallery photos in posts", uid("ap-frame"));
  const name = uid("ap-frame");
  const cards = FRAMES.map((frame) => {
    const input = h("input", { type: "radio", name, value: frame.value, class: "ap-frame-input", checked: store.appearance.photos.frame === frame.value });
    input.addEventListener("change", () => {
      store.appearance.photos = { ...store.appearance.photos, frame: frame.value };
      store.changed();
    });
    const picture = h("span", { class: ["ap-frame-sample", `ap-frame-sample-${frame.value}`] }, h("span", { class: "ap-frame-photo" }), frame.value === "polaroid" ? h("span", { class: "ap-frame-band" }) : null);
    return h("label", { class: "ap-frame" }, input, h("span", { class: "ap-frame-card", "aria-hidden": "true" }, picture), h("span", { class: "ap-frame-name" }, frame.label));
  });
  return h("div", { class: ["ap-row", "ap-row-stacked"] }, label, h("div", { class: "ap-frames", role: "radiogroup", "aria-labelledby": label.id }, cards));
}

function frameColourRow(store: AppearanceStore): HTMLElement {
  const label = rowText("Frame colour", "For thin, wide and Polaroid frames", uid("ap-frame-colour"));
  const name = uid("ap-frame-colour");
  const swatches = FRAME_COLOURS.map((colour) => {
    const input = h("input", { type: "radio", name, value: colour.value, class: "ap-swatch-input", "aria-label": colour.label, checked: store.appearance.photos.frameColour === colour.value });
    input.addEventListener("change", () => {
      store.appearance.photos = { ...store.appearance.photos, frameColour: colour.value };
      store.changed();
    });
    const dot = h("span", { class: ["ap-swatch-dot", `ap-frame-colour-${colour.value}`] });
    if (colour.value === "accent") dot.style.setProperty("--swatch", store.appearance.accent);
    return h("label", { class: "ap-swatch", title: colour.label }, input, dot);
  });
  return row(label, h("div", { class: "ap-swatches", role: "radiogroup", "aria-labelledby": label.id }, swatches));
}

function photosGroup(store: AppearanceStore): HTMLElement {
  const photos = () => store.appearance.photos;
  return group(
    "Photos",
    [
      draftSwitch(store, "Full-screen view", photos().fullScreen, (on) => (store.appearance.photos = { ...photos(), fullScreen: on }), "Clicking a photo in a post opens it full screen, with previous and next"),
      frameRow(store),
      frameColourRow(store),
      draftSwitch(store, "Show caption in the Polaroid band", photos().polaroidCaption, (on) => (store.appearance.photos = { ...photos(), polaroidCaption: on }), "Off puts the caption under the frame, as with other photos"),
    ],
    "Covers are not framed, and the full-screen view shows each photo without its frame.",
  );
}

/** Sets a preview element in a font: a theme font by its class, an uploaded one by name. */
function inFont(store: AppearanceStore, element: HTMLElement, font: string): HTMLElement {
  if (store.uploadedFamilies().includes(font)) element.style.fontFamily = `"${font}", var(--font-writing)`;
  else element.classList.add(fontClass(font));
  return element;
}

const SAMPLE_CAPTION = "The window at seven";

/**
 * The sample photo with its caption, drawn as the chosen frame and colour would draw it
 * (AppearanceStylePhotos mockup). The photo is always there: None draws it without a frame. The
 * caption sits in the Polaroid band when that switch is on, and under the photo otherwise.
 */
export function previewPhoto(settings: AppearanceSettings): HTMLElement {
  const { frame, frameColour, polaroidCaption } = settings.photos;
  const inBand = frame === "polaroid" && polaroidCaption;
  const caption = (where: "band" | "under") => h("span", { class: ["ap-style-preview-caption", where === "under" && "ap-style-preview-caption-under"] }, SAMPLE_CAPTION);
  const photo = h("span", { class: ["ap-style-preview-photo", `ap-style-preview-photo-${frame}`, frame !== "none" && `ap-frame-colour-${frameColour}`] }, h("span", { class: "ap-style-preview-picture" }, "Photo"), inBand ? caption("band") : null);
  if (frame !== "none" && frameColour === "accent") photo.style.setProperty("--swatch", settings.accent);
  return h("span", { class: "ap-style-preview-figure" }, photo, inBand ? null : caption("under"));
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
      { class: ["ap-style-preview", `ap-size-${settings.textSize}`, paper && "ap-style-preview-paper", settings.textAlign === "justify" && "ap-style-preview-justify"], "aria-hidden": "true" },
      inFont(store, h("span", { class: "ap-style-preview-title" }, SAMPLE_TITLE), settings.headingFont),
      h("span", { class: "ap-style-preview-meta" }, `${sampleDate.format(new Date())} · ${SAMPLE_MINUTES} min read`),
      previewPhoto(settings),
      inFont(
        store,
        h(
          "span",
          { class: "ap-style-preview-body" },
          "The first hour sets the pace for the rest of the day, so I ",
          h("span", { class: "ap-style-preview-link" }, "keep it quiet"),
          ": a notebook, a window, and nothing that asks for a reply.",
        ),
        settings.bodyFont,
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

function fontsGroup(store: AppearanceStore): HTMLElement {
  const theme = store.theme;
  return group(
    "Fonts",
    [fontRow(store, "headingFont", "Headings", theme.fonts.heading), fontRow(store, "bodyFont", "Body text", theme.fonts.body), segmentedRow(store, "textSize", rowText("Text size", undefined, uid("ap-size")), TEXT_SIZES)],
    "The theme’s own fonts come first in each menu, then the fonts you upload.",
  );
}

const textGroup = (store: AppearanceStore): HTMLElement =>
  group(
    "Text",
    [segmentedRow(store, "textAlign", rowText("Text alignment", "For post and page text. Justified text is hyphenated so the gaps between words stay even", uid("ap-align")), TEXT_ALIGNMENTS)],
    "Left is the default. Justified applies on screens wider than a phone; on phones text stays left aligned. Headings, captions, lists and quotes stay left either way.",
  );

export function styleTab(store: AppearanceStore): HTMLElement {
  // An upload or removal changes both font menus and the list; only those two groups are drawn again,
  // so the preview keeps its one listener on the draft.
  let fonts = fontsGroup(store);
  let yours: HTMLElement;
  const redrawFonts = () => {
    const nextFonts = fontsGroup(store);
    const nextYours = yourFontsGroup(store, redrawFonts);
    fonts.replaceWith(nextFonts);
    yours.replaceWith(nextYours);
    fonts = nextFonts;
    yours = nextYours;
  };
  yours = yourFontsGroup(store, redrawFonts);
  return columns(
    [
      group("Colour", [modeRow(store), accentRow(store)], "Minimal and Reference support light, dark and automatic. Every other built-in theme has one mode, and this row then shows “Dark only” or “Light only” instead of a choice."),
      fonts,
      yours,
      textGroup(store),
      group("Details", [roundedRow(store)], [
        "Reading time on posts is set in ",
        settingsLink("Settings › Reading"),
        ". Dates and excerpts in lists are set per section in ",
        h("a", { class: "prose-link", href: href("/appearance/layouts") }, "Layouts"),
        ". Both stay when you change theme.",
      ]),
      photosGroup(store),
    ],
    aside("Preview", preview(store), h("span", { class: "ap-row-hint" }, "No font comes from a font service. Your fonts and most theme fonts are served from your own site; Charter and Georgia come from the visitor’s device.")),
  );
}
