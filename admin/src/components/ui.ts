// Shared building blocks for every screen. Screens compose these instead of styling their own
// buttons, fields, tables and dialogs.

import { ApiError } from "../api";
import { type Child, h, uid } from "../dom";
import { icon, type IconName } from "../icons";
import { ago, formatDateTime } from "./format";
import { href } from "../router";
import { session } from "../session";

type Click = (event: MouseEvent) => void;

export const button = (label: Child, onclick: Click, options: { kind?: "btn" | "btn2" | "btn-danger" | "btn-quiet"; icon?: IconName; type?: "button" | "submit"; disabled?: boolean; extraClass?: string } = {}) =>
  h("button", { type: options.type ?? "button", class: [options.kind ?? "btn", options.extraClass], onclick, disabled: options.disabled }, options.icon ? icon(options.icon, 14, 2.4) : null, label);

/** A link styled as a button, to an admin path or a full address. */
export const linkButton = (label: Child, to: string, options: { kind?: "btn" | "btn2"; icon?: IconName; external?: boolean; extraClass?: string } = {}) =>
  h("a", { class: [options.kind ?? "btn", options.extraClass], href: options.external ? to : href(to), ...(options.external ? { target: "_blank", rel: "noopener" } : {}) }, options.icon ? icon(options.icon, 14, 2.4) : null, label);

export const iconButton = (name: IconName, label: string, onclick: Click) => h("button", { type: "button", class: "icon-button", "aria-label": label, title: label, onclick }, icon(name));

export const pageHead = (title: string, options: { kicker?: string; actions?: Child[] } = {}) =>
  h("header", { class: "page-head" }, h("div", { class: "page-head-text" }, options.kicker ? h("span", { class: "page-kicker" }, options.kicker) : null, h("h1", { class: "page-title" }, title)), options.actions?.length ? h("div", { class: "page-actions" }, options.actions) : null);

export const panel = (children: Child[], options: { title?: string; sub?: string; actions?: Child[]; label?: string; pad?: boolean } = {}) =>
  h(
    "section",
    { class: "panel", "aria-label": options.label ?? options.title },
    options.title ? h("div", { class: "panel-head" }, h("div", {}, h("h2", { class: "panel-title" }, options.title), options.sub ? h("p", { class: "panel-sub" }, options.sub) : null), options.actions ? h("div", { class: "page-actions" }, options.actions) : null) : null,
    options.pad === false ? children : h("div", { class: "panel-pad" }, children),
  );

export interface FieldOptions {
  hint?: string;
  max?: number;
  required?: boolean;
  type?: string;
  placeholder?: string;
  autocomplete?: string;
  rows?: number;
  name?: string;
}

/** A labelled text input or textarea, with an optional character counter. */
export function textField(label: string, value: string, options: FieldOptions = {}): { element: HTMLElement; input: HTMLInputElement | HTMLTextAreaElement } {
  const id = uid("field");
  const input = options.rows
    ? h("textarea", { id, class: "inp", rows: options.rows, value, placeholder: options.placeholder, name: options.name ?? id, maxlength: options.max })
    : h("input", { id, class: "inp", type: options.type ?? "text", value, placeholder: options.placeholder, autocomplete: options.autocomplete, required: options.required, name: options.name ?? id, maxlength: options.max });
  const counter = options.max ? h("span", { class: "counter", "aria-live": "polite" }) : null;
  const updateCounter = () => {
    if (!counter || !options.max) return;
    counter.textContent = `${input.value.length} / ${options.max}`;
    counter.classList.toggle("counter-over", input.value.length > options.max);
  };
  input.addEventListener("input", updateCounter);
  updateCounter();
  const element = h("div", { class: "fld" }, h("label", { for: id }, label), input, options.hint || counter ? h("div", { class: "toolbar" }, options.hint ? h("span", { class: "hint" }, options.hint) : h("span"), counter) : null);
  return { element, input };
}

export function selectField(label: string, value: string, choices: { value: string; label: string }[], options: { hint?: string } = {}): { element: HTMLElement; select: HTMLSelectElement } {
  const id = uid("select");
  const select = h("select", { id, class: "inp" }, choices.map((choice) => h("option", { value: choice.value, selected: choice.value === value }, choice.label)));
  return { element: h("div", { class: "fld" }, h("label", { for: id }, label), select, options.hint ? h("span", { class: "hint" }, options.hint) : null), select };
}

