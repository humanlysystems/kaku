// Client-side routing under the admin address. Each route loads its screen module on demand, so
// the editor's ProseMirror code is fetched only when the editor opens.

import { confirmDialog } from "./components/ui";

export interface ScreenContext {
  params: Record<string, string>;
  query: URLSearchParams;
  /** Called when the user leaves the screen; screens register clean-up here. */
  onLeave: (cleanup: () => void) => void;
  /** False once the person has gone to another screen, so a slow one is not drawn over it. */
  isCurrent: () => boolean;
}

export interface Screen {
  /** Draws the screen into the main area. */
  render(context: ScreenContext): Promise<Node> | Node;
  /** The rail item to highlight. */
  rail?: string;
  /** Screens without the rail: sign-in, invite and the full-width editor. */
  bare?: boolean;
  /** Asked before leaving; return a message to ask the user to confirm. */
  leaveWarning?: () => string | null;
}

interface Route {
  pattern: RegExp;
  keys: string[];
  load: () => Promise<{ default: Screen }>;
}

const routes: Route[] = [];

/** Registers a route such as "/posts/:id". */
export function route(path: string, load: () => Promise<{ default: Screen }>): void {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_match, key: string) => (keys.push(key), "([^/]+)"))}/?$`);
  routes.push({ pattern, keys, load });
}

export const router = {
  base: "/ctrl",
  /** Draws a screen; set by the shell, which decides about the rail. */
  mount: async (_screen: Screen, _context: ScreenContext): Promise<void> => {},
  notFound: async (_context: ScreenContext): Promise<void> => {},
  current: null as Screen | null,
  cleanups: [] as (() => void)[],
  /** Counts the screens opened, to tell the latest from one still loading. */
  opened: 0,
};

/** The path inside the admin, such as "/posts/abc". Routes accept a slash at the end; callers compare without it. */
export const adminPath = (): string => location.pathname.slice(router.base.length).replace(/\/+$/, "") || "/";

/** The full address of an admin path. */
export const href = (path: string): string => `${router.base}${path === "/" ? "" : path}`;

/**
 * Asks before unsaved work is lost, in the admin's own dialog rather than the browser's; true when
 * there is none or the person goes ahead. Closing or reloading the tab still gets the browser's
 * question, the only one a page may show then.
 */
export async function mayLeave(): Promise<boolean> {
  const warning = router.current?.leaveWarning?.();
  return !warning || (await confirmDialog({ title: "Unsaved changes", text: warning, confirm: "Leave", danger: true }));
}

/** With `leave`, goes without asking: the person was asked already, or has logged out. */
export async function navigate(path: string, options: { replace?: boolean; leave?: boolean } = {}): Promise<void> {
  if (!options.leave && !(await mayLeave())) return;
  if (options.replace) history.replaceState(null, "", href(path));
  else history.pushState(null, "", href(path));
  await render();
}

/**
 * Answers whether the screen that is open now is still the open one, for a step that waits for the
 * server before it shows a dialog: by then the person may be on another screen.
 */
export function screenGuard(): () => boolean {
  const turn = router.opened;
  return () => turn === router.opened;
}

/** Dialogs sit outside the screen that opened them, so they are cancelled with it: one may show a visitor's address. */
function closeDialogs(): void {
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    dialog.remove();
  }
}

export async function render(): Promise<void> {
  shownAddress = location.pathname + location.search;
  const turn = ++router.opened;
  const isCurrent = () => turn === router.opened;
  for (const cleanup of router.cleanups.splice(0)) cleanup();
  closeDialogs();
  const query = new URLSearchParams(location.search);
  // A screen that was left while loading cleans up at once.
  const onLeave = (cleanup: () => void) => (isCurrent() ? void router.cleanups.push(cleanup) : cleanup());
  const path = adminPath();
  for (const item of routes) {
    const match = item.pattern.exec(path);
    if (!match) continue;
    const params = Object.fromEntries(item.keys.map((key, index) => [key, decodeURIComponent(match[index + 1] ?? "")]));
    const screen = (await item.load()).default;
    if (!isCurrent()) return;
    router.current = screen;
    await router.mount(screen, { params, query, onLeave, isCurrent });
    return;
  }
  router.current = null;
  await router.notFound({ params: {}, query, onLeave, isCurrent });
}

/** The address the open screen was drawn for, so Back or Forward can be undone while the person decides. */
// Set by every render; empty until the first one, which runs before any Back or Forward can.
let shownAddress = "";

/**
 * Back and Forward have already changed the address when the page hears of them, so with unsaved
 * work the old address is put back first and the person is asked; going ahead moves to the new one.
 */
async function leaveByHistory(): Promise<void> {
  const wanted = location.pathname + location.search;
  if (router.current?.leaveWarning?.()) {
    history.pushState(null, "", shownAddress);
    if (!(await mayLeave())) return;
    history.pushState(null, "", wanted);
  }
  await render();
}

/** Makes in-admin links navigate without a page load. */
export function interceptLinks(root: HTMLElement): void {
  root.addEventListener("click", (event) => {
    const link = (event.target as Element).closest("a");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || !(url.pathname === router.base || url.pathname.startsWith(`${router.base}/`))) return;
    event.preventDefault();
    void navigate(url.pathname.slice(router.base.length) + url.search || "/");
  });
  window.addEventListener("popstate", () => void leaveByHistory());
  window.addEventListener("beforeunload", (event) => {
    if (router.current?.leaveWarning?.()) event.preventDefault();
  });
}
