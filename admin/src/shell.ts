// The frame around every signed-in screen: the rail on the left and the screen beside it. On a phone the
// rail is a bar at the top and one at the bottom, with the screen between them.

import { api, apiConfig, ApiError } from "./api";
import { colourSwitch, type ColourSwitch, saveColours } from "./components/colour-switch";
import { loadMaintenance, maintenanceNotice } from "./components/maintenance";
import { quickAdd } from "./components/quick-add";
import { isOnPhone, type RailMenu, railMenu, railMenus } from "./components/rail-menus";
import { avatar, siteMark, toast } from "./components/ui";
import { h, replace } from "./dom";
import { icon, type IconName } from "./icons";
import { href, leaveForSignIn, mayLeave, router, type Screen, type ScreenContext } from "./router";
import { type AdminTheme, applyTheme, can, currentTheme, loadCounts, type Me, session } from "./session";

interface RailItem {
  key: string;
  label: string;
  description: string;
  to: string;
  icon: IconName;
  count?: keyof typeof session.counts;
  visible: (person: Me | null) => boolean;
}

const CONTENT_ITEMS: RailItem[] = [
  { key: "posts", label: "Posts", description: "Write and edit your posts", to: "/posts", icon: "posts", count: "posts", visible: () => true },
  { key: "projects", label: "Projects", description: "Your work and apps", to: "/projects", icon: "projects", count: "projects", visible: (person) => can("pagesProjects", person) },
  { key: "notes", label: "Notes", description: "Quick thoughts and snippets", to: "/notes", icon: "notes", count: "notes", visible: () => true },
  { key: "pages", label: "Pages", description: "About, contact and other pages", to: "/pages", icon: "pages", count: "pages", visible: (person) => can("pagesProjects", person) },
  { key: "media", label: "Media", description: "Images and files", to: "/media", icon: "media", count: "media", visible: () => true },
];

const SITE_ITEMS: RailItem[] = [
  { key: "appearance", label: "Appearance", description: "Theme, menus, home page", to: "/appearance", icon: "appearance", visible: (person) => can("menusTheme", person) },
  { key: "integrations", label: "Integrations", description: "Payments, analytics, embeds", to: "/integrations", icon: "integrations", visible: (person) => can("settings", person) },
  { key: "tools", label: "Tools", description: "Import and export", to: "/tools", icon: "tools", visible: (person) => can("settings", person) },
  { key: "users", label: "Users", description: "Who can sign in", to: "/users", icon: "users", visible: (person) => can("users", person) },
];

/** A rail button that opens its screen at once. */
const railLink = (label: string, to: string, iconName: IconName, current: boolean, news = 0): HTMLElement =>
  h(
    "a",
    { class: "rail-go", href: href(to), "aria-label": news ? `${label}, ${news} new` : label, "aria-current": current ? "page" : undefined },
    h("span", { class: "rail-go-icon" }, icon(iconName, 20)),
    label,
    news ? h("span", { class: "rail-go-count", "aria-hidden": "true" }, String(news)) : null,
  );

/** A rail button that opens a menu of screens, or nothing when the person may open none of them. */
function railSection(name: string, label: string, iconName: IconName, items: RailItem[], active: string | undefined, person: Me | null): RailMenu | null {
  const visible = items.filter((item) => item.visible(person));
  if (!visible.length) return null;
  const button = h(
    "button",
    { type: "button", class: "rail-go", "aria-haspopup": "menu", "aria-expanded": "false", "aria-current": visible.some((item) => item.key === active) ? "true" : undefined },
    h("span", { class: "rail-go-icon" }, icon(iconName, 20), h("span", { class: "rail-go-more" })),
    label,
  );
  const rows = visible.map((item) => ({ label: item.label, description: item.description, to: item.to, icon: item.icon, count: item.count && session.counts[item.count], current: item.key === active }));
  return railMenu(name, label, button, [rows]);
}

