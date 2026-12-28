// Appearance (Appearance, AppearanceStyle, AppearanceMenus and AppearanceLayouts mockups), for
// owners and editors: four tabs over one draft, saved together with Save changes.

import { AppearanceStore, openDraft } from "../components/appearance-state";
import { layoutsTab } from "../components/appearance-layouts-tab";
import { menusTab } from "../components/appearance-menus-tab";
import { styleTab } from "../components/appearance-style-tab";
import { themesTab } from "../components/appearance-themes-tab";
import { allThemes } from "../components/appearance-themes";
import { busy, button, linkButton, confirmDialog, emptyState, errorMessage, notice, pageHead, skeleton, tabs, toast } from "../components/ui";
import { h, replace } from "../dom";
import { hold } from "../holds";
import { adminPath, href, pushAddress, render, replaceAddress, type Screen } from "../router";
import { can, session } from "../session";

type TabKey = "themes" | "style" | "menus" | "layouts";

const TABS: { key: TabKey; label: string; path: string; draw: (store: AppearanceStore) => HTMLElement }[] = [
  { key: "themes", label: "Themes", path: "/appearance", draw: themesTab },
  { key: "style", label: "Style", path: "/appearance/style", draw: styleTab },
  { key: "menus", label: "Menus", path: "/appearance/menus", draw: menusTab },
  { key: "layouts", label: "Layouts", path: "/appearance/layouts", draw: layoutsTab },
];

const SKELETON_CARDS = 3;

/** The draft being saved. What the server stored replaces it, so the tabs take no edits until then. */
let saving: AppearanceStore | null = null;
/** Save changes, the tab links and the tab on the page. */
let controls: HTMLElement[] = [];

let freeControls = (): void => undefined;

const lockControls = (locked: boolean): void => {
  freeControls();
  freeControls = locked ? hold(controls) : () => undefined;
};

/**
 * The four tabs and the theme preview, which share the draft. The uploaded theme screens under
 * /appearance/themes/ are separate screens: they change the uploaded themes, so Appearance loads again after them.
 */
const isAppearancePath = (path: string): boolean => path === "/appearance" || (path.startsWith("/appearance/") && !path.startsWith("/appearance/themes/"));

const tabNav = (current: TabKey) => tabs("Appearance sections", TABS.map((tab) => ({ label: tab.label, to: tab.path, current: tab.key === current })));

/**
 * Links between the tabs change the address without asking about unsaved changes: the router asks
 * before every navigation, but these keep the draft. Back and Forward go through the router too.
 */
function keepDraftOnAppearanceLinks(event: MouseEvent): void {
  const link = (event.target as Element).closest("a");
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target) return;
  const url = new URL(link.href, location.href);
  if (url.origin !== location.origin || !isAppearancePath(url.pathname.slice(href("/").length) || "/")) return;
  event.preventDefault();
  pushAddress(url.pathname);
  void render();
}

/**
 * Refuses a save from a page kept for copying after its session ended. The server would take it once the same
 * person has signed in from another tab, over anything they have stored there since.
 */
function refusedWithoutSession(): boolean {
  if (session.me) return false;
  toast("Sign in to continue.", "error");
  return true;
}

async function save(control: HTMLButtonElement, current: AppearanceStore): Promise<void> {
  if (saving === current || refusedWithoutSession()) return;
  if (!current.dirty()) return void toast("Nothing to save.");
  const changes = current.themeChanges();
  if (changes.length) {
    const confirmed = await confirmDialog({
      title: `Change the theme to ${current.theme.label}?`,
      text: h("div", { class: "ap-confirm" }, h("p", {}, "Changing theme rebuilds every page. These settings change:"), h("ul", { class: "ap-confirm-list" }, changes.map((line) => h("li", {}, line)))),
      confirm: "Change theme",
    });
    // The session may have ended while the question was open.
    if (!confirmed || refusedWithoutSession()) return;
  }
  const done = await busy(control, async () => {
    saving = current;
    lockControls(true);
    try {
      await current.save();
      return true;
    } finally {
      if (saving === current) {
        saving = null;
        lockControls(false);
      }
    }
  });
  if (done) toast("Appearance saved.");
  // Drawn again after a failure too: the parts saved before it have new copies in the draft, and the
  // controls on the screen would go on changing the old ones. Not once the session has ended: that has
  // already asked about the unsaved changes, and a redraw would ask again.
  if (session.me && !session.mustAddPasskey && isAppearancePath(adminPath())) await render();
}

