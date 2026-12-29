// Appearance › Style: the theme's palette and the controls of one swatch, the first thing on the tab
// (appearance-style mockup).

import type { PaletteColour } from "../../../src/render/theme-style";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { group, row, rowText } from "./appearance-parts";
import { MODE_LABEL, singleModeLabel } from "./appearance-themes";
import { readable } from "./style-colours";
import { copyPanel } from "./style-copy-panel";
import type { HardToRead, Part } from "./style-editor";
import { importPanel } from "./style-import-panel";
import { picker } from "./style-picker";
import { chip, choice, isMomentary, isNarrow, smallButton, type StyleView, styled, textButton, toolButton } from "./style-view";

const MOST_WARNINGS = 2;

/** Warnings for the texts `concerns` picks that are hard to read, each with a shade that reads. They follow a drag. */
export function warnings(view: StyleView, concerns: (part: Part) => boolean): HTMLElement {
  const { editor } = view;
  const holder = h("div", { class: "st-notes" });
  const swatchOf = ({ part }: HardToRead) => editor.sourceOf(part.id).swatch;
  // One warning for all the texts that share a colour and a background: the same shade mends them together.
  const areAlike = (one: HardToRead, other: HardToRead) => one === other || (swatchOf(one) !== undefined && swatchOf(one) === swatchOf(other) && one.ground === other.ground);
  view.live(() => {
    const found = editor.hardToRead().filter(({ part }) => concerns(part));
    const shown = found.filter((one, at) => found.findIndex((other) => areAlike(other, one)) === at).slice(0, MOST_WARNINGS);
    holder.replaceChildren(
      ...shown.map((one) => {
        const { part, ratio, needs, ground, groundName } = one;
        const isOutline = part.property === "outline-color";
        const alike = found.filter((other) => areAlike(other, one)).map((other) => other.part);
        const atRest = alike.filter((part) => !isMomentary(part));
        const names = (atRest.length ? atRest : alike).map(({ name }) => name).join(", ");
        const better = readable(editor.sourceOf(part.id).hex, ground, needs);
        const use = () => view.change(() => {
          const swatch = swatchOf(one);
          if (swatch) editor.setSwatch(swatch, better);
          else editor.setPart(part.id, better);
        });
        return h("div", { class: "st-warn" }, icon("warning"), h("span", {}, h("b", {}, `${names}: hard to ${isOutline ? "see" : "read"}. `), `${ratio.toFixed(1)} to 1 ${part.property === "background-color" ? "with" : "on"} ${groundName.toLowerCase()}, and ${isOutline ? "an outline" : "small text"} needs ${needs}.`), smallButton([chip(better), "Use this shade"], use));
      }),
    );
  });
  return holder;
}

