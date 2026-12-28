// Comments in Messages (Comments mockup): a card per comment with who wrote it, when, on which post
// and why it waits, the actions for its folder, and an inline "Reply as <site>" form.

import { api } from "../api";
import { h, uid } from "../dom";
import { href } from "../router";
import { session } from "../session";
import { entryEditPath, entryLinkText, type LinkedEntryType } from "./entry-links";
import { paragraphs } from "./messages-format";
import { itemActions } from "./item-actions";
import { button, confirmDialog, toast, when } from "./ui";

export type CommentStatus = "waiting" | "approved" | "spam";

export interface AdminComment {
  id: string;
  entryId: string;
  /** Null when the entry has been deleted since the comment came in. */
  entryType: LinkedEntryType | null;
  entryTitle: string;
  entryPath: string;
  parentId: string | null;
  name: string;
  email: string;
  body: string;
  status: CommentStatus;
  spamScore: number | null;
  firstFromPerson: boolean;
  createdAt: string;
  byUser: boolean;
}

export interface CommentPage {
  comments: AdminComment[];
  counts: Record<CommentStatus, number>;
  page: number;
  pageSize: number;
}

/** The comment form's own limit, so a reply is never longer than a visitor's comment may be. */
const REPLY_MAX = 5000;

type RunAction = ReturnType<typeof itemActions>;

/**
 * Runs a comment action from its button, then has the folder load again. The card takes no input until the
 * folder is drawn: a reply could be sent twice, or text typed into a form that is about to go.
 */
async function act(run: RunAction, control: HTMLButtonElement, action: () => Promise<unknown>, done: string, onChanged: () => Promise<void>): Promise<void> {
  const card = control.closest<HTMLElement>(".cm-card");
  await run(control, async () => {
    if (card) card.dataset.pending = "";
    try {
      await action();
    } finally {
      delete card?.dataset.pending;
    }
    toast(done);
    // This comment is done with. A reply being written under another one stays (cardsInUse), as does one on a page kept for copying.
    if (!session.keptToCopy) card?.querySelector(".cm-reply")?.remove();
    await onChanged();
  });
}

const small = (label: string, onclick: (control: HTMLButtonElement) => void, kind: "btn" | "btn2" = "btn2", extraClass = "msg-button") => {
  const control: HTMLButtonElement = button(label, () => onclick(control), { kind, extraClass });
  return control;
};

/** From this score up a waiting comment looks like spam, which matters more than being a first comment. */
const DOUBTFUL_SCORE = 0.5;

/** Why a waiting comment waits: a spam check that was not sure, or a first comment. */
function reasonPill(comment: AdminComment): HTMLElement | null {
  if (comment.byUser) return h("span", { class: ["pill", "pill-muted", "msg-pill"] }, "Author");
  if (comment.status !== "waiting") return null;
  if (comment.firstFromPerson && (comment.spamScore ?? 0) < DOUBTFUL_SCORE) return h("span", { class: ["pill", "cm-pill-first", "msg-pill"] }, "First comment from this person");
  if (comment.spamScore !== null) return h("span", { class: ["pill", "pill-warn", "msg-pill"] }, "Held: may be spam");
  return null;
}

/** "Reply as <site>": a waiting comment is approved with the reply, as the reply shows under it. */
function replyForm(comment: AdminComment, replyButton: HTMLButtonElement, run: RunAction, onChanged: () => Promise<void>): HTMLFormElement {
  const fieldId = uid("reply");
  const field = h("textarea", { id: fieldId, class: ["inp", "cm-reply-field"], rows: 3, maxlength: REPLY_MAX, required: true });
  const waiting = comment.status === "waiting";
  const send = small(waiting ? "Approve and reply" : "Reply", () => undefined, "btn");
  send.type = "submit";
  const close = () => {
    form.remove();
    replyButton.setAttribute("aria-expanded", "false");
    replyButton.focus();
  };
  const form: HTMLFormElement = h(
    "form",
    {
      class: "cm-reply",
      onsubmit: (event: SubmitEvent) => {
        event.preventDefault();
        const text = field.value.trim();
        if (!text) return field.focus();
        void act(run, send, () => api.post(`/comments/${comment.id}/reply`, { body: text }), waiting ? "Approved, and your reply is posted." : "Your reply is posted.", onChanged);
      },
    },
    h("label", { class: "cm-reply-label", for: fieldId }, `Reply as ${session.config?.siteTitle ?? "the site"}`),
    field,
    h("div", { class: "msg-actions" }, send, small("Cancel", close)),
    h("span", { class: "hint" }, "Your reply shows under the comment, marked Author."),
  );
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close();
  });
  return form;
}