/** An on/off switch with a label and a line of explanation. */
export function switchRow(label: string, checked: boolean, hint?: string): { element: HTMLElement; input: HTMLInputElement } {
  const id = uid("switch");
  const input = h("input", { id, type: "checkbox", role: "switch", checked });
  return { element: h("div", { class: "switch-row" }, h("label", { class: "switch-text", for: id }, label, hint ? h("span", { class: "hint" }, hint) : null), h("span", { class: "switch" }, input, h("span", { "aria-hidden": "true" }))), input };
}

/** A segmented control of radio buttons. */
export function segmented(label: string, value: string, choices: { value: string; label: string }[]): { element: HTMLElement; value: () => string; inputs: HTMLInputElement[] } {
  const name = uid("seg");
  const inputs = choices.map((choice) => h("input", { type: "radio", name, value: choice.value, checked: choice.value === value }));
  const element = h("div", { class: "seg", role: "radiogroup", "aria-label": label }, choices.map((choice, index) => h("label", {}, inputs[index], h("span", {}, choice.label))));
  return { element, inputs, value: () => inputs.find((input) => input.checked)?.value ?? value };
}

/** Filter chips that link to admin paths; the current one is marked. */
export const chips = (label: string, items: { label: string; count?: number; to: string; current: boolean }[], extraClass?: string) =>
  h("nav", { class: ["chips", extraClass], "aria-label": label }, items.map((item) => h("a", { class: "chip", href: href(item.to), "aria-current": item.current ? "page" : undefined }, item.label, item.count === undefined ? null : h("b", {}, String(item.count)))));

export const tabs = (label: string, items: { label: string; to: string; current: boolean }[]) =>
  h("nav", { class: "tabs", "aria-label": label }, items.map((item) => h("a", { class: "tab", href: href(item.to), "aria-current": item.current ? "page" : undefined }, item.label)));

const STATUS_LABEL: Record<string, string> = { published: "Published", draft: "Draft", scheduled: "Scheduled" };
export const statusPill = (status: string) => h("span", { class: ["pill", `pill-${status}`] }, STATUS_LABEL[status] ?? status);

export const emptyState = (title: string, text: string, action?: Child) => h("div", { class: "empty" }, h("strong", {}, title), h("p", {}, text), action);

export const notice = (text: Child, kind: "info" | "warn" | "danger" | "ok" = "info", iconName?: IconName) =>
  h("div", { class: ["notice", kind !== "info" && `notice-${kind}`], role: kind === "danger" ? "alert" : "status" }, iconName ? icon(iconName) : null, h("div", {}, text));

/** Grey placeholder blocks in the layout of the screen that is loading. */
export const skeleton = (width: string, height = 14) => {
  const block = h("div", { class: "skeleton", "aria-hidden": "true" });
  block.style.width = width;
  block.style.height = `${height}px`;
  return block;
};

export const siteMark = (title: string, iconUrl: string | null, big = false) =>
  h("span", { class: ["site-mark", big && "site-mark-big"], role: "img", "aria-label": title }, iconUrl ? h("img", { src: iconUrl, alt: "" }) : (title.trim()[0] ?? "K").toUpperCase());

/** A time as "5 minutes ago", with the exact date and time in its tooltip. */
export const when = (iso: string): HTMLElement => h("time", { datetime: iso, title: formatDateTime(iso) }, ago(iso));

export const avatar = (name: string) => h("span", { class: "avatar", "aria-hidden": "true" }, (name.trim()[0] ?? "?").toUpperCase());

/** What Publish says when it is done: a larger site takes longer to build, and visitors get the change after that. */
export const publishedMessage = (live: boolean): string => (live ? "Published." : "Published. The site updates in a moment.");

const toastHost = () => document.querySelector(".toasts") ?? document.body.appendChild(h("div", { class: "toasts", role: "status", "aria-live": "polite" }));

const TOAST_MS = { info: 3_200, error: 6_000, undo: 8_000 };