function draw(holder: HTMLElement, current: AppearanceStore, tab: (typeof TABS)[number]): void {
  current.clearListeners();
  const saveButton = button("Save changes", () => void save(saveButton, current));
  // Upload theme sits beside Save changes on Themes, for owners (Appearance mockup).
  const upload = tab.key === "themes" && can("uploadThemes") ? linkButton("Upload theme", "/appearance/themes/upload", { kind: "btn2" }) : null;
  controls = [saveButton, tabNav(tab.key), tab.draw(current)];
  // Back and Forward can open another tab during a save.
  lockControls(saving === current);
  replace(holder, pageHead("Appearance", { actions: upload ? [upload, saveButton] : [saveButton] }), ...controls.slice(1));
}

/**
 * Use <theme> on the theme preview opens Appearance with ?use=<theme>: the theme goes into the draft
 * like Use this theme on its card, and the address drops the question so a reload does not repeat it.
 */
function takeThemeFromPreview(current: AppearanceStore, query: URLSearchParams, tab: (typeof TABS)[number]): void {
  // What is saved replaces the draft soon. The address keeps the question, and the draw after the save answers it.
  if (saving === current) return;
  const chosen = allThemes().find((theme) => theme.name === query.get("use"));
  if (!chosen) return;
  if (current.appearance.theme !== chosen.name) current.switchTheme(chosen.name);
  replaceAddress(href(tab.path));
}

function loading(tab: TabKey): HTMLElement[] {
  return [pageHead("Appearance"), tabNav(tab), h("div", { class: ["ap-themes", "late"], "aria-hidden": "true" }, Array.from({ length: SKELETON_CARDS }, () => h("div", { class: ["panel", "panel-pad"] }, skeleton("100%", 120), skeleton("50%"), skeleton("80%")))), h("p", { class: "vh", role: "status" }, "Loading appearance")];
}

const screen: Screen = {
  rail: "appearance",
  leaveWarning: () => (openDraft.store?.dirty() ? "Your Appearance changes are not saved. Leave without saving them?" : null),
  showsKept: () => openDraft.store?.dirty() ?? false,
  render(context) {
    // Only someone who may edit it has a draft, and one kept after the session ended is shown with nobody signed in.
    if (!openDraft.store && !can("menusTheme")) return h("div", { class: "panels" }, pageHead("Appearance"), h("div", { class: "panel" }, emptyState("Owners and editors only", "Ask an owner or editor to change the theme, menus or layouts.")));
    const tab = TABS.find((item) => item.key === (context.params.tab ?? "themes"));
    if (!tab) return h("div", { class: "panels" }, pageHead("Appearance"), tabNav("themes"), h("div", { class: "panel" }, emptyState("No such tab", "Appearance has Themes, Style, Menus and Layouts.")));
    // The router runs clean-ups after the address has changed, so this sees where the person went.
    context.onLeave(() => {
      if (!isAppearancePath(adminPath())) openDraft.store = null;
    });
    const holder = h("div", { class: "panels", onclick: keepDraftOnAppearanceLinks });
    if (openDraft.store) {
      takeThemeFromPreview(openDraft.store, context.query, tab);
      draw(holder, openDraft.store, tab);
      return holder;
    }
    replace(holder, ...loading(tab.key));
    AppearanceStore.load()
      .then((loaded) => {
        if (!context.isCurrent()) return;
        openDraft.store = loaded;
        takeThemeFromPreview(loaded, context.query, tab);
        draw(holder, loaded, tab);
      })
      .catch((error: unknown) => replace(holder, pageHead("Appearance"), tabNav(tab.key), notice(errorMessage(error), "danger", "warning")));
    return holder;
  },
};

export default screen;
