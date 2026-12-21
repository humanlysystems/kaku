// Erase a person's data (Comments mockup), for owners: find what is stored for an email address,
// then erase those comments, contact messages and the address after a confirmation that says it
// cannot be undone.

import { api } from "../api";
import { h, uid } from "../dom";
import { busy, button, confirmDialog, toast } from "./ui";

interface Found {
  comments: number;
  messages: number;
}

const EMAIL_MAX = 254;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function eraseSection(onErased: () => void): HTMLElement {
  const headingId = uid("erase");
  const fieldId = uid("erase");
  const input = h("input", { id: fieldId, type: "email", class: "inp", autocomplete: "off", maxlength: EMAIL_MAX, spellcheck: "false" });
  const result = h("div", { class: "cm-erase-result", role: "status", hidden: true });

  function showFound(email: string, found: Found): void {
    const items = found.comments + found.messages;
    result.hidden = false;
    if (items === 0) {
      result.replaceChildren(h("span", {}, `${email}: no comments or contact messages.`));
      return;
    }
    const erase: HTMLButtonElement = button(
      `Erase ${plural(items, "item", "items")} and the address`,
      () =>
        void (async () => {
          const confirmed = await confirmDialog({
            title: `Erase everything from ${email}?`,
            text: `${plural(found.comments, "comment", "comments")} and ${plural(found.messages, "contact message", "contact messages")} are deleted, with the address. This can’t be undone.`,
            confirm: "Erase",
            danger: true,
          });
          if (!confirmed) return;
          const done = await busy(erase, async () => {
            await api.post("/erase", { email });
            return true;
          });
          if (!done) return;
          toast(`Erased the data from ${email}.`);
          input.value = "";
          result.hidden = true;
          result.replaceChildren();
          onErased();
        })(),
      { kind: "btn2", extraClass: "msg-button msg-delete cm-erase-button" },
    );
    result.replaceChildren(h("span", {}, `${email}: ${plural(found.comments, "comment", "comments")}, ${plural(found.messages, "contact message", "contact messages")}`), erase);
  }

  const find: HTMLButtonElement = button(
    "Find",
    () => {
      const email = input.value.trim();
      if (!email || !input.checkValidity()) {
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      input.removeAttribute("aria-invalid");
      void busy(find, async () => showFound(email, await api.get<Found>(`/erase?email=${encodeURIComponent(email)}`)));
    },
    { kind: "btn2", extraClass: "msg-button cm-erase-button" },
  );
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    find.click();
  });

  return h(
    "section",
    { class: "cm-erase", "aria-labelledby": headingId },
    h("h2", { class: "cm-aside-title", id: headingId }, "Erase a person’s data"),
    h("label", { class: "cm-erase-label", for: fieldId }, "Their email address"),
    input,
    find,
    result,
    h("span", { class: "cm-aside-note" }, "This can’t be undone. Replies from others stay, marked as replying to a deleted comment."),
  );
}