/** A message in the corner. With `undo` it has an Undo button and stays longer. */
export function toast(message: string, kind: "info" | "error" = "info", undo?: () => void): void {
  const item = h("div", { class: ["toast", kind === "error" && "toast-error", undo && "toast-row"] }, message);
  if (undo) item.append(h("button", { type: "button", class: "toast-undo", onclick: () => (item.remove(), undo()) }, "Undo"));
  toastHost().appendChild(item);
  setTimeout(() => item.remove(), undo ? TOAST_MS.undo : TOAST_MS[kind]);
}

/** Takes every message off the page: one may name something of the person who saw it. */
export function clearToasts(): void {
  for (const item of document.querySelectorAll(".toast")) item.remove();
}

/** The message to show for any failure: the server's own words, or a plain fallback. */
export const errorMessage = (error: unknown): string => (error instanceof ApiError ? error.message : error instanceof Error && error.name === "NotAllowedError" ? "The passkey request was cancelled." : "Something went wrong. Try again.");

/**
 * Opens a dialog over the page. Once the person is signed out it is cancelled instead: a request that
 * was still under way must not put something from the admin over the sign-in screen.
 */
export function showDialog(dialog: HTMLDialogElement): void {
  document.body.appendChild(dialog);
  if (session.me) dialog.showModal();
  else dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
}

/** Asks the user to confirm a step. Resolves true when they choose the confirm button. */
export function confirmDialog(options: { title: string; text: Child; confirm: string; danger?: boolean; roomy?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const titleId = uid("dialog");
    const dialog = h("dialog", { class: ["dialog", options.roomy && "dialog-roomy"], "aria-labelledby": titleId });
    const close = (answer: boolean) => {
      dialog.close();
      dialog.remove();
      resolve(answer);
    };
    dialog.append(
      h(
        "div",
        { class: "dialog-body" },
        h("h2", { class: "dialog-title", id: titleId }, options.title),
        h("div", { class: "dialog-text" }, options.text),
        h("div", { class: "dialog-actions" }, button("Cancel", () => close(false), { kind: "btn2" }), button(options.confirm, () => close(true), { kind: options.danger ? "btn-danger" : "btn" })),
      ),
    );
    dialog.addEventListener("cancel", () => close(false));
    showDialog(dialog);
  });
}

/**
 * Shows that a button's action is under way: the button is disabled, so a second press does nothing,
 * and marked busy for screen readers. "saving" turns a primary button the accent orange (Save and
 * other actions run through busy); "spinner" draws a spinner in it, for sign-in steps that wait on
 * the network or a passkey prompt.
 */
export function setBusy(control: HTMLButtonElement, on: boolean, look: "saving" | "spinner"): void {
  control.disabled = on;
  if (on) {
    control.setAttribute("aria-busy", "true");
    control.dataset.busy = look;
  } else {
    control.removeAttribute("aria-busy");
    delete control.dataset.busy;
  }
}

/** Runs an action from a button: shows it busy meanwhile and shows any error as a toast. */
export async function busy<T>(control: HTMLButtonElement | null, action: () => Promise<T>): Promise<T | undefined> {
  if (control) setBusy(control, true, "saving");
  try {
    return await action();
  } catch (error) {
    toast(errorMessage(error), "error");
    return undefined;
  } finally {
    if (control) setBusy(control, false, "saving");
  }
}

/** Shows an error in its place on the screen, or as a message once the person has left that screen. */
export function showProblem(holder: HTMLElement, error: unknown): void {
  if (holder.isConnected) holder.replaceChildren(notice(errorMessage(error), "danger", "warning"));
  else toast(errorMessage(error), "error");
}

/**
 * Marks the field an API error names, so the message sits next to it. False when there is no such field, or
 * when it left the page with its screen: the caller then shows the message.
 */
export function showFieldError(form: HTMLElement, error: unknown, fields: Record<string, HTMLElement>): boolean {
  if (!(error instanceof ApiError) || !error.field || !fields[error.field]) return false;
  const input = fields[error.field]!;
  if (!input.isConnected) return false;
  for (const old of form.querySelectorAll(".field-error")) old.remove();
  input.setAttribute("aria-invalid", "true");
  input.insertAdjacentElement("afterend", h("span", { class: "field-error", role: "alert" }, error.message));
  input.focus();
  return true;
}
