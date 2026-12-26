// The frame around every signed-in screen: the rail on the left and the screen beside it.

import { api, ApiError } from "./api";
import { loadMaintenance, maintenanceNotice } from "./components/maintenance";
import { quickAdd } from "./components/quick-add";
import { avatar, siteMark, toast } from "./components/ui";
import { h, replace, uid } from "./dom";
import { icon, type IconName } from "./icons";
import { href, mayLeave, navigate, router, type Screen, type ScreenContext } from "./router";
import { type AdminTheme, applyTheme, can, loadCounts, session } from "./session";

interface RailItem {
  key: string;
  label: string;
  description: string;
  to: string;
  icon: IconName;
  count?: keyof typeof session.counts;
  visible: () => boolean;
}

const ITEMS: RailItem[] = [
  { key: "dashboard", label: "Dashboard", description: "Overview and recent activity", to: "/", icon: "dashboard", visible: () => true },
  { key: "posts", label: "Posts", description: "Write and edit your posts", to: "/posts", icon: "posts", count: "posts", visible: () => true },
  { key: "projects", label: "Projects", description: "Your work and apps", to: "/projects", icon: "projects", count: "projects", visible: () => can("pagesProjects") },
  { key: "notes", label: "Notes", description: "Quick thoughts and snippets", to: "/notes", icon: "notes", count: "notes", visible: () => true },
  { key: "pages", label: "Pages", description: "About, contact and other pages", to: "/pages", icon: "pages", count: "pages", visible: () => can("pagesProjects") },
  { key: "media", label: "Media", description: "Images and files", to: "/media", icon: "media", count: "media", visible: () => true },
  { key: "messages", label: "Messages", description: "Contact form and comments", to: "/messages", icon: "messages", count: "messages", visible: () => can("messages") },
];

const SETTINGS_ITEMS: RailItem[] = [
  { key: "appearance", label: "Appearance", description: "Theme, menus, home page", to: "/appearance", icon: "appearance", visible: () => can("menusTheme") },
  { key: "integrations", label: "Integrations", description: "Payments, analytics, embeds", to: "/integrations", icon: "integrations", visible: () => can("settings") },
  { key: "tools", label: "Tools", description: "Import and export", to: "/tools", icon: "tools", visible: () => can("settings") },
  { key: "settings", label: "Settings", description: "Site, SEO, email, security", to: "/settings", icon: "settings", visible: () => can("settings") },
  { key: "users", label: "Users", description: "Who can sign in", to: "/users", icon: "users", visible: () => can("users") },
];

function railItem(item: RailItem, active: string | undefined): HTMLElement {
  const count = item.count ? session.counts[item.count] : 0;
  const isMessages = item.key === "messages";
  return h(
    "a",
    { class: "rail-item", href: href(item.to), "aria-label": isMessages && count ? `${item.label}, ${count} new` : item.label, "aria-current": active === item.key ? "page" : undefined },
    icon(item.icon),
    isMessages && count ? h("span", { class: "rail-dot", "aria-hidden": "true" }) : null,
    h("span", { class: "rail-label" }, h("span", {}, item.label), h("span", { class: "rail-desc" }, item.description)),
    item.count && (count || !isMessages) ? h("span", { class: ["badge", "rail-count", isMessages && "badge-accent"], "aria-hidden": "true" }, String(count)) : null,
  );
}

function colourSwitch(): HTMLElement {
  const labelId = uid("colours");
  const name = uid("colours");
  const current = session.me?.adminTheme ?? "auto";
  const choices: { value: AdminTheme; label: string; icon: IconName }[] = [
    { value: "light", label: "Light", icon: "light" },
    { value: "dark", label: "Dark", icon: "dark" },
    { value: "auto", label: "Automatic", icon: "auto" },
  ];
  const group = h(
    "span",
    { class: "rail-seg", role: "radiogroup", "aria-labelledby": labelId },
    choices.map((choice) =>
      h(
        "label",
        { title: choice.label },
        h("input", {
          type: "radio",
          name,
          value: choice.value,
          "aria-label": choice.label,
          checked: choice.value === current,
          onchange: () => void saveTheme(choice.value),
        }),
        icon(choice.icon, 15, 1.8),
      ),
    ),
  );
  const currentIcon = choices.find((choice) => choice.value === current)?.icon ?? "auto";
  return h("div", { class: "rail-modes" }, h("span", { "aria-hidden": "true" }, icon(currentIcon)), h("span", { class: "rail-label" }, h("span", { id: labelId }, "Colours"), group));
}

