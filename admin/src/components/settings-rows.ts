// Grouped panels of rows, as in the Settings, Users and Your account mockups: a small grey heading,
// a white card of rows with the label on the left and the control on the right, and a note under
// the card. Settings, Users, Manage a user and Your account all build their pages from these.

import { type Child, h, uid } from "../dom";
import { hold } from "../holds";
import { skeleton } from "./ui";

/** A titled group of rows with an optional note under the card. */
export function group(title: string, rows: Child[], note?: Child): HTMLElement {
  const headingId = uid("group");
  return h(
    "section",
    { class: "set-group", "aria-labelledby": headingId },
    h("h2", { class: "set-group-title", id: headingId }, title),
    h("div", { class: "set-card" }, rows),
    note ? h("p", { class: "set-note" }, note) : null,
  );
}

/**
 * Runs a save with the form's groups, or the parts given, taking no input. For a form that is drawn again from what the server
 * stored: an edit made meanwhile would be lost then. The groups are free again before an error shows, so
 * the field it names can take the focus.
 */
export async function whileLocked<T>(form: HTMLElement | HTMLElement[], action: () => Promise<T>): Promise<T> {
  const free = hold(Array.isArray(form) ? form : [...form.querySelectorAll<HTMLElement>(".set-group")]);
  try {
    return await action();
  } finally {
    free();
  }
}

/** The label side of a row: the label text and a line of explanation under it. */
function labelText(label: Child, hint: string | undefined, hintId: string): Child[] {
  return [h("span", {}, label), hint ? h("span", { class: "set-hint", id: hintId }, hint) : null];
}

/** A row for a labelled control. The control sits in a wrapper so a field error lands under it. */
export function controlRow(label: Child, hint: string | undefined, control: HTMLElement, options: { top?: boolean; shown?: HTMLElement } = {}): HTMLElement {
  const id = control.id || uid("control");
  control.id = id;
  const hintId = uid("hint");
  if (hint) control.setAttribute("aria-describedby", hintId);
  return h("div", { class: ["set-row", options.top && "set-row-top"] }, h("label", { class: "set-label", for: id }, labelText(label, hint, hintId)), h("span", { class: "set-control" }, options.shown ?? control));
}

/** A row that shows a value or holds buttons, with no form control to label. */
export function valueRow(label: Child, hint: string | undefined, value: Child): HTMLElement {
  return h("div", { class: "set-row" }, h("span", { class: "set-label" }, labelText(label, hint, uid("hint"))), typeof value === "string" ? h("span", { class: "set-value" }, value) : value);
}

export interface InputRowOptions {
  type?: string;
  placeholder?: string;
  max?: number;
  rows?: number;
  autocomplete?: string;
  /** The narrower, left-aligned input of the admin address row. */
  narrow?: boolean;
  readonly?: boolean;
}

/** A text input or textarea row. Inputs line up on the right, as in the mockups. */
export function inputRow(label: string, hint: string | undefined, value: string, options: InputRowOptions = {}): { element: HTMLElement; input: HTMLInputElement | HTMLTextAreaElement } {
  const input = options.rows
    ? h("textarea", { class: ["inp", "set-input"], rows: options.rows, value, placeholder: options.placeholder, maxlength: options.max })
    : h("input", { class: ["inp", "set-input", options.narrow && "set-input-narrow"], type: options.type ?? "text", value, placeholder: options.placeholder, maxlength: options.max, autocomplete: options.autocomplete ?? "off", readonly: options.readonly });
  return { element: controlRow(label, hint, input, { top: Boolean(options.rows) }), input };
}

export interface Choice {
  value: string;
  label: string;
}

export function selectRow(label: string, hint: string | undefined, value: string, choices: Choice[], extraClass?: string): { element: HTMLElement; select: HTMLSelectElement } {
  const select = h("select", { class: ["inp", "set-select", extraClass] }, choices.map((choice) => h("option", { value: choice.value, selected: choice.value === value }, choice.label)));
  return { element: controlRow(label, hint, select), select };
}

