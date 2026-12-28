// Messages (Messages and Comments mockups), for owners and editors: the contact-form inbox, the
// comments waiting for approval, Spam and Archived. Messages show as a list and a reading pane;
// comments as cards with their actions. The folder, search, page and open message live in the
// address, so Back, reload and shared links land on the same view.

import { api, ApiError, query } from "../api";
import { type AdminComment, cardsInUse, commentCard, type CommentPage, type CommentStatus, howCommentsAreChecked } from "../components/messages-comments";
import { itemActions } from "../components/item-actions";
import { eraseSection } from "../components/messages-erase";
import { messageLink } from "../components/messages-list";
import type { Message, MessageStatus } from "../components/messages-format";
import { type Folder as MessageFolder, reader, type ReaderActions } from "../components/messages-reader";
import { chips, confirmDialog, emptyState, errorMessage, notice, pageHead, skeleton, toast } from "../components/ui";
import { newestLoad } from "../components/lists-loading";
import { afterTypingPause } from "../components/lists-search";
import { h, replace } from "../dom";
import { href, pushAddress, replaceAddress, screenGuard, type Screen } from "../router";
import { can } from "../session";
import { refreshRail } from "../shell";

interface MessagePage {
  messages: Message[];
  page: number;
  pageSize: number;
  counts: Partial<Record<MessageStatus, number>>;
}

type Folder = MessageFolder | "comments";

interface ViewState {
  folder: Folder;
  q: string;
  page: number;
  open: string | null;
  /** In the Comments folder: the published comments instead of the waiting ones. */
  published: boolean;
}

const FOLDERS: { key: Folder; label: string; status?: MessageStatus }[] = [
  { key: "inbox", label: "Inbox" },
  { key: "comments", label: "Comments" },
  { key: "spam", label: "Spam", status: "spam" },
  { key: "archived", label: "Archived", status: "archived" },
];

const NO_COMMENT_COUNTS: CommentPage["counts"] = { waiting: 0, approved: 0, spam: 0 };

const SKELETON_ROWS = 5;

const EMPTY_TEXT: Record<Folder, [string, string]> = {
  inbox: ["No messages", "Messages sent through your contact form appear here."],
  comments: ["No comments waiting", "New comments that wait for approval appear here."],
  spam: ["No spam", "Messages the spam check holds back appear here."],
  archived: ["Nothing archived", "Messages you archive move here."],
};

function stateFrom(params: URLSearchParams): ViewState {
  const folder = FOLDERS.find((item) => item.key === params.get("folder"))?.key ?? "inbox";
  return { folder, q: params.get("q") ?? "", page: Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1), open: params.get("open"), published: folder === "comments" && params.get("show") === "published" };
}

/** The admin path for a view; page 1 and the inbox are left out to keep addresses short. */
const addressFor = (state: Partial<ViewState>): string =>
  `/messages${query({ folder: state.folder === "inbox" ? undefined : state.folder, show: state.published ? "published" : undefined, q: state.q, page: state.page && state.page > 1 ? state.page : undefined, open: state.open })}`;

/** Each chip's number: new and read messages, waiting comments, and spam of both kinds. */
function folderCount(folder: Folder, counts: MessagePage["counts"], comments: CommentPage["counts"]): number {
  if (folder === "inbox") return (counts.new ?? 0) + (counts.read ?? 0);
  if (folder === "comments") return comments.waiting;
  if (folder === "spam") return (counts.spam ?? 0) + comments.spam;
  return counts[folder] ?? 0;
}

function loading(): HTMLElement {
  return h(
    "div",
    { class: ["msg-columns", "late"], "aria-hidden": "true" },
    h("div", { class: "msg-list" }, Array.from({ length: SKELETON_ROWS }, () => h("div", { class: "msg-item" }, h("span", { class: "msg-item-text" }, skeleton("60%"), skeleton("90%"))))),
    h("div", { class: ["panel", "msg-reader"] }, skeleton("50%", 22), skeleton("70%"), skeleton("100%", 80)),
  );
}

/** Grey comment cards in the layout of the Comments folder. */
const commentsLoading = (): HTMLElement =>
  h("div", { class: ["cm-columns", "late"], "aria-hidden": "true" }, h("div", { class: "cm-list" }, Array.from({ length: SKELETON_ROWS - 2 }, () => h("div", { class: "cm-card" }, skeleton("50%"), skeleton("100%", 40), skeleton("40%", 28)))));

