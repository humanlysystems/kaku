// The post and page editor at /posts/:id and /pages/:id (Editor and LoadingEditor mockups). It runs
// full width without the rail. "new" makes a draft first and replaces the address with its id, so a
// reload or the back button returns to the same draft.

import { api } from "../api";
import type { AiStatus } from "../components/editor-ai";
import { type EditorFeatures, EditorSession } from "../components/editor-session";
import type { EntryResponse, EntryType, PostSection } from "../components/editor-types";
import { supportProvider } from "../components/integrations-types";
import { errorMessage, linkButton, notice, skeleton } from "../components/ui";
import { h, replace } from "../dom";
import { adminPath, navigateFromHere, replaceAddress, type Screen } from "../router";
import { can } from "../session";

let active: EditorSession | null = null;
let created: EntryResponse | undefined;

function sized(width: string, height: number, shape: string): HTMLElement {
  const block = skeleton(width, height);
  block.classList.add(shape);
  return block;
}

/** The LoadingEditor mockup: the bar and the writing column as grey blocks. */
function loadingView(): HTMLElement {
  const lines = ["100%", "96%", "100%", "88%", "100%", "92%", "60%"];
  return h(
    "div",
    { class: "ed-root" },
    h("p", { class: "vh", role: "status" }, "Loading the editor…"),
    h(
      "div",
      { class: "late", "aria-busy": "true", "aria-hidden": "true" },
      h("header", { class: "ed-bar" }, h("span", { class: "ed-bar-side" }, sized("32px", 32, "ed-sk-mark"), sized("160px", 14, "ed-sk-line")), h("span", { class: "ed-bar-side" }, sized("70px", 32, "ed-sk-pill"), sized("130px", 32, "ed-sk-pill"))),
      h("div", { class: ["ed-writing", "ed-article"] }, sized("80%", 40, "ed-sk-title"), sized("70%", 24, "ed-sk-line"), h("div", { class: ["skeleton", "ed-sk-cover"] }), lines.map((width) => sized(width, 14, "ed-sk-line"))),
    ),
  );
}

function failedView(error: unknown, listPath: string): HTMLElement {
  return h("div", { class: ["ed-root", "ed-failed"] }, notice(errorMessage(error), "danger", "warning"), linkButton(listPath === "/pages" ? "Back to pages" : "Back to posts", listPath, { kind: "btn2" }));
}

/** Post sections for the section picker; only owners and editors may read Appearance. */
async function postSections(): Promise<PostSection[]> {
  if (!can("menusTheme")) return [];
  const data = await api.get<{ sections: PostSection[] }>("/appearance").catch(() => ({ sections: [] as PostSection[] }));
  return data.sections.filter((section) => section.type === "post");
}

/** Write with AI and the Support block show only when they are set up; any failure leaves them out. */
async function editorFeatures(): Promise<EditorFeatures> {
  const status = await api.get<AiStatus & { supportProvider: string | null }>("/ai/status").catch(() => null);
  const supportLabel = status?.supportProvider ? (supportProvider(status.supportProvider)?.label ?? null) : null;
  return { ai: status?.configured ? status : null, supportLabel };
}

async function open(holder: HTMLElement, id: string, listPath: string, onSchedule: boolean): Promise<void> {
  try {
    const features = Promise.all([postSections(), editorFeatures()]);
    const initial = created?.entry?.id === id ? created : null;
    // mountScreen also awaits render. A new draft has no pending read to
    // wait on, so mount its controls on the next frame after the route mounts.
    if (initial) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const data = initial ?? await api.get<EntryResponse>(`/entries/${encodeURIComponent(id)}`);
    if (!holder.isConnected) return;
    const opened = active = new EditorSession(data, []);
    holder.replaceWith(active.root);
    active.focus();
    void features.then(([sections, options]) => { if (active === opened) opened.setFeatures(sections, options); });
    if (onSchedule) {
      // The shortcut is a one-time action. Reloading after returning to the text must stay there.
      const url = new URL(location.href);
      url.searchParams.delete("open");
      replaceAddress(url.href);
      active.openSchedule();
    }
  } catch (error) {
    replace(holder, failedView(error, listPath));
  }
}

async function createDraft(holder: HTMLElement, type: EntryType, listPath: string): Promise<void> {
  const go = navigateFromHere();
  try {
    const response = await api.post<EntryResponse & { id: string }>("/entries?open=1", { type });
    if (!holder.isConnected) return;
    created = response;
    try {
      await go(`${listPath}/${response.id}`, { replace: true });
    } finally {
      if (created === response) created = undefined;
    }
  } catch (error) {
    replace(holder, failedView(error, listPath));
  }
}

const screen: Screen = {
  rail: "posts",
  bare: true,
  leaveWarning: () => active?.leaveWarning() ?? null,
  holdsUnsent: () => active?.holdsUnsent() ?? false,
  render(context) {
    const listPath = adminPath().startsWith("/pages") ? "/pages" : "/posts";
    const type: EntryType = listPath === "/pages" ? "page" : "post";
    const holder = h("div", { class: "ed-holder" }, loadingView());
    context.onLeave(() => {
      active?.dispose();
      active = null;
    });
    if (context.params.id === "new") void createDraft(holder, type, listPath);
    else void open(holder, context.params.id ?? "", listPath, context.query.get("open") === "schedule");
    return holder;
  },
};

export default screen;