function actionButtons(comment: AdminComment, card: HTMLElement, run: RunAction, onChanged: () => Promise<void>): HTMLElement {
  const remove = small(
    "Delete",
    (control) =>
      void (async () => {
        // Another comment's action may draw the list again behind the question; this card then stays (cardsInUse).
        card.dataset.pending = "";
        const confirmed = await confirmDialog({
          title: "Delete this comment?",
          text: "It is taken off the post when the page is rebuilt. Replies to it stay, shown as replying to a deleted comment.",
          confirm: "Delete",
          danger: true,
        });
        delete card.dataset.pending;
        if (confirmed) await act(run, control, () => api.delete(`/comments/${comment.id}`), "Comment deleted.", onChanged);
      })(),
    "btn2",
    "msg-button msg-delete",
  );
  if (comment.status === "spam") return h("div", { class: "msg-actions" }, small("Not spam", (control) => void act(run, control, () => api.post(`/comments/${comment.id}/not-spam`), "Approved and moved out of Spam.", onChanged)), remove);

  const reply: HTMLButtonElement = small("Reply", () => {
    const open = card.querySelector(".cm-reply");
    if (open) return open.querySelector("textarea")?.focus();
    const form = replyForm(comment, reply, run, onChanged);
    card.append(form);
    reply.setAttribute("aria-expanded", "true");
    form.querySelector("textarea")?.focus();
  });
  reply.setAttribute("aria-expanded", "false");
  const spam = small("Mark as spam", (control) => void act(run, control, () => api.post(`/comments/${comment.id}/spam`), "Moved to Spam.", onChanged));
  const approve = comment.status === "waiting" ? small("Approve", (control) => void act(run, control, () => api.post(`/comments/${comment.id}/approve`), "Approved. It shows on the post in about a minute.", onChanged), "btn") : null;
  // The site's own replies are not spam and need no reply from the site.
  return h("div", { class: "msg-actions" }, approve, comment.byUser ? null : reply, comment.byUser ? null : spam, remove);
}

/** Opens the entry where the admin edits it: a note in the Notes screen's box, as the dashboard links it. */
function entryLink(comment: AdminComment): HTMLElement {
  const type: LinkedEntryType = comment.entryType ?? "post";
  return h("a", { href: href(entryEditPath(type, comment.entryId)) }, entryLinkText(type, comment.entryTitle));
}

export function commentCard(comment: AdminComment, onChanged: () => Promise<void>): HTMLElement {
  const card = h("article", { class: "cm-card", dataset: { comment: comment.id }, "aria-label": `Comment from ${comment.name || "no name"}` });
  card.append(
    h(
      "header",
      { class: "cm-head" },
      h("span", { class: "cm-meta" }, h("strong", {}, comment.name || "No name"), " · ", when(comment.createdAt), " · on ", entryLink(comment)),
      reasonPill(comment),
    ),
    h("div", { class: "cm-body" }, paragraphs(comment.body).map((part) => h("p", {}, part))),
    actionButtons(comment, card, itemActions(`comment/${comment.id}`, card, onChanged), onChanged),
  );
  return card;
}

/** The cards with a reply being written or an action on its way, by comment. A reload keeps them, so nothing typed is lost and no action starts twice. */
export function cardsInUse(list: HTMLElement): Map<string, HTMLElement> {
  const cards = [...list.querySelectorAll<HTMLElement>(".cm-card")].filter((card) => card.querySelector(".cm-reply") || card.dataset.pending !== undefined);
  return new Map(cards.map((card) => [card.dataset.comment!, card]));
}

/** The note beside the comments: how they are checked, from the Comments mockup. */
export function howCommentsAreChecked(): HTMLElement[] {
  return [
    h("h2", { class: "cm-aside-title" }, "How comments are checked"),
    h(
      "ul",
      { class: "cm-aside-list" },
      h("li", {}, "Turnstile on the form stops most bots before they send."),
      h("li", {}, "A hidden field and a per-visitor limit catch simple scripts."),
      h("li", {}, "When it’s on, the AI spam check scores each comment: spam goes to Spam, doubtful ones wait here."),
      h("li", {}, "Akismet checks them too when it’s on. Both live in Integrations › Spam protection."),
      h("li", {}, "With Hold first comments set to Always, a person’s first comment waits for you; after that, clean comments go straight up."),
    ),
    h("span", { class: "cm-aside-note" }, "An approved comment shows on the post within about a minute, when that page is rebuilt. Mark as spam moves it to Spam and reports it to Akismet when Akismet is on."),
  ];
}
