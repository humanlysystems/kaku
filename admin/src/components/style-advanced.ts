// Appearance › Style › Advanced: one part of the page at a time, with a colour and type of its own
// (appearance-style mockup). One group is open at a time.

import { STYLE_PARTS, type StylePartId } from "../../../src/render/style-parts";
import type { LinkUnderline, StyleSize, TypeChoice } from "../../../src/render/theme-style";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { group } from "./appearance-parts";
import { within } from "./style-colours";
import { type Part, weightsOf } from "./style-editor";
import { fontPanel } from "./style-font-panel";
import { warnings } from "./style-palette";
import { picker } from "./style-picker";
import { chip, isMomentary, isNarrow, type StyleView, styled, textButton } from "./style-view";

const WEIGHT_NAMES: Record<number, string> = { 100: "Thin", 200: "Extra light", 300: "Light", 400: "Regular", 500: "Medium", 600: "Semibold", 700: "Bold", 800: "Extra bold", 900: "Black" };

interface SizeField {
  key: StyleSize;
  label: string;
  unit: string;
  low: number;
  high: number;
  step: number;
}
const SIZES: SizeField[] = [
  { key: "size", label: "Size", unit: "px", low: 12, high: 96, step: 1 },
  { key: "line", label: "Line height", unit: "×", low: 1, high: 2.2, step: 0.05 },
  { key: "letter", label: "Letter spacing", unit: "em", low: -0.05, high: 0.3, step: 0.01 },
];
const SPACES: SizeField[] = [
  { key: "above", label: "Space above", unit: "px", low: 0, high: 120, step: 2 },
  { key: "below", label: "Space below", unit: "px", low: 0, high: 120, step: 2 },
];

/** A button that opens the font panel and is written in the font it names. */
export function fontButton(view: StyleView, label: string, font: string, title: string, pick: (font: string) => void): HTMLElement {
  return h("button", { type: "button", class: "st-font", "aria-label": `${label}: ${font}. Change`, onclick: () => view.show(fontPanel(view, title, font, pick)) }, styled(h("span", {}, font), { "font-family": `"${font}", serif` }), icon("chevronRight"));
}

function typeControls(view: StyleView, part: Part): HTMLElement {
  const { editor } = view;
  const { id } = part;
  const drawn = editor.drawnTypeOf(id);
  const chosen = editor.typeOf(id);
  const font = editor.fontOf(id);
  const put = <K extends keyof TypeChoice>(key: K, value: TypeChoice[K]) => view.change(() => editor.setType(id, key, value));
  const reset = (key: keyof TypeChoice, label: string) => textButton("Reset", () => put(key, undefined), { hidden: chosen[key] === undefined, "aria-label": `Reset ${label.toLowerCase()}` });
  const line = (label: Child, control: Child, key: keyof TypeChoice, name: string) => h("div", { class: "st-number" }, label, control, reset(key, name));
  const number = ({ key, label, unit, low, high, step }: SizeField) => {
    const field = uid("st-size");
    const value = chosen[key] ?? drawn[key === "size" ? "size" : key];
    const now = typeof value === "number" ? value : value[0];
    // A theme can draw a title larger than most people ask for; its own size is always in reach.
    const [least, most] = [Math.min(low, now), Math.max(high, now)];
    const input = h("input", { class: "inp", id: field, type: "number", min: String(least), max: String(most), step: String(step), value: String(now) });
    input.addEventListener("change", () => {
      const typed = input.value.trim() === "" ? NaN : Number(input.value);
      if (Number.isNaN(typed)) input.value = String(now);
      else put(key, within(typed, least, most));
    });
    return line(h("label", { for: field }, label), h("span", { class: "st-field" }, input, h("span", {}, unit)), key, label);
  };
  const weight = chosen.weight ?? drawn.weight;
  const weights = [...new Set([...weightsOf(font, editor.store.fonts), weight])].sort((a, b) => a - b);
  const weightSelect = h("select", { class: "inp ap-select", "aria-label": "Weight", onchange: () => put("weight", Number(weightSelect.value)) }, weights.map((value) => h("option", { value: String(value), selected: value === weight }, WEIGHT_NAMES[value] ?? String(value))));
  return h(
    "fieldset",
    { class: "st-choices" },
    h("legend", {}, "Text"),
    line(h("span", {}, "Font"), fontButton(view, "Font", font, part.name, (picked) => put("font", picked)), "font", "Font"),
    line(h("span", {}, "Weight"), weightSelect, "weight", "Weight"),
    SIZES.map(number),
    STYLE_PARTS[id].spaced ? SPACES.map(number) : null,
    h("p", { class: "ap-row-hint" }, "Sizes are for desktop screens. Phones keep the theme’s own proportions."),
  );
}

