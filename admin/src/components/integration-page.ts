// The frame every integration page shares (IntegrationClaude, IntegrationAkismet, IntegrationManage
// and the other detail mockups): "← Integrations", the title with Cancel and Save changes, grouped
// panels, and Remove integration at the bottom.

import { confirmBeforeEditing } from "./reauth";
import { api } from "../api";
import { type Child, h, uid } from "../dom";
import { href, screenGuard } from "../router";
import type { IntegrationsData } from "./integrations-types";
import { controlRow, group, loadingAfterDelay, twoColumns, groupsSkeleton, whileLocked } from "./settings-rows";
import { withRecentSignIn } from "./reauth";
import { button, confirmDialog, emptyState, errorMessage, notice, pageHead } from "./ui";

/**
 * Every integrations change needs a sign-in in the last 10 minutes, as on the server, so each one
 * runs through the "Confirm it's you" step. Resolves false when the person cancels it. One at a time: an
 * integration page, or the `form` given elsewhere, takes no input meanwhile, as a save that ends after a removal would
 * bring the integration back. `stillHere` is for a later step of one save (withRecentSignIn).
 */
export async function integrationsChange(action: () => Promise<unknown>, form?: HTMLElement, stillHere?: () => boolean): Promise<boolean> {
  const change = () => withRecentSignIn(action, "Changing integrations", stillHere);
  const page = openPage?.form.isConnected && (!form || openPage.form.contains(form)) ? openPage : null;
  const parts = page ? [...page.form.querySelectorAll<HTMLElement>(".set-group, .int-remove"), ...(page.saveButton ? [page.saveButton] : [])] : (form ?? []);
  return (await whileLocked(parts, change)) !== null;
}

/** The integration page drawn last. */
let openPage: { form: HTMLElement; saveButton: HTMLButtonElement | null } | null = null;

export const backToIntegrations = (hash = ""): HTMLElement => h("a", { class: "int-back", href: href(`/integrations${hash}`) }, "← Integrations");

export interface PageParts {
  title: string;
  /** Saves the page; the header's Save changes button runs it. Pages without changes leave it out. */
  save?: (saveButton: HTMLButtonElement) => Promise<void>;
  main: Child[];
  aside?: Child[];
}

/** The page: back link, header with Cancel and Save changes, then the columns, inside a form so Enter saves. */
export function integrationPage(parts: PageParts): HTMLElement {
  const saveButton: HTMLButtonElement | null = parts.save ? button("Save changes", () => undefined, { type: "submit" }) : null;
  const actions = saveButton ? [h("a", { class: "btn2", href: href("/integrations") }, "Cancel"), saveButton] : [];
  const form = h(
    "form",
    {
      class: "int-stack",
      onsubmit: (event: SubmitEvent) => {
        event.preventDefault();
        if (saveButton && parts.save && !saveButton.disabled) void parts.save(saveButton);
      },
    },
    backToIntegrations(),
    pageHead(parts.title, { actions }),
    twoColumns(parts.main, parts.aside ?? []),
  );
  openPage = { form, saveButton };
  return form;
}

/**
 * Loads GET /integrations and draws the page from it. Only owners reach these pages; the server
 * answers everyone else 403, which shows as the error.
 */
export function loadIntegrationPage(title: string, build: (data: IntegrationsData) => HTMLElement): HTMLElement {
  const holder = h("div", { class: "int-stack" });
  const stillHere = screenGuard();
  const stopLoading = loadingAfterDelay(holder, `Loading ${title}`, () => h("div", { class: "int-stack" }, groupsSkeleton()));
  api
    .get<IntegrationsData>("/integrations")
    .then((data) => {
      stopLoading();
      // Built after its screen was left, it would take the place of the page that is open (openPage).
      if (!stillHere()) return;
      holder.replaceChildren(build(data));
      // Every save here needs a recent sign-in, so it is asked for now, before anything is typed.
      void confirmBeforeEditing(holder, "Changing integrations", "/integrations");
    })
    .catch((error: unknown) => {
      stopLoading();
      holder.replaceChildren(backToIntegrations(), pageHead(title), notice(errorMessage(error), "danger", "warning"));
    });
  return holder;
}