/** An on/off switch row, using the shared switch control. */
export function switchRow(label: string, hint: string | undefined, checked: boolean): { element: HTMLElement; input: HTMLInputElement } {
  const input = h("input", { type: "checkbox", role: "switch", checked });
  const id = uid("switch");
  input.id = id;
  const hintId = uid("hint");
  if (hint) input.setAttribute("aria-describedby", hintId);
  const element = h("div", { class: "set-row" }, h("label", { class: "set-label", for: id }, labelText(label, hint, hintId)), h("span", { class: "switch" }, input, h("span", { "aria-hidden": "true" })));
  return { element, input };
}

/** A row holding only an action, such as "+ Add block". */
export const actionRow = (...children: Child[]): HTMLElement => h("div", { class: "set-row" }, children);

/** The text-link style button of "+ Add block" and "+ Add section". */
export const addButton = (label: string, onclick: () => void): HTMLButtonElement => h("button", { type: "button", class: "set-add", onclick }, label);

/** A small outlined button for rows (Replace, Edit, Make live). */
export const rowButton = (label: string, onclick: (event: MouseEvent) => void, options: { danger?: boolean; ariaLabel?: string } = {}): HTMLButtonElement =>
  h("button", { type: "button", class: ["set-row-btn", options.danger && "set-row-btn-danger"], "aria-label": options.ariaLabel, onclick }, label);

/** A card in the right-hand column (Preview, Search result). */
export const asideCard = (title: string, ...children: Child[]): HTMLElement => h("section", { class: "set-aside-card", "aria-label": title }, h("h2", { class: "set-aside-title" }, title), children);

/**
 * A right-hand card of short facts, one per line (About this install, This month), filled in once
 * `load` answers. Until then it reads "Loading…"; a failed load says so in the card rather than
 * stopping the rest of the tab.
 */
export function factsCard(title: string, load: () => Promise<string[]>): HTMLElement {
  const lines = h("span", { class: "set-aside-lines" }, "Loading…");
  load()
    .then((facts) => lines.replaceChildren(...facts.map((fact) => h("span", {}, fact))))
    .catch(() => lines.replaceChildren("Couldn’t load these details. Reload to try again."));
  return asideCard(title, lines);
}

/** The two columns: grouped panels on the left, preview cards on the right. `wide` lets the left column grow past 760 px, for tables. */
export const twoColumns = (main: Child[], aside: Child[] = [], options: { wide?: boolean } = {}): HTMLElement =>
  h("div", { class: ["set-columns", options.wide && "set-columns-wide"] }, h("div", { class: ["set-main", options.wide && "set-main-wide"] }, main), aside.length ? h("aside", { class: ["set-aside", options.wide && "set-aside-wide"] }, aside) : null);

const SKELETON_ROWS_PER_GROUP = [4, 3, 2];

/** Grey groups of rows in the layout of a settings page (LoadingSettings mockup). */
export function groupsSkeleton(): HTMLElement {
  return h(
    "div",
    { class: "set-main" },
    SKELETON_ROWS_PER_GROUP.map((rows) =>
      h("div", { class: "set-group" }, h("div", { class: "set-skeleton-heading" }, skeleton("120px", 12)), h("div", { class: "set-card" }, Array.from({ length: rows }, () => h("div", { class: ["set-row", "set-skeleton-row"] }, skeleton("30%"), skeleton("45%", 34))))),
    ),
  );
}

/** How long a load may take before its skeleton shows, so quick loads never flash grey. */
const SKELETON_DELAY_MS = 150;

/** When the grey shapes of a holder that is loading are due. */
const shapesDue = new WeakMap<HTMLElement, number>();

/**
 * Shows the skeleton in `holder` only when loading takes longer than 150 ms. Screen readers hear
 * one status line instead of the grey shapes. Returns a function that cancels the skeleton.
 */
export function loadingAfterDelay(holder: HTMLElement, statusText: string, shapes: () => HTMLElement): () => void {
  // An earlier load of the same holder may never be answered, and its shapes would land in what a later one drew.
  window.clearTimeout(shapesDue.get(holder));
  holder.setAttribute("aria-busy", "true");
  const status = h("p", { class: "vh", role: "status" }, statusText);
  holder.replaceChildren(status);
  const timer = window.setTimeout(() => {
    const drawn = shapes();
    drawn.setAttribute("aria-hidden", "true");
    holder.append(drawn);
  }, SKELETON_DELAY_MS);
  shapesDue.set(holder, timer);
  return () => {
    window.clearTimeout(timer);
    holder.removeAttribute("aria-busy");
  };
}
