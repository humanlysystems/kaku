// Appearance (Appearance, AppearanceStyle, AppearanceMenus and AppearanceLayouts mockups), for
// owners and editors: four tabs over one draft, saved together with Save changes.

import { AppearanceStore } from "../components/appearance-state";
import { layoutsTab } from "../components/appearance-layouts-tab";
import { menusTab } from "../components/appearance-menus-tab";
import { styleTab } from "../components/appearance-style-tab";
import { themesTab } from "../components/appearance-themes-tab";
import { allThemes } from "../components/appearance-themes";
import { busy, button, linkButton, confirmDialog, emptyState, errorMessage, notice, pageHead, skeleton, tabs, toast } from "../components/ui";
import { h, replace } from "../dom";
import { adminPath, href, render, type Screen } from "../router";
import { can, session } from "../session";

type TabKey = "themes" | "style" | "menus" | "layouts";

const TABS: { key: TabKey; label: string; path: string; draw: (store: AppearanceStore) => HTMLElement }[] = [
  { key: "themes", label: "Themes", path: "/appearance", draw: themesTab },
  { key: "style", label: "Style", path: "/appearance/style", draw: styleTab },
  { key: "menus", label: "Menus", path: "/appearance/menus", draw: menusTab },
  { key: "layouts", label: "Layouts", path: "/appearance/layouts", draw: layoutsTab },
];

const SKELETON_CARDS = 3;

/** The draft lives as long as the person stays on Appearance, so switching tabs keeps their changes. */
let store: AppearanceStore | null = null;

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
  history.pushState(null, "", url.pathname);
  void render();
}

async function save(control: HTMLButtonElement, current: AppearanceStore): Promise<void> {
  if (!current.dirty()) return void toast("Nothing to save.");
  const changes = current.themeChanges();
  if (changes.length) {
    const confirmed = await confirmDialog({
      title: `Change the theme to ${current.theme.label}?`,
      text: h("div", { class: "ap-confirm" }, h("p", {}, "Changing theme rebuilds every page. These settings change:"), h("ul", { class: "ap-confirm-list" }, changes.map((line) => h("li", {}, line)))),
      confirm: "Change theme",
    });
    if (!confirmed) return;
  }
  const done = await busy(control, async () => {
    await current.save();
    return true;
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
  replace(holder, pageHead("Appearance", { actions: upload ? [upload, saveButton] : [saveButton] }), tabNav(tab.key), tab.draw(current));
}

/**
 * Use <theme> on the theme preview opens Appearance with ?use=<theme>: the theme goes into the draft
 * like Use this theme on its card, and the address drops the question so a reload does not repeat it.
 */
function takeThemeFromPreview(current: AppearanceStore, query: URLSearchParams, tab: (typeof TABS)[number]): void {
  const chosen = allThemes().find((theme) => theme.name === query.get("use"));
  if (!chosen) return;
  if (current.appearance.theme !== chosen.name) current.switchTheme(chosen.name);
  history.replaceState(null, "", href(tab.path));
}

function loading(tab: TabKey): HTMLElement[] {
  return [pageHead("Appearance"), tabNav(tab), h("div", { class: "ap-themes", "aria-hidden": "true" }, Array.from({ length: SKELETON_CARDS }, () => h("div", { class: ["panel", "panel-pad"] }, skeleton("100%", 120), skeleton("50%"), skeleton("80%")))), h("p", { class: "vh", role: "status" }, "Loading appearance")];
}

const screen: Screen = {
  rail: "appearance",
  leaveWarning: () => (store?.dirty() ? "Your Appearance changes are not saved. Leave without saving them?" : null),
  render(context) {
    if (!can("menusTheme")) return h("div", { class: "panels" }, pageHead("Appearance"), h("div", { class: "panel" }, emptyState("Owners and editors only", "Ask an owner or editor to change the theme, menus or layouts.")));
    const tab = TABS.find((item) => item.key === (context.params.tab ?? "themes"));
    if (!tab) return h("div", { class: "panels" }, pageHead("Appearance"), tabNav("themes"), h("div", { class: "panel" }, emptyState("No such tab", "Appearance has Themes, Style, Menus and Layouts.")));
    // The router runs clean-ups after the address has changed, so this sees where the person went.
    context.onLeave(() => {
      if (!isAppearancePath(adminPath())) store = null;
    });
    const holder = h("div", { class: "panels", onclick: keepDraftOnAppearanceLinks });
    if (store) {
      takeThemeFromPreview(store, context.query, tab);
      draw(holder, store, tab);
      return holder;
    }
    replace(holder, ...loading(tab.key));
    AppearanceStore.load()
      .then((loaded) => {
        store = loaded;
        takeThemeFromPreview(loaded, context.query, tab);
        draw(holder, loaded, tab);
      })
      .catch((error: unknown) => replace(holder, pageHead("Appearance"), tabNav(tab.key), notice(errorMessage(error), "danger", "warning")));
    return holder;
  },
};

export default screen;