export const ownersOnly = (title: string): HTMLElement =>
  h("div", { class: "int-stack" }, backToIntegrations(), pageHead(title), h("section", { class: "panel" }, emptyState("Only owners manage integrations", "Ask an owner if something here needs to change.")));

export const notFoundPage = (title: string): HTMLElement =>
  h("div", { class: "int-stack" }, backToIntegrations(), pageHead(title), h("section", { class: "panel" }, emptyState("No such integration", "Go back to Integrations and choose one there.")));

export interface Option {
  value: string;
  label: string;
  hint: string;
}

/** A card of radio rows with a line under each label (the Use and Where it shows groups). */
export function optionGroup(title: string, options: Option[], value: string, note?: Child): { element: HTMLElement; value: () => string; inputs: HTMLInputElement[] } {
  const headingId = uid("opt");
  const name = uid("opt");
  const inputs = options.map((option) => h("input", { type: "radio", class: "int-opt-input", name, value: option.value, checked: option.value === value }));
  const element = h(
    "section",
    { class: "set-group", "aria-labelledby": headingId },
    h("h2", { class: "set-group-title", id: headingId }, title),
    h(
      "div",
      { class: "set-card", role: "radiogroup", "aria-labelledby": headingId },
      options.map((option, index) => h("label", { class: "int-opt" }, inputs[index], h("span", { class: "set-label" }, option.label, h("span", { class: "set-hint" }, option.hint)))),
    ),
    note ? h("p", { class: "set-note" }, note) : null,
  );
  return { element, inputs, value: () => inputs.find((input) => input.checked)?.value ?? value };
}

/** Remove integration with its explanation; asks first, as removing deletes what was saved. */
export function removeSection(note: string, confirmTitle: string, remove: () => Promise<void>): HTMLElement {
  const control: HTMLButtonElement = h(
    "button",
    {
      type: "button",
      class: ["set-row-btn", "set-row-btn-danger"],
      onclick: () =>
        void (async () => {
          if (!(await confirmDialog({ title: confirmTitle, text: note, confirm: "Remove", danger: true }))) return;
          control.disabled = true;
          await remove().finally(() => (control.disabled = false));
        })(),
    },
    "Remove integration",
  );
  return h("section", { class: "int-remove" }, control, h("p", { class: "int-remove-note" }, note));
}

/** The line beside Test connection or Check key, coloured by the answer. */
export function statusLine(initial: string): { element: HTMLElement; show: (text: string, kind: "ok" | "bad" | "plain") => void } {
  const element = h("span", { class: "int-status", role: "status" }, initial);
  return {
    element,
    show: (text, kind) => {
      element.textContent = text;
      element.classList.toggle("int-status-ok", kind === "ok");
      element.classList.toggle("int-status-bad", kind === "bad");
    },
  };
}

/** A group with a test button and its status line under the card. */
export function groupWithCheck(title: string, rows: Child[], check: HTMLElement, status: HTMLElement, note?: Child): HTMLElement {
  const section = group(title, rows);
  if (note) section.append(h("p", { class: "set-note" }, note));
  section.append(h("div", { class: "int-check" }, check, status));
  return section;
}

const SAVED_KEY_DOTS = 16;

/** A password input for a write-only key. It never holds the saved key: the dots are a placeholder, so saving never sends them. */
export function keyInput(hasKey: boolean, emptyPlaceholder: string, dots = SAVED_KEY_DOTS): HTMLInputElement {
  return h("input", {
    type: "password",
    class: ["inp", "set-input", hasKey && "int-key-saved"],
    autocomplete: "off",
    spellcheck: "false",
    maxlength: 500,
    placeholder: hasKey ? "•".repeat(dots) : emptyPlaceholder,
  });
}

/** The row of a key input. The dots say nothing to a screen reader, so the hint says there that a key is saved. */
export function keyRow(hint: string, input: HTMLInputElement, hasKey: boolean): HTMLElement {
  const row = controlRow("API key", hint, input);
  if (hasKey) row.querySelector(".set-hint")?.append(h("span", { class: "vh" }, ". A key is saved; paste a new one to replace it"));
  return row;
}
