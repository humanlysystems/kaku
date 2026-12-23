// The reading pane of the Messages mockup: the subject, who wrote, when, the actions for the folder it sits in,
// the translation with the original one click away, and the spam check's verdict.

import { h, uid } from "../dom";
import { button } from "./ui";
import { clockDayTime } from "./format";
import { providerLabel } from "./integrations-types";
import { languageName, type Message, paragraphs, replyAddress, spamScore, subjectAndText } from "./messages-format";

/** Every message comes from the contact form on this page (CONTACT_PAGE_PATH in src/render/comments.ts, which only the Worker can load). */
const CONTACT_PAGE_PATH = "/contact";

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
  // The mockup has no Delete in the Inbox: a message is archived or marked as spam first, and deleted there.
  const byFolder: Record<Folder, (HTMLElement | null)[]> = {
    inbox: [small("Mark as spam", actions.markSpam), small("Archive", actions.archive), replyLink],
    spam: [small("Not spam", actions.notSpam), remove],
    archived: [remove, replyLink],
  };
  return h("span", { class: "msg-actions" }, byFolder[folder]);
}

/** Shows the subject and text of the translation, or of the original as the sender wrote it. */
function fillText(heading: HTMLElement, body: HTMLElement, message: Message, original: boolean): void {
  const showOriginal = original || !message.body_translated;
  const { subject, text } = subjectAndText(showOriginal ? message.body : message.body_translated!);
  heading.textContent = subject || "No text";
  body.replaceChildren(...paragraphs(text).map((part) => h("p", {}, part)));
  // The original carries the sender's language for screen readers; translations are made into English.
  const language = showOriginal ? message.language : "en";
  for (const holder of [heading, body]) {
    if (language) holder.setAttribute("lang", language);
    else holder.removeAttribute("lang");
  }
}

function translationBar(message: Message, show: (original: boolean) => void): HTMLElement | null {
  if (!message.body_translated) return null;
  const from = message.language ? ` from ${languageName(message.language)}` : "";
  const by = message.translated_by ? ` by ${providerLabel(message.translated_by)}` : "";
  const toggle = h("button", { type: "button", class: ["btn2", "msg-toggle"], "aria-pressed": "false" }, "Show original");
  toggle.addEventListener("click", () => {
    const original = toggle.getAttribute("aria-pressed") !== "true";
    toggle.setAttribute("aria-pressed", String(original));
    show(original);
  });
  return h("div", { class: "msg-translation" }, h("span", {}, `Translated${from}${by}. The subject is translated too.`), toggle);
}

function verdicts(message: Message): HTMLElement {
  const pills: HTMLElement[] = [];
  if (message.spam_score !== null) {
    const held = message.status === "spam";
    pills.push(h("span", { class: ["pill", held ? "pill-danger" : "pill-ok", "msg-pill"] }, `Spam score ${spamScore(message.spam_score)} · ${held ? "held as spam" : "not spam"}`));
  } else if (message.status === "spam") {
    pills.push(h("span", { class: ["pill", "pill-danger", "msg-pill"] }, "Marked as spam"));
  }
  // The contact form refuses a message that fails Turnstile, so every stored one passed.
  pills.push(h("span", { class: ["pill", "pill-muted", "msg-pill"] }, "Turnstile passed"));
  if (message.body_translated && message.language) pills.push(h("span", { class: ["pill", "pill-muted", "msg-pill"] }, `Original in ${languageName(message.language)}`));
  return h("footer", { class: "msg-verdicts" }, pills);
}

export function reader(message: Message, folder: Folder, actions: ReaderActions): HTMLElement {
  const titleId = uid("msg");
  const heading = h("h2", { id: titleId, class: "msg-subject" });
  const text = h("div", { class: "msg-body" });
  const show = (original: boolean) => fillText(heading, text, message, original);
  show(false);
  return h(
    "article",
    { class: ["panel", "msg-reader"], "aria-labelledby": titleId },
    h("header", { class: "msg-reader-head" }, h("span", { class: "msg-reader-title" }, heading, h("span", { class: "msg-sender" }, [message.name || "No name", message.email, clockDayTime(message.created_at), `from ${CONTACT_PAGE_PATH}`].join(" · "))), actionButtons(message, folder, actions)),
    translationBar(message, show),
    text,
    verdicts(message),
  );
}
