// The Add menu item dialog: link to the home page, a section, a published page or post, or any
// other address. It floats over the blurred page, like every admin dialog.

import { api, query } from "../api";
import { h, uid } from "../dom";
import { screenGuard } from "../router";
import { button, showDialog, textField } from "./ui";

const CUSTOM = "custom";
const LABEL_MAX = 60;
const URL_MAX = 500;

interface EntrySummary {
  title: string;
  live_path: string | null;
}

interface Choice {
  label: string;
  url: string;
}

async function publishedEntries(type: "page" | "post"): Promise<Choice[]> {
  const { entries } = await api.get<{ entries: EntrySummary[] }>(`/entries${query({ type, status: "published" })}`);
  return entries.filter((entry) => entry.live_path).map((entry) => ({ label: entry.title || "Untitled", url: entry.live_path! }));
}

const optionGroup = (label: string, choices: Choice[]) => (choices.length ? h("optgroup", { label }, choices.map((choice) => h("option", { value: choice.url, "data-label": choice.label }, `${choice.label} (${choice.url})`))) : null);

/**
 * Resolves the new item, or null when the dialog is cancelled, or `mayOpen` says no once the pages and posts were read.
 * With `label` it chooses another page for the item called that.
 */
export async function openMenuPicker(sections: { name: string; path: string }[], mayOpen: () => boolean, label?: string): Promise<Choice | null> {
  const stillHere = screenGuard();
  const [pages, posts] = await Promise.all([publishedEntries("page").catch(() => null), publishedEntries("post").catch(() => null)]);
  if (!stillHere() || !mayOpen()) return null;
  return new Promise((resolve) => {
    const titleId = uid("dialog");
    const selectId = uid("select");
    const select = h(
      "select",
      { id: selectId, class: "inp" },
      optionGroup("Site", [{ label: "Home", url: "/" }, ...sections.map((section) => ({ label: section.name, url: section.path }))]),
      optionGroup("Pages", pages ?? []),
      optionGroup("Recent posts", posts ?? []),
      h("option", { value: CUSTOM }, "Another address…"),
    );
    const labelField = textField("Label", label ?? "", { max: LABEL_MAX, required: true });
    const address = textField("Address", "", { max: URL_MAX, placeholder: "/now or https://example.com", hint: "A path on this site, or a full address." });
    const error = h("p", { class: "field-error", role: "alert", hidden: true });
    let labelEdited = label !== undefined;
    labelField.input.addEventListener("input", () => (labelEdited = true));

    const sync = () => {
      const custom = select.value === CUSTOM;
      address.element.hidden = !custom;
      if (!labelEdited) labelField.input.value = custom ? "" : (select.selectedOptions[0]?.dataset.label ?? "");
    };
    select.addEventListener("change", sync);

    const dialog = h("dialog", { class: "dialog", "aria-labelledby": titleId });
    const close = (result: Choice | null) => {
      dialog.close();
      dialog.remove();
      resolve(result);
    };
    const form = h(
      "form",
      {
        class: "dialog-body",
        onsubmit: (event: SubmitEvent) => {
          event.preventDefault();
          const url = select.value === CUSTOM ? address.input.value.trim() : select.value;
          const text = labelField.input.value.trim();
          const problem = !text ? "Give the item a label." : !url ? "Enter the address the item links to." : null;
          error.hidden = !problem;
          error.textContent = problem ?? "";
          if (!problem) close({ label: text, url });
        },
      },
      h("h2", { class: "dialog-title", id: titleId }, label === undefined ? "Add menu item" : "Choose another page"),
      h("div", { class: "fld" }, h("label", { for: selectId }, "Link to"), select),
      labelField.element,
      address.element,
      pages && posts ? null : h("p", { class: "hint" }, "Pages and posts could not be loaded. Sections and other addresses still work."),
      error,
      h("div", { class: "dialog-actions" }, button("Cancel", () => close(null), { kind: "btn2" }), button(label === undefined ? "Add item" : "Change link", () => undefined, { type: "submit" })),
    );
    dialog.append(form);
    dialog.addEventListener("cancel", () => close(null));
    sync();
    showDialog(dialog);
    select.focus();
  });
}