async function saveTheme(theme: AdminTheme): Promise<void> {
  if (!session.me) return;
  session.me.adminTheme = theme;
  applyTheme(theme);
  await api.put("/me", { name: session.me.name, adminTheme: theme });
}

export function rail(active: string | undefined): HTMLElement {
  const config = session.config;
  const me = session.me;
  const title = config?.siteTitle ?? "Site";
  const element = h("div", { class: "rail" });
  // The + menu sits beside the panel, not in it, as the panel clips what overflows it.
  const quick = quickAdd(element);
  element.append(
    h(
      "nav",
      { class: "rail-panel", "aria-label": "Admin" },
      h("a", { class: "rail-site", href: config?.siteOrigin ?? "/", "aria-label": `${title}, visit site`, target: "_blank", rel: "noopener" }, siteMark(title, config?.iconUrl ?? null), h("span", { class: "rail-label" }, h("span", { class: "rail-site-name ellipsis" }, title), h("span", { class: "rail-desc" }, "Visit site ↗"))),
      quick.button,
      ITEMS.filter((item) => item.visible()).map((item) => railItem(item, active)),
      h("div", { class: "rail-rule", role: "separator" }),
      SETTINGS_ITEMS.filter((item) => item.visible()).map((item) => railItem(item, active)),
      h("div", { class: "rail-spacer" }),
      me
        ? h(
            "a",
            { class: "rail-account", href: href("/account"), "aria-label": `Your account, ${me.name || me.email}`, "aria-current": active === "account" ? "page" : undefined },
            avatar(me.name || me.email),
            h("span", { class: "rail-label" }, h("span", { class: "rail-site-name ellipsis" }, me.name || me.email), h("span", { class: "rail-desc" }, `${me.role[0]!.toUpperCase()}${me.role.slice(1)} · Your account`)),
          )
        : null,
      colourSwitch(),
      h("button", { type: "button", class: ["rail-item", "rail-logout"], "aria-label": "Log out", onclick: () => void logOut() }, icon("logout"), h("span", { class: "rail-label" }, "Log out")),
    ),
    quick.menu,
  );
  return element;
}

/** Other open admin tabs hear about a log-out here and leave signed-in screens at once. */
export const SESSION_CHANNEL = "kaku-session";

/**
 * Asks about unsaved work before anything ends, so Cancel means still signed in. Logs out on the server first. If that request fails the session is still open, so the person
 * stays where they are and is told, rather than believing a shared computer is signed out.
 */
export async function logOut(): Promise<void> {
  if (!(await mayLeave())) return;
  try {
    await api.post("/auth/logout");
  } catch (error) {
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
  await navigate("/login", { replace: true, leave: true });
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

let railElement: HTMLElement | null = null;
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
  if (screen.bare) {
    railElement = null;
    noticeHolder = null;
    replace(app, content);
  } else {
    railElement = rail(screen.rail);
    noticeHolder = h("div", { class: "maint-holder" });
    noticeScreen = screen;
    refreshMaintenanceNotice();
    replace(app, h("div", { class: "frame" }, railElement, h("main", { class: "screen", id: "main" }, noticeHolder, content)));
  }
  nameTab(app, context.onLeave);
}

/** Redraws the rail, after counts or the person's name change. */
export async function refreshRail(): Promise<void> {
  if (!railElement) return;
  await Promise.all([loadCounts().catch(() => undefined), loadMaintenance()]);
  refreshMaintenanceNotice();
  const next = rail(router.current?.rail);
  railElement.replaceWith(next);
  railElement = next;
}