function render(params: URLSearchParams): HTMLElement {
  const state = stateFrom(params);
  const folder = FOLDERS.find((item) => item.key === state.folder)!;
  const chipsHolder = h("div");
  const content = h("div", {}, state.folder === "comments" ? commentsLoading() : loading());
  const status = h("p", { class: "vh", role: "status" }, state.folder === "comments" ? "Loading comments" : "Loading messages");
  let data: MessagePage | null = null;
  let commentCounts: CommentPage["counts"] | null = null;
  const inOrder = newestLoad();

  const setAddress = (push: boolean) => (push ? pushAddress : replaceAddress)(href(addressFor(state)));

  function drawChips(): void {
    const counts = data?.counts ?? {};
    const known = Boolean(data && commentCounts);
    replace(chipsHolder, chips("Message folders", FOLDERS.map((item) => ({ label: item.label, count: known ? folderCount(item.key, counts, commentCounts ?? NO_COMMENT_COUNTS) : undefined, to: addressFor({ folder: item.key }), current: item.key === state.folder })), "chips-folders"));
  }

  type Act = (change: () => Promise<unknown>, done: string) => Promise<void>;
  const actOn = (message: Message, area: HTMLElement): Act => {
    const run = itemActions(`message/${message.id}`, area, () => load());
    return async (change, done) => {
      const stillHere = screenGuard();
      await run(null, async () => {
        await change();
        toast(done);
        void refreshRail();
        // The address belongs to another screen by now when the person has moved on.
        if (!stillHere()) return;
        // Another message may be open by now, and stays.
        if (state.open === message.id) {
          state.open = null;
          setAddress(false);
        }
        await load();
      });
    };
  };

  const actionsFor = (message: Message, act: Act): ReaderActions => ({
    // Spam and Not spam have their own routes, so the server can report them to Akismet.
    markSpam: () => act(() => api.post(`/messages/${message.id}/spam`), "Moved to Spam."),
    notSpam: () => act(() => api.post(`/messages/${message.id}/not-spam`), "Moved to the Inbox."),
    archive: () => act(() => api.put(`/messages/${message.id}`, { status: "archived" }), "Archived."),
    remove: async () => {
      const confirmed = await confirmDialog({ title: "Delete this message?", text: `The message from ${message.name || message.email} is deleted for good and cannot be brought back.`, confirm: "Delete", danger: true });
      if (confirmed) await act(() => api.delete(`/messages/${message.id}`), "Message deleted.");
    },
  });

  /** Opening a new message marks it read, as an email app does. */
  async function markRead(message: Message): Promise<void> {
    if (message.status !== "new" || !data) return;
    message.status = "read";
    data.counts.new = Math.max(0, (data.counts.new ?? 0) - 1);
    data.counts.read = (data.counts.read ?? 0) + 1;
    drawList();
    try {
      await api.put(`/messages/${message.id}`, { status: "read" });
      void refreshRail();
    } catch (error) {
      // Deleted meanwhile: there is nothing left to mark.
      if (!(error instanceof ApiError && error.status === 404)) toast(errorMessage(error), "error");
    }
  }

  function open(message: Message, event: MouseEvent): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    state.open = message.id;
    setAddress(true);
    drawList();
    drawReader();
    void markRead(message);
  }

  const listNav = h("nav", { class: "msg-list", "aria-label": `${folder.label} messages` });
  const readerHolder = h("div", { class: "msg-reader-holder" });

  function drawList(): void {
    if (!data) return;
    // Redrawing replaces the links, so focus goes back to the one the person was on.
    const focusedId = document.activeElement?.closest("[data-id]")?.getAttribute("data-id");
    replace(listNav, data.messages.map((message) => messageLink(message, href(addressFor({ ...state, open: message.id })), message.id === state.open, (event) => open(message, event))));
    if (focusedId) listNav.querySelector<HTMLElement>(`[data-id="${CSS.escape(focusedId)}"]`)?.focus();
  }

  function drawReader(): void {
    // The reading pane belongs to the message folders only; Comments draws cards instead.
    if (state.folder === "comments") return;
    const messageFolder: MessageFolder = state.folder;
    const message = data?.messages.find((item) => item.id === state.open);
    let act: Act = async () => undefined;
    const pane = message ? reader(message, messageFolder, actionsFor(message, (change, done) => act(change, done))) : null;
    if (message && pane) act = actOn(message, pane.querySelector<HTMLElement>(".msg-actions")!);
    replace(readerHolder, pane ?? h("div", { class: ["panel", "msg-reader", "msg-reader-empty"] }, h("p", { class: "muted" }, "Choose a message to read it.")));
  }

  /** In Spam, messages and comments page together, so Older shows while either list has more. */
  function pager(page: MessagePage, moreComments = false): HTMLElement | null {
    const hasOlder = page.messages.length === page.pageSize || moreComments;
    if (page.page === 1 && !hasOlder) return null;
    return h(
      "nav",
      { class: "pager", "aria-label": "Message pages" },
      h("span", {}, `Page ${page.page}`),
      h("div", { class: "pager-links" }, page.page > 1 ? h("a", { class: "btn2", href: href(addressFor({ ...state, page: page.page - 1, open: null })) }, "Newer") : null, hasOlder ? h("a", { class: "btn2", href: href(addressFor({ ...state, page: page.page + 1, open: null })) }, "Older") : null),
    );
  }

  /** The comments for this view, or only their counts outside Comments and Spam. Never throws. */
  async function loadComments(): Promise<CommentPage | null> {
    const status: CommentStatus = state.folder === "spam" ? "spam" : state.folder === "comments" && state.published ? "approved" : "waiting";
    // Spam lists comments too, so it searches and pages them with the messages.
    const inFolder = state.folder === "comments" || state.folder === "spam";
    try {
      return await api.get<CommentPage>(`/comments${query({ status, q: inFolder ? state.q : undefined, page: inFolder ? state.page : undefined })}`);
    } catch {
      return null;
    }
  }

  const commentsChanged = (): Promise<void> => {
    void refreshRail();
    return load();
  };

  /** Drawn once: an address typed there, or what was found for it, outlasts the actions on the comments. */
  const erase = can("settings") ? eraseSection(commentsChanged) : null;

  /** "3 waiting · 41 published". The count of the list not shown links to it, so published comments can be replied to or taken down too. */
  function commentsHeading(): HTMLElement {
    const counts = commentCounts ?? NO_COMMENT_COUNTS;
    const part = (text: string, published: boolean) => (state.published === published ? text : h("a", { href: href(addressFor({ folder: "comments", published })) }, text));
    return h("span", { class: "cm-counts" }, part(`${counts.waiting} waiting`, false), " · ", part(`${counts.approved} published`, true));
  }

  function commentsPager(page: CommentPage): HTMLElement | null {
    const hasOlder = page.comments.length === page.pageSize;
    if (page.page === 1 && !hasOlder) return null;
    return h(
      "nav",
      { class: "pager", "aria-label": "Comment pages" },
      h("span", {}, `Page ${page.page}`),
      h("div", { class: "pager-links" }, page.page > 1 ? h("a", { class: "btn2", href: href(addressFor({ ...state, page: page.page - 1 })) }, "Newer") : null, hasOlder ? h("a", { class: "btn2", href: href(addressFor({ ...state, page: page.page + 1 })) }, "Older") : null),
    );
  }

  function drawComments(page: CommentPage | null): void {
    const inUse = cardsInUse(content);
    if (!page && inUse.size) return void toast("Comments could not be loaded. Reload the page to try again.", "error");
    const focused = document.activeElement as HTMLElement | null;
    const cards = page?.comments.map((comment) => inUse.get(comment.id) ?? commentCard(comment, commentsChanged)) ?? [];
    // Someone else may have moved the comment meanwhile. The reply to it can still be sent or copied.
    const moved = [...inUse.values()].filter((card) => !cards.includes(card));
    replace(toolbarEnd, commentCounts ? commentsHeading() : null);
    const label = state.published ? "Published comments" : "Comments waiting for approval";
    const list: HTMLElement = !page
      ? notice("Comments could not be loaded. Reload the page to try again.", "danger", "warning")
      : cards.length || moved.length
        ? h("section", { class: "cm-list", "aria-label": label }, moved, cards, commentsPager(page))
        : h("section", { class: ["panel", "cm-list"], "aria-label": label }, state.published ? emptyState("No published comments", "Comments you approve appear here.") : emptyState(...EMPTY_TEXT.comments), commentsPager(page));
    replace(content, h("div", { class: "cm-columns" }, list, h("aside", { class: "cm-aside" }, howCommentsAreChecked(), erase)));
    // Drawing takes the focus away from a part that stayed.
    if (focused && [erase, ...inUse.values()].some((part) => part?.contains(focused))) focused.focus({ preventScroll: true });
  }

  /** Spam comments sit under spam messages, so one Spam folder holds everything held back. */
  function spamComments(comments: AdminComment[]): HTMLElement | null {
    if (!comments.length) return null;
    const inUse = cardsInUse(content);
    return h("section", { class: "cm-spam", "aria-labelledby": "cm-spam-title" }, h("h2", { class: "cm-spam-title", id: "cm-spam-title" }, "Comments held as spam"), comments.map((comment) => inUse.get(comment.id) ?? commentCard(comment, commentsChanged)));
  }

  const load = (): Promise<void> => inOrder(loadView);

  async function loadView(isNewest: () => boolean): Promise<void> {
    const isComments = state.folder === "comments";
    // In Comments the message list is read only for the folder counts.
    const messagesPath = isComments ? "/messages" : `/messages${query({ status: folder.status, q: state.q, page: state.page })}`;
    const [messages, comments] = await Promise.all([api.get<MessagePage>(messagesPath).catch((error: unknown) => error), loadComments()]);
    if (!isNewest()) return;
    commentCounts = comments?.counts ?? null;
    status.textContent = "";
    if (isComments) {
      data = messages instanceof Error || !messages ? data : (messages as MessagePage);
      drawChips();
      drawComments(comments);
      return;
    }
    if (messages instanceof Error) {
      replace(content, notice(errorMessage(messages), "danger", "warning"));
      return;
    }
    data = messages as MessagePage;
    drawChips();
    const spam = state.folder === "spam" ? spamComments(comments?.comments ?? []) : null;
    const moreComments = state.folder === "spam" && comments !== null && comments.comments.length === comments.pageSize;
    if (data.messages.length === 0) {
      if (spam) return replace(content, spam, pager(data, moreComments));
      const [title, text] = state.q ? ["No matches", `No ${folder.label.toLowerCase()} messages match “${state.q}”.`] : EMPTY_TEXT[state.folder];
      replace(content, h("div", { class: "panel" }, emptyState(title, text)), pager(data, moreComments));
      return;
    }
    drawList();
    drawReader();
    replace(content, h("div", { class: "msg-columns" }, listNav, readerHolder), pager(data, moreComments), spam);
  }

  const search = h("input", { type: "search", class: ["inp", "msg-search"], placeholder: "Search messages", value: state.q, maxlength: 100 });
  const searchNow = () => {
    state.q = search.value.trim();
    state.page = 1;
    state.open = null;
    setAddress(false);
    void load();
  };
  search.addEventListener("input", afterTypingPause(searchNow));
  // The Comments mockup puts the waiting and published counts where the search box sits.
  const toolbarEnd = h("div", { class: "msg-toolbar-end" }, state.folder === "comments" ? null : h("label", { class: "msg-search-label" }, h("span", { class: "vh" }, "Search messages"), search));
  const footnote =
    state.folder === "comments"
      ? null
      : h("p", { class: "msg-footnote" }, "Messages come from the contact form. Reply by email opens your own mail app, so replies come from you, not from the site. When translation is on and an AI model is set up, messages in another language show the translation first, with the original one click away (Show original).");

  drawChips();
  void load();
  return h("div", { class: "panels" }, pageHead("Messages"), h("div", { class: "toolbar" }, chipsHolder, toolbarEnd), content, status, footnote);
}

const screen: Screen = {
  rail: "messages",
  render(context) {
    if (!can("messages")) return h("div", { class: "panels" }, pageHead("Messages"), h("div", { class: "panel" }, emptyState("Owners and editors only", "Ask an owner or editor about messages from the contact form.")));
    return render(context.query);
  },
};

export default screen;