function accountMenu(me: Me, active: string | undefined): RailMenu {
  const name = me.name || me.email;
  const role = `${me.role[0]!.toUpperCase()}${me.role.slice(1)}`;
  const button = h("button", { type: "button", class: "rail-me", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": `Your account, ${name}` }, avatar(name));
  return railMenu("account", "Your account", button, [
    [{ label: name, description: `${role} · Your account`, to: "/account", icon: "users", current: active === "account" }],
    [{ label: "Log out", icon: "logout", onPick: () => void logOut() }],
  ]);
}

function pickColours(theme: AdminTheme): void {
  applyTheme(theme);
  // Your account offers the same choice, and may be the screen that is open.
  const choice = document.querySelector<HTMLInputElement>(`.acc-colours input[value="${theme}"]`);
  if (choice) choice.checked = true;
  void saveColours(theme);
}

/** Whom the rail was last drawn for. A page kept for copying keeps its way to the kept work, and Log out, when it is drawn again. */
let railPerson: Me | null = null;

export function rail(active: string | undefined): { element: HTMLElement; menus: ReturnType<typeof railMenus>; colours: ColourSwitch } {
  const config = session.config;
  const me = session.me ?? (session.keptToCopy ? railPerson : null);
  railPerson = me;
  const title = config?.siteTitle ?? "Site";
  const add = quickAdd(me);
  const content = railSection("content", "Content", "posts", CONTENT_ITEMS, active, me);
  const site = railSection("site", "Site", "site", SITE_ITEMS, active, me);
  const account = me ? accountMenu(me, active) : null;
  const opened = [add, content, site, account].filter((menu): menu is RailMenu => menu !== null);
  const element = h("div", { class: "rail" });
  const menus = railMenus(element, opened);
  const colours = colourSwitch(currentTheme(), pickColours, () => (isOnPhone() ? menus.show(null) : menus.closeHovered()));
  element.append(
    h(
      "nav",
      { class: "rail-nav", "aria-label": "Admin" },
      h("a", { class: "rail-site", href: config?.siteOrigin ?? "/", title: `${title}, visit site`, "aria-label": `${title}, visit site`, target: "_blank", rel: "noopener" }, siteMark(title, config?.iconUrl ?? null)),
      add.button,
      // A phone's bottom bar; the other parts of the list are its top bar.
      h(
        "div",
        { class: "rail-items" },
        menus.passOver(railLink("Dashboard", "/", "dashboard", active === "dashboard")),
        content?.button,
        can("messages", me) ? menus.passOver(railLink("Messages", "/messages", "messages", active === "messages", session.counts.messages)) : null,
        site?.button,
        can("settings", me) ? menus.passOver(railLink("Settings", "/settings", "settings", active === "settings")) : null,
      ),
      h("span", { class: "rail-gap" }),
      colours.element,
      account?.button,
    ),
    // Beside the list, not in it: the list scrolls in a short window and clips what overflows it.
    ...opened.map((menu) => menu.menu),
  );
  return { element, menus, colours };
}

/** Other open admin tabs hear about a log-out here and leave signed-in screens at once. */
export const SESSION_CHANNEL = "kaku-session";

/**
 * Asks about unsaved work before anything ends, so Cancel means still signed in. Logs out on the server first. If that request fails the session is still open, so the person
 * stays where they are and is told, rather than believing a shared computer is signed out.
 */
export async function logOut(): Promise<void> {
  if (!(await mayLeave())) return;
  // Sent from a page kept open for copying too: the person may have signed in again from another tab.
  try {
    await api.post("/auth/logout");
  } catch (error) {
    // Refused because the browser's session is someone else's by now: this page starts afresh for them.
    if (error instanceof ApiError && error.status === 401) return apiConfig.onOtherPerson();
    // A refusal the server explains, such as the playground's, is shown as it is.
    toast(error instanceof ApiError && error.status === 403 ? error.message : "Couldn’t log out. Check your connection and try again.", "error");
    return;
  }
  await leaveSignedOut();
}

/** Clears the admin from this tab and every other one once the person's sessions have ended. */
export async function leaveSignedOut(): Promise<void> {
  session.me = null;
  new BroadcastChannel(SESSION_CHANNEL).postMessage("signed-out");
  await leaveForSignIn("/login");
}

/**
 * Names the browser tab after the screen's heading. A screen that is still loading has none yet, so
 * the name follows as soon as one appears, unless the screen has named the tab itself by then, as
 * the editor does.
 */
function nameTab(app: HTMLElement, onLeave: ScreenContext["onLeave"]): void {
  const heading = (): string | undefined => app.querySelector("h1")?.textContent?.trim();
  const titled = (name: string): string => `${name} · ${session.config?.siteTitle ?? "Admin"}`;
  const first = titled(heading() || "Admin");
  document.title = first;
  if (heading()) return;
  const watcher = new MutationObserver(() => {
    const name = heading();
    if (!name && document.title === first) return;
    if (name && document.title === first) document.title = titled(name);
    watcher.disconnect();
  });
  watcher.observe(app, { childList: true, subtree: true });
  onLeave(() => watcher.disconnect());
}

let drawnRail: ReturnType<typeof rail> | null = null;
/** Holds the maintenance notice at the top of the screen; the dashboard places its own. */
let noticeHolder: HTMLElement | null = null;
let noticeScreen: Screen | null = null;

/** Shows or hides the maintenance notice to match the session. */
export function refreshMaintenanceNotice(): void {
  if (!noticeHolder) return;
  const show = Boolean(session.maintenance?.on) && noticeScreen?.rail !== "dashboard";
  noticeHolder.replaceChildren(...(show ? [maintenanceNotice()] : []));
}

/** Draws a screen: inside the frame with the rail, or on its own for bare screens. */
export async function mountScreen(app: HTMLElement, screen: Screen, context: ScreenContext): Promise<void> {
  const content = await screen.render(context);
  if (!context.isCurrent()) return;
  // An open menu listens on the document, and would go on taking keys after its rail is gone.
  drawnRail?.menus.show(null);
  if (screen.bare) {
    drawnRail = null;
    railPerson = null;
    noticeHolder = null;
    replace(app, content);
  } else {
    drawnRail = rail(screen.rail);
    noticeHolder = h("div", { class: "maint-holder" });
    noticeScreen = screen;
    refreshMaintenanceNotice();
    replace(app, h("div", { class: "frame" }, drawnRail.element, h("main", { class: "screen", id: "main" }, noticeHolder, content)));
  }
  nameTab(app, context.onLeave);
}

/** Reads the counts again and redraws the rail, after counts or the person's name change. An editor has no rail, but the next screen shows the counts read here. `background` when nobody asked for it, as after polling. */
export async function refreshRail(background = false): Promise<void> {
  await Promise.all([loadCounts(background).catch(() => undefined), loadMaintenance(background)]);
  refreshMaintenanceNotice();
  redrawRail();
}

/** Draws the rail again with the counts at hand. */
export function redrawRail(): void {
  const previous = drawnRail;
  if (!previous) return;
  let open = previous.menus.current();
  const controls = (one: HTMLElement) => [...one.querySelectorAll<HTMLElement>("a, button")];
  const focusedAt = controls(previous.element).findIndex((control) => control === document.activeElement);
  // The colours change places between the rail and a phone's bar, so theirs is found by name.
  const focusedColour = document.activeElement?.closest(".rail-mode") ? document.activeElement.getAttribute("title") : null;
  // In a short window the rail and its open menu scroll.
  const scrolling = (one: HTMLElement) => [one.querySelector(".rail-nav"), [...one.querySelectorAll<HTMLElement>(".rail-menu")].find((menu) => !menu.hidden)];
  const [railAt, menuAt] = scrolling(previous.element).map((part) => part?.scrollTop ?? 0);
  const next = rail(router.current?.rail);
  // On a phone either the colours or a menu is out, never both, as they would cover each other. A pinned menu
  // stays, unless the focus is on the colours.
  const clash = isOnPhone() && open && previous.colours.current();
  if (clash && focusedColour) open = null;
  // The other colours can take the focus only while they are out.
  if (!isOnPhone() && document.activeElement?.closest(".rail-mode-others")) next.element.querySelector(".rail-mode")?.classList.add("is-up");
  else if (!clash || !open) next.colours.resume(previous.colours.current());
  previous.menus.show(null);
  previous.element.replaceWith(next.element);
  drawnRail = next;
  // A menu is placed beside its button, so the rail is scrolled back first.
  if (railAt) scrolling(next.element)[0]!.scrollTop = railAt;
  // Fresh counts can arrive while someone is choosing, so an open menu stays open and the focus where it was.
  next.menus.show(open);
  const openMenu = scrolling(next.element)[1];
  if (openMenu && menuAt) openMenu.scrollTop = menuAt;
  const focused = focusedColour ? controls(next.colours.element).find((control) => control.getAttribute("title") === focusedColour) : controls(next.element)[focusedAt];
  focused?.focus({ preventScroll: true });
}