/** When links are underlined. A link without an underline is told apart by its colour alone, so there is no Never. */
function underlineControls(view: StyleView, part: Part): HTMLElement {
  const { editor } = view;
  const chosen = editor.typeOf(part.id).underline;
  const field = uid("st-underline");
  const options: [LinkUnderline | "", string][] = [["", "Theme default"], ["always", "Always"], ["hover", "When pointed at"]];
  const select = h("select", { class: "inp ap-select", id: field, onchange: () => view.change(() => editor.setType(part.id, "underline", (select.value || undefined) as LinkUnderline | undefined)) }, options.map(([value, label]) => h("option", { value, selected: value === (chosen ?? "") }, label))) as HTMLSelectElement;
  return h(
    "fieldset",
    { class: "st-choices" },
    h("legend", {}, "Text"),
    h("div", { class: "st-number" }, h("label", { for: field }, "Underline"), select),
    chosen === "hover" ? h("p", { class: "ap-row-hint" }, "Phones have no pointer, so links there stand out by their colour only.") : null,
  );
}

function partControls(view: StyleView, part: Part): HTMLElement {
  const { editor } = view;
  const { id } = part;
  const source = editor.sourceOf(id);
  const { follows } = source;
  const canFollow = STYLE_PARTS[id].follows as StylePartId | undefined;
  const isOwn = source.swatch === undefined && !follows;
  const name = uid("st-colour");
  const follow = (swatch: string) => view.change(() => editor.followSwatch(id, swatch));
  const swatches = h("select", { class: "inp ap-select", "aria-label": "Palette colour", onchange: () => follow(swatches.value) }, editor.style!.palette.map((swatch) => h("option", { value: swatch.id, selected: swatch.id === (source.swatch ?? part.swatch) }, swatch.id === part.swatch ? `${swatch.name} (theme default)` : swatch.name)));
  return h(
    "div",
    { class: "st-controls" },
    h(
      "fieldset",
      { class: "st-choices" },
      h("legend", {}, "Colour"),
      canFollow ? h("label", { class: "st-choice" }, h("input", { type: "radio", name, checked: Boolean(follows), onchange: () => view.change(() => editor.followPart(id)) }), h("span", {}, `Same as ${editor.nameOf(canFollow)}`)) : null,
      h("div", { class: "st-choice" }, h("label", { class: "st-choice" }, h("input", { type: "radio", name, checked: !isOwn && !follows, onchange: () => follow(part.swatch) }), h("span", {}, "From the palette")), swatches),
      h("label", { class: "st-choice" }, h("input", { type: "radio", name, checked: isOwn, onchange: () => view.change(() => editor.setPart(id, source.hex)) }), h("span", {}, "Its own colour")),
    ),
    isOwn
      ? picker({
          hex: source.hex,
          was: source.hex,
          start: () => editor.begin(),
          set: (hex) => {
            editor.setPart(id, hex);
            view.moved();
          },
        })
      : null,
    warnings(view, (one) => one.id === id),
    part.type ? typeControls(view, part) : null,
    part.underlined ? underlineControls(view, part) : null,
  );
}

function partRow(view: StyleView, part: Part): HTMLElement {
  const { editor } = view;
  const isOpen = view.openPart === part.id;
  const label = h("span", {});
  const dot = chip(editor.sourceOf(part.id).hex);
  view.live(() => {
    const source = editor.sourceOf(part.id);
    label.textContent = source.label;
    styled(dot, { "--c": source.hex });
  });
  const press = () => {
    view.openPart = isOpen ? null : part.id;
    view.redraw();
    // On a phone the page is out of sight, and a part that shows only while it is pointed at has nothing to outline.
    if (!isOpen && !isNarrow() && !isMomentary(part)) view.lightUp([part]);
  };
  return h("div", { class: "st-item" }, h("button", { type: "button", class: "st-item-head", "aria-expanded": String(isOpen), dataset: { part: part.id }, onclick: press }, h("span", {}, part.name), h("span", { class: "st-source" }, label, dot)), isOpen ? partControls(view, part) : null);
}

export function advancedGroup(view: StyleView): HTMLElement {
  const { editor } = view;
  const rows = editor.groups.map(({ name, parts }) => {
    const isOpen = view.openGroup === name;
    const changed: StylePartId[] = parts.filter(({ id }) => editor.isPartChanged(id)).map(({ id }) => id);
    const toggle = () => {
      view.openGroup = isOpen ? null : name;
      view.openPart = null;
      view.redraw();
    };
    return h(
      "div",
      { class: "st-group" },
      h("button", { type: "button", class: "st-group-head", "aria-expanded": String(isOpen), onclick: toggle }, h("span", {}, name), changed.length ? h("span", { class: "st-count" }, `${changed.length} changed`) : null, icon(isOpen ? "chevronDown" : "chevronRight")),
      isOpen ? h("div", { class: "st-items" }, parts.map((part) => partRow(view, part)), changed.length ? textButton("Reset this group", () => view.change(() => editor.resetParts(changed))) : null) : null,
    );
  });
  return group("Advanced", rows, "Change one part of the page on its own. Everything else keeps following the palette.");
}
