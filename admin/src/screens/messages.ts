// Messages (Messages mockup), for owners and editors: the contact-form inbox with Spam and Archived
// beside it, a list of messages and a reading pane. The folder, search, page and open message live
// in the address, so Back, reload and shared links land on the same view.
//
// Deferred: the Comments folder in the mockup belongs to the comments milestone; until then the
// folders are Inbox, Spam and Archived.

import { api, query } from "../api";
import { messageLink } from "../components/messages-list";
import { type Message, type MessageStatus, readTime } from "../components/messages-format";
import { type Folder, reader, type ReaderActions } from "../components/messages-reader";
import { busy, chips, confirmDialog, emptyState, errorMessage, notice, pageHead, skeleton, toast } from "../components/ui";
import { h, replace } from "../dom";
import { href, type Screen } from "../router";
import { can } from "../session";
import { refreshRail } from "../shell";

interface MessagePage {
  messages: Message[];
  page: number;
  pageSize: number;
  counts: Partial<Record<MessageStatus, number>>;
}

interface ViewState {
  folder: Folder;
  q: string;
  page: number;
  open: string | null;
}

const FOLDERS: { key: Folder; label: string; status?: MessageStatus }[] = [
  { key: "inbox", label: "Inbox" },
  { key: "spam", label: "Spam", status: "spam" },
  { key: "archived", label: "Archived", status: "archived" },
];

const SEARCH_DELAY_MS = 300;
const SKELETON_ROWS = 5;

const EMPTY_TEXT: Record<Folder, [string, string]> = {
  inbox: ["No messages", "Messages sent through your contact form appear here."],
  spam: ["No spam", "Messages the spam check holds back appear here."],
  archived: ["Nothing archived", "Messages you archive move here."],
};

function stateFrom(params: URLSearchParams): ViewState {
  const folder = FOLDERS.find((item) => item.key === params.get("folder"))?.key ?? "inbox";
  return { folder, q: params.get("q") ?? "", page: Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1), open: params.get("open") };
}

/** The admin path for a view; page 1 and the inbox are left out to keep addresses short. */
const addressFor = (state: Partial<ViewState>): string => `/messages${query({ folder: state.folder === "inbox" ? undefined : state.folder, q: state.q, page: state.page && state.page > 1 ? state.page : undefined, open: state.open })}`;

const folderCount = (folder: Folder, counts: MessagePage["counts"]): number => (folder === "inbox" ? (counts.new ?? 0) + (counts.read ?? 0) : (counts[folder] ?? 0));

function loading(): HTMLElement {
  return h(
    "div",
    { class: "msg-columns", "aria-hidden": "true" },
    h("div", { class: "msg-list" }, Array.from({ length: SKELETON_ROWS }, () => h("div", { class: "msg-item" }, h("span", { class: "msg-item-text" }, skeleton("60%"), skeleton("90%"))))),
    h("div", { class: ["panel", "msg-reader"] }, skeleton("50%", 22), skeleton("70%"), skeleton("100%", 80)),
  );
}

function render(params: URLSearchParams): HTMLElement {
  const state = stateFrom(params);
  const folder = FOLDERS.find((item) => item.key === state.folder)!;
  const chipsHolder = h("div");
  const content = h("div", {}, loading());
  const status = h("p", { class: "vh", role: "status" }, "Loading messages");
  let data: MessagePage | null = null;

  const setAddress = (push: boolean) => (push ? history.pushState : history.replaceState).call(history, null, "", href(addressFor(state)));

  function drawChips(): void {
    const counts = data?.counts ?? {};
    replace(chipsHolder, chips("Message folders", FOLDERS.map((item) => ({ label: item.label, count: data ? folderCount(item.key, counts) : undefined, to: addressFor({ folder: item.key }), current: item.key === state.folder }))));
  }

  async function act(change: () => Promise<unknown>, done: string): Promise<void> {
    const ok = await busy(null, async () => {
      await change();
      return true;
    });
    if (!ok) return;
    toast(done);
    state.open = null;
    setAddress(false);
    await load();
    void refreshRail();
  }

  const actionsFor = (message: Message): ReaderActions => ({
    markSpam: () => act(() => api.put(`/messages/${message.id}`, { status: "spam" }), "Moved to Spam."),
    notSpam: () => act(() => api.put(`/messages/${message.id}`, { status: "read" }), "Moved to the Inbox."),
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
      toast(errorMessage(error), "error");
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
    const message = data?.messages.find((item) => item.id === state.open);
    replace(readerHolder, message ? reader(message, state.folder, actionsFor(message), readTime(message.created_at)) : h("div", { class: ["panel", "msg-reader", "msg-reader-empty"] }, h("p", { class: "muted" }, "Choose a message to read it.")));
  }

  function pager(page: MessagePage): HTMLElement | null {
    const hasOlder = page.messages.length === page.pageSize;
    if (page.page === 1 && !hasOlder) return null;
    return h(
      "nav",
      { class: "pager", "aria-label": "Message pages" },
      h("span", {}, `Page ${page.page}`),
      h("div", { class: "pager-links" }, page.page > 1 ? h("a", { class: "btn2", href: href(addressFor({ ...state, page: page.page - 1, open: null })) }, "Newer") : null, hasOlder ? h("a", { class: "btn2", href: href(addressFor({ ...state, page: page.page + 1, open: null })) }, "Older") : null),
    );
  }

  async function load(): Promise<void> {
    try {
      data = await api.get<MessagePage>(`/messages${query({ status: folder.status, q: state.q, page: state.page })}`);
    } catch (error) {
      replace(content, notice(errorMessage(error), "danger", "warning"));
      status.textContent = "";
      return;
    }
    drawChips();
    status.textContent = "";
    if (data.messages.length === 0) {
      const [title, text] = state.q ? ["No matches", `No ${folder.label.toLowerCase()} messages match “${state.q}”.`] : EMPTY_TEXT[state.folder];
      replace(content, h("div", { class: "panel" }, emptyState(title, text)), pager(data));
      return;
    }
    drawList();
    drawReader();
    replace(content, h("div", { class: "msg-columns" }, listNav, readerHolder), pager(data));
  }

  const search = h("input", { type: "search", class: ["inp", "msg-search"], placeholder: "Search messages", value: state.q, maxlength: 100 });
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = search.value.trim();
      state.page = 1;
      state.open = null;
      setAddress(false);
      void load();
    }, SEARCH_DELAY_MS);
  });

  drawChips();
  void load();
  return h(
    "div",
    { class: "panels" },
    pageHead("Messages"),
    h("div", { class: "toolbar" }, chipsHolder, h("label", { class: "msg-search-label" }, h("span", { class: "vh" }, "Search messages"), search)),
    content,
    status,
    h("p", { class: "msg-footnote" }, "Messages come from the contact form. Reply by email opens your own mail app, so replies come from you, not from the site. Messages in another language show the translation first, with the original one click away (Show original)."),
  );
}

const screen: Screen = {
  rail: "messages",
  render(context) {
    if (!can("messages")) return h("div", { class: "panels" }, pageHead("Messages"), h("div", { class: "panel" }, emptyState("Owners and editors only", "Ask an owner or editor about messages from the contact form.")));
    return render(context.query);
  },
};

export default screen;
