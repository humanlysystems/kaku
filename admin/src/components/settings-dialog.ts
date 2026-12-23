// A dialog card holding a few fields, for adding or editing a home page block or a section. It
// floats over the page with no dimmed backdrop, like every admin dialog.

import { type Child, h, uid } from "../dom";
import { button, showDialog } from "./ui";

/**
 * Shows `body` with Cancel and a confirm button. `check` runs before closing and may return a
 * message to keep the dialog open, such as a missing name. `extraClass` sizes the card where a
 * mockup draws it differently. Resolves true on confirm.
 */
export function formDialog(title: string, body: Child[], confirm: string, check: () => string | null = () => null, extraClass?: string): Promise<boolean> {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  return new Promise((resolve) => {
    const titleId = uid("dialog");
    const problem = h("p", { class: "field-error", role: "alert" });
    problem.hidden = true;
    const dialog = h("dialog", { class: ["dialog", extraClass], "aria-labelledby": titleId });
    const close = (answer: boolean) => {
      dialog.close();
      dialog.remove();
      returnFocus?.focus();
      resolve(answer);
    };
    const form = h(
      "form",
      {
        class: "dialog-body",
        onsubmit: (event: SubmitEvent) => {
          event.preventDefault();
          const message = check();
          problem.hidden = !message;
          problem.textContent = message ?? "";
          if (!message) close(true);
        },
      },
      h("h2", { class: "dialog-title", id: titleId }, title),
      body,
      problem,
      h("div", { class: "dialog-actions" }, button("Cancel", () => close(false), { kind: "btn2" }), button(confirm, () => undefined, { type: "submit" })),
    );
    dialog.append(form);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close(false);
    });
    showDialog(dialog);
  });
}
