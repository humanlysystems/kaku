// The reading pane of the Messages mockup: who wrote, when, the actions for the folder it sits in,
// the translation with the original one click away, and the spam check's verdict.

import { h, uid } from "../dom";
import { button } from "./ui";
import { languageName, type Message, paragraphs, replyAddress, spamScore } from "./messages-format";

export type Folder = "inbox" | "spam" | "archived";

export interface ReaderActions {
  markSpam: () => Promise<void>;
  notSpam: () => Promise<void>;
  archive: () => Promise<void>;
  remove: () => Promise<void>;
}

const small = (label: string, action: () => Promise<void>, extraClass = "msg-button") => {
  const control: HTMLButtonElement = button(
    label,
    () => {
      control.disabled = true;
      void action().finally(() => (control.disabled = false));
    },
    { kind: "btn2", extraClass },
  );
  return control;
};

function actionButtons(message: Message, folder: Folder, actions: ReaderActions): HTMLElement {
  const reply = replyAddress(message.email);
  const replyLink = reply ? h("a", { class: ["btn", "msg-button"], href: reply }, "Reply by email") : null;
  const remove = small("Delete", actions.remove, "msg-button msg-delete");
  const byFolder: Record<Folder, (HTMLElement | null)[]> = {
    inbox: [small("Mark as spam", actions.markSpam), small("Archive", actions.archive), remove, replyLink],
    spam: [small("Not spam", actions.notSpam), remove],
    archived: [remove, replyLink],
  };
  return h("span", { class: "msg-actions" }, byFolder[folder]);
}

/** Shows the translation, or the original as the sender wrote it. */
function fillBody(holder: HTMLElement, message: Message, original: boolean): void {
  const showOriginal = original || !message.body_translated;
  holder.replaceChildren(...paragraphs(showOriginal ? message.body : message.body_translated!).map((part) => h("p", {}, part)));
  // The original carries the sender's language for screen readers; translations are made into English.
  if (showOriginal && message.language) holder.setAttribute("lang", message.language);
  else if (showOriginal) holder.removeAttribute("lang");
  else holder.setAttribute("lang", "en");
}

function translationBar(message: Message, bodyElement: HTMLElement): HTMLElement | null {
  if (!message.body_translated) return null;
  const from = message.language ? ` from ${languageName(message.language)}` : "";
  const toggle = h("button", { type: "button", class: ["btn2", "msg-toggle"], "aria-pressed": "false" }, "Show original");
  toggle.addEventListener("click", () => {
    const original = toggle.getAttribute("aria-pressed") !== "true";
    toggle.setAttribute("aria-pressed", String(original));
    fillBody(bodyElement, message, original);
  });
  return h("div", { class: "msg-translation" }, h("span", {}, `Translated${from}.`), toggle);
}

function verdicts(message: Message): HTMLElement | null {
  const pills: HTMLElement[] = [];
  if (message.spam_score !== null) {
    const held = message.status === "spam";
    pills.push(h("span", { class: ["pill", held ? "pill-danger" : "pill-ok", "msg-pill"] }, `Spam score ${spamScore(message.spam_score)} · ${held ? "held as spam" : "not spam"}`));
  } else if (message.status === "spam") {
    pills.push(h("span", { class: ["pill", "pill-danger", "msg-pill"] }, "Marked as spam"));
  }
  if (message.body_translated && message.language) pills.push(h("span", { class: ["pill", "pill-muted", "msg-pill"] }, `Original in ${languageName(message.language)}`));
  return pills.length ? h("footer", { class: "msg-verdicts" }, pills) : null;
}

export function reader(message: Message, folder: Folder, actions: ReaderActions, receivedAt: string): HTMLElement {
  const titleId = uid("msg");
  const text = h("div", { class: "msg-body" });
  fillBody(text, message, false);
  return h(
    "article",
    { class: ["panel", "msg-reader"], "aria-labelledby": titleId },
    h("header", { class: "msg-reader-head" }, h("span", { class: "msg-reader-title" }, h("h2", { id: titleId, class: "msg-subject" }, message.name || "No name"), h("span", { class: "muted" }, `${message.email} · ${receivedAt}`)), actionButtons(message, folder, actions)),
    translationBar(message, text),
    text,
    verdicts(message),
  );
}
