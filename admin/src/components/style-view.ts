// What the parts of the Style tab share: the draft, what is open, and the small controls the
// appearance-style mockup repeats.

import type { StylePartId } from "../../../src/render/style-parts";
import { type Child, h } from "../dom";
import { icon, type IconName } from "../icons";
import type { Part, StyleEditor } from "./style-editor";
import { segmented } from "./ui";

/** A panel that takes the place of the controls, so the page stays in view. */
export interface StylePanel {
  element: HTMLElement;
  /** Closes it and drops what it tried out. */
  leave: () => void;
}

export interface StyleView {
  editor: StyleEditor;
  openSwatch: string | null;
  openGroup: string | null;
  openPart: StylePartId | null;
  showsMore: boolean;
  /** Runs one change as one Undo step and draws the controls again. */
  change: (work: () => void) => void;
  redraw: () => void;
  /** Runs `update` now and after every movement of a drag, which leaves the controls in place. */
  live: (update: () => void) => void;
  /** Shows a movement on the page and in the live parts of the controls. */
  moved: () => void;
  show: (panel: StylePanel) => void;
  closePanel: () => void;
  /** Puts what a panel tried out into the draft as one Undo step, and closes it. */
  keep: (before: ReturnType<StyleEditor["snapshot"]>, message: string) => void;
  /** Opens the controls of one part of the page. */
  showPart: (id: StylePartId) => void;
  /** Outlines parts on the page for a moment. */
  lightUp: (parts: readonly Part[]) => void;
  showPreview: () => void;
  showUploads: () => void;
}

/** A part for a moment only, such as what is pointed at or reached with the keyboard: the page never shows it at rest. */
export const isMomentary = ({ selectors }: { selectors: readonly string[] }): boolean => selectors.some((selector) => /:(hover|focus|visited)/.test(selector));
/** Below this width the page and the controls take turns. The stylesheet has the same limit. */
export const isNarrow = (): boolean => matchMedia("(max-width: 900px)").matches;

/** Sets data as CSS variables or properties: the admin's policy refuses style attributes. */
export function styled<T extends HTMLElement>(element: T, values: Record<string, string>): T {
  for (const [name, value] of Object.entries(values)) element.style.setProperty(name, value);
  return element;
}

export const chip = (hex: string): HTMLElement => styled(h("span", { class: "st-dot", "aria-hidden": "true" }), { "--c": hex });
export const textButton = (label: Child, onclick: () => void, attributes: Record<string, unknown> = {}): HTMLButtonElement => h("button", { type: "button", class: "st-link", onclick, ...attributes }, label);
export const smallButton = (label: Child, onclick: () => void): HTMLButtonElement => h("button", { type: "button", class: "btn2 st-small", onclick }, label);
export const toolButton = (name: IconName, label: string, onclick: () => void, attributes: Record<string, unknown> = {}): HTMLButtonElement => h("button", { type: "button", class: "st-tool", "aria-label": label, title: label, onclick, ...attributes }, icon(name));

/** Segments that call `pick` when one is chosen. */
export function choice<T extends string>(label: string, value: T, choices: { value: T; label: string }[], pick: (value: T) => void): HTMLElement {
  const control = segmented(label, value, choices);
  for (const input of control.inputs) input.addEventListener("change", () => pick(control.value() as T));
  return control.element;
}

export const panelHead = (title: string, leave: () => void): HTMLElement => h("div", { class: "st-panel-head" }, toolButton("back", "Back to Style", leave), h("h2", { tabindex: "-1" }, title));
/** Preview is for a phone, where the panel covers the page. */
export const panelFoot = (view: StyleView, ...buttons: Child[]): HTMLElement => h("div", { class: "st-panel-foot" }, h("button", { type: "button", class: "btn2 st-foot-preview", onclick: view.showPreview }, "Preview"), buttons);

const FOCUSABLE = "button, input, select, a[href], [tabindex]";
/** What a control is, whatever its value has become. */
const signature = (element: Element): string => {
  const { swatch, part } = (element as HTMLElement).dataset;
  const label = element.getAttribute("aria-label") ?? ((element as HTMLInputElement).labels?.[0]?.textContent || element.textContent);
  return swatch ?? part ?? `${element.tagName} ${label}`;
};

/** Runs work that draws the controls inside `root` again, and gives the control that had the focus its focus back. */
export function keepFocus(root: HTMLElement, work: () => void): void {
  const focused = document.activeElement;
  const isInside = focused !== null && focused !== root && root.contains(focused);
  const alike = () => [...root.querySelectorAll(FOCUSABLE)].filter((element) => signature(element) === name) as HTMLElement[];
  const name = isInside ? signature(focused) : "";
  const at = isInside ? alike().indexOf(focused as HTMLElement) : 0;
  work();
  if (isInside && !root.contains(document.activeElement)) (alike()[at] ?? alike()[0])?.focus({ preventScroll: true });
}