function swatchButton(view: StyleView, { id, name }: PaletteColour): HTMLElement {
  const { editor } = view;
  const isOpen = view.openSwatch === id;
  const colour = h("span", { class: "st-colour" });
  const code = h("span", { class: "st-code" });
  const press = () => {
    view.openSwatch = isOpen ? null : id;
    view.redraw();
    if (view.openSwatch) document.querySelector(".st-grid .st-editor")?.scrollIntoView({ block: isNarrow() ? "start" : "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const button = h("button", { type: "button", class: "st-swatch", "aria-expanded": String(isOpen), dataset: { swatch: id }, onclick: press }, colour, h("span", { class: "st-name" }, name), code);
  view.live(() => {
    const hex = editor.colourOf(id);
    const isHard = editor.hardToRead().some(({ part }) => editor.sourceOf(part.id).swatch === id);
    styled(colour, { "--c": hex });
    code.textContent = hex;
    colour.replaceChildren(...(isHard ? [h("span", { class: "st-flag" }, icon("warning"))] : []));
    button.setAttribute("aria-label", `${name}, ${hex}${isHard ? ", hard to read" : ""}`);
  });
  return button;
}

/** The theme's own accents. In a theme with two modes they are chosen in the light one, and the theme shades them for dark. */
function presets(view: StyleView): HTMLElement {
  const { editor } = view;
  const buttons = editor.theme.accents.map(({ label, value }) => {
    const button = styled(h("button", { type: "button", class: "st-preset", "aria-label": label, title: label, onclick: () => view.change(() => editor.usePreset(value)) }), { "--c": value });
    view.live(() => button.setAttribute("aria-pressed", String(editor.colourOf("accent") === value.toUpperCase())));
    return button;
  });
  return h("div", { class: "st-presets" }, h("span", {}, `${editor.theme.label}’s own accents`), buttons);
}

/** What draws with a swatch: parts of the page, then swatches that follow it since both took one imported colour. */
function uses(view: StyleView, id: string): HTMLElement {
  const { editor } = view;
  const parts = editor.parts.filter((part) => editor.sourceOf(part.id).swatch === id && !editor.sourceOf(part.id).follows);
  const openSwatch = (swatch: string) => {
    view.openSwatch = swatch;
    if (editor.swatch(swatch).more) view.showsMore = true;
    view.redraw();
  };
  const followers = editor.style!.palette.filter((swatch) => editor.followedBy(swatch.id) === id);
  const names = [...parts.map((part) => textButton(part.name, () => view.showPart(part.id))), ...followers.map((swatch) => textButton(`${swatch.name}, which follows it`, () => openSwatch(swatch.id)))];
  if (!names.length) return h("p", { class: "ap-row-hint" }, id === "slot" ? "Kaku draws this one where a post has no picture." : "The theme draws its small details with this one.");
  const show = () => {
    if (isNarrow()) view.showPreview();
    view.lightUp(parts);
  };
  return h("div", { class: "st-uses" }, h("span", {}, "Used by ", names.map((name, at) => [at ? ", " : "", name])), parts.length ? textButton("Show on the page", show) : null);
}

function swatchEditor(view: StyleView, { id, name }: PaletteColour): HTMLElement {
  const { editor } = view;
  const close = () => {
    view.openSwatch = null;
    view.redraw();
    document.querySelector<HTMLElement>(`[data-swatch="${id}"]`)?.focus({ preventScroll: true });
  };
  const reset = textButton("Reset", () => view.change(() => editor.resetSwatch(id)));
  view.live(() => (reset.disabled = editor.colourOf(id) === editor.originalOf(id) && !editor.followedBy(id)));
  const apart = editor.parts.filter((part) => part.swatch === id && editor.sourceOf(part.id).swatch !== id && !editor.sourceOf(part.id).follows);
  const followed = editor.followedBy(id);
  return h(
    "div",
    { class: "st-editor", role: "group", "aria-label": `Change ${name}` },
    h("div", { class: "st-editor-head" }, h("b", {}, name), h("span", {}, reset, toolButton("close", "Close", close))),
    id === "accent" && (editor.theme.modes.length === 1 || editor.mode === "light") ? presets(view) : null,
    picker({
      hex: editor.colourOf(id),
      was: editor.savedColourOf(id),
      start: () => editor.begin(),
      set: (hex) => {
        editor.setSwatch(id, hex);
        view.moved();
      },
    }),
    warnings(view, (part) => editor.sourceOf(part.id).swatch === id || part.on === id),
    followed ? h("p", { class: "ap-row-hint" }, `Follows ${editor.swatch(followed).name} until you change it here.`) : null,
    uses(view, id),
    apart.map((part) => {
      const source = editor.sourceOf(part.id);
      return h("div", { class: "st-apart" }, chip(source.hex), h("span", {}, source.swatch ? `${part.name}: follows ${source.label}` : `${part.name}: its own colour`), textButton("Follow again", () => view.change(() => editor.followSwatch(part.id))));
    }),
  );
}

export function modeRow(view: StyleView): HTMLElement {
  const { editor } = view;
  const { theme, store } = editor;
  const only = singleModeLabel(theme);
  if (only) return row(rowText("Colour mode", `${theme.label} draws one colour mode`), h("span", { class: ["ap-mode-pill", theme.modes[0] === "dark" && "ap-mode-pill-dark"] }, only));
  const { mode } = store.appearance;
  return row(rowText("Colour mode", mode === "auto" ? "Automatic follows each visitor’s setting" : undefined), choice("Colour mode", mode, theme.modes.map((value) => ({ value, label: MODE_LABEL[value] })), (value) => view.change(() => (store.appearance.mode = value))));
}

/** The accent choice of an uploaded theme that has no palette of its own to show. */
export function accentRow(view: StyleView): HTMLElement {
  const { theme, store } = view.editor;
  const label = rowText("Accent colour", "Links, buttons and highlights", uid("ap-accent"));
  const name = uid("ap-accent");
  const swatches = theme.accents.map((accent) => {
    const pick = () => view.change(() => (store.appearance.accent = accent.value));
    const input = h("input", { type: "radio", name, value: accent.value, class: "ap-swatch-input", "aria-label": accent.label, checked: accent.value.toLowerCase() === store.appearance.accent.toLowerCase(), onchange: pick });
    return h("label", { class: "ap-swatch", title: accent.label }, input, styled(h("span", { class: "ap-swatch-dot" }), { "--swatch": accent.value }));
  });
  return row(label, h("div", { class: "ap-swatches", role: "radiogroup", "aria-labelledby": label.id }, swatches));
}

function resetMenu(view: StyleView): HTMLElement {
  const { editor } = view;
  const { label } = editor.theme;
  const item = (title: string, about: string, onclick: () => void) => h("button", { type: "button", onclick }, title, h("small", {}, about));
  const palette = item(`${label}’s original palette`, "Fonts and sizes stay", () => view.change(() => editor.resetColours()));
  view.live(() => (palette.disabled = !editor.changedColours));
  return h("details", { class: "st-menu" }, h("summary", { class: "btn2 st-small" }, "Reset", icon("chevronDown")), h("div", { class: "st-menu-list" }, palette, item(`All of ${label}’s styles`, "Your posts, menus, home page and layouts stay", () => view.change(() => editor.resetAll()))));
}

export function paletteGroup(view: StyleView): HTMLElement {
  const { editor } = view;
  const { theme, style, store } = editor;
  const title = `${theme.label}’s colours`;
  if (!style) return group(title, [modeRow(view), accentRow(view)]);
  const grid: Child[] = style.palette.filter((swatch) => !swatch.more || view.showsMore).map((swatch) => [swatchButton(view, swatch), swatch.id === view.openSwatch ? swatchEditor(view, swatch) : null]);
  const toggleMore = () => {
    view.showsMore = !view.showsMore;
    if (!view.showsMore && view.openSwatch && editor.swatch(view.openSwatch).more) view.openSwatch = null;
    view.redraw();
  };
  const count = h("span", { class: "ap-row-hint" });
  view.live(() => (count.textContent = editor.changedColours ? `${editor.changedColours} changed from the original` : "The theme’s original colours"));
  const editing = () =>
    h("div", { class: "st-editing" }, h("span", {}, "You are changing"), choice("Colours to change", editor.editing, [{ value: "light", label: "Light colours" }, { value: "dark", label: "Dark colours" }], (value) => {
      editor.editing = value;
      view.redraw();
    }));
  return group(title, [
    modeRow(view),
    h(
      "div",
      { class: "st-palette" },
      store.appearance.mode === "auto" ? editing() : null,
      h("div", { class: "st-grid" }, grid),
      h("div", { class: "st-under" }, style.palette.some(({ more }) => more) ? textButton(view.showsMore ? "Fewer colours" : "More colours", toggleMore, { "aria-expanded": String(view.showsMore) }) : h("span", {}), count),
      h("div", { class: "st-actions" }, smallButton("Import palette", () => view.show(importPanel(view))), smallButton("Copy styles from…", () => view.show(copyPanel(view))), resetMenu(view)),
    ),
  ]);
}
