// Client-side routing under the admin address. Each route loads its screen module on demand, so
// the editor's ProseMirror code is fetched only when the editor opens.

import { clearToasts, confirmDialog } from "./components/ui";
import { PASSKEY_STEP_PATH, passkeySetupPath, session } from "./session";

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
  /** Whether it holds something typed that leaveWarning leaves out, because leaving asks nothing about it. */
  holdsUnsent?: () => boolean;
  /** Whether it can show unsaved work from what the page holds, with the session over and the page kept for copying. */
  showsKept?: () => boolean;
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
  /** Empties the page; set by main.ts. */
  clear: (): void => {},
  /** Drop work kept outside the screens, once the session is over and the person did not stay with it. */
  forgetters: [] as (() => void)[],
  /** Whether work kept outside the screens is unsaved, such as the Appearance draft while another screen is open. */
  keptUnsaved: [] as (() => boolean)[],
  /** Counts the screens opened, to tell the latest from one still loading. */
  opened: 0,
};

/** The path inside the admin, such as "/posts/abc". Routes accept a slash at the end; callers compare without it. */
export const adminPath = (): string => location.pathname.replace(/\/{2,}/g, "/").slice(router.base.length).replace(/\/+$/, "") || "/";

/** The full address of an admin path. */
export const href = (path: string): string => `${router.base}${path === "/" ? "" : path}`;

/**
 * Asks before unsaved work is lost, in the admin's own dialog rather than the browser's; true when
 * there is none or the person goes ahead. After the session has ended nothing can be saved any more: the
 * person was asked then and stayed to copy, so leaving is not asked about again. Closing or reloading the tab still gets the browser's
 * question, the only one a page may show then.
 */
export async function mayLeave(): Promise<boolean> {
  const warning = router.current?.leaveWarning?.();
  return !warning || !session.me || (await confirmDialog({ title: "Unsaved changes", text: warning, confirm: "Leave", danger: true }));
}

/**
 * Each history entry the admin makes carries its position, so Back and Forward know how far they
 * moved. Entries from before the admin loaded have none and count as position 0.
 */
const positionOf = (state: unknown): number => (typeof (state as { position?: unknown } | null)?.position === "number" ? (state as { position: number }).position : 0);

/** Only step back when this tab has a previous admin screen. */
export const hasAdminHistory = (): boolean => positionOf(history.state) > 0;

/** Adds a history entry for an admin address. Every push in the admin goes through here. */
export const pushAddress = (url: string): void => history.pushState({ position: positionOf(history.state) + 1 }, "", url);

/** Changes the current history entry's address and keeps its position. */
export const replaceAddress = (url: string): void => history.replaceState({ position: positionOf(history.state) }, "", url);

/** With `leave`, goes without asking: the person was asked already, or has logged out. */
export async function navigate(path: string, options: { replace?: boolean; leave?: boolean } = {}): Promise<void> {
  if (!options.leave && !(await mayLeave())) return;
  const from = adminPath();
  if (options.replace) replaceAddress(href(path));
  else pushAddress(href(path));
  // Another screen opens at its top, as a page load would. Back and Forward come through render alone, and the
  // browser puts those back where they were.
  const isNewPlace = !options.replace && adminPath() !== from;
  const drawing = render();
  const stillHere = screenGuard();
  await drawing;
  if (isNewPlace && stillHere()) window.scrollTo(0, 0);
}

/** With the session over, whether a screen may still be opened: only one that shows the work the person stayed for. */
export const showsKeptWork = (screen: Screen): boolean => session.keptToCopy && screen.showsKept?.() === true;

/** The sign-in screen, holding the screen to come back to but not its query, which may be a search for a visitor. */
export const signInPath = (): string => `/login?next=${encodeURIComponent(adminPath())}`;

/** Ends the time to copy after a session. With nobody signed in, work kept outside the screens goes too. */
export function endKept(): void {
  session.keptToCopy = false;
  if (!session.me) for (const forget of router.forgetters) forget();
}

/** Takes the screen off the page. Without one, closing the page asks nothing: its work can no longer be saved. */
function emptyPage(): void {
  router.clear();
  router.current = null;
  // An editor puts the title of its draft there.
  document.title = "Admin";
}

/**
 * Goes to a sign-in address once nobody is signed in on this page. The old screen goes at once, not when
 * the sign-in screen is ready: its code may fail to load, and a reload then lets the browser say so.
 */
export async function leaveForSignIn(path: string): Promise<void> {
  session.me = null;
  session.keptToCopy = false;
  const going = navigate(path, { replace: true, leave: true });
  emptyPage();
  // After the screen: a field that goes with it may still hand over its text.
  endKept();
  const stillHere = screenGuard();
  try {
    await going;
  } catch {
    if (stillHere()) location.reload();
  }
}

/**
 * Starts the admin afresh for someone else who is signed in by now. The browser may take a while to load it, or
 * the person may stop it, so the first person's page, and what it still has under way, ends before that.
 */
export function leaveForOtherPerson(path: string): void {
  session.me = null;
  router.opened += 1;
  leaveScreen();
  emptyPage();
  clearToasts();
  // After the screen: a field that goes with it may still hand over its text.
  endKept();
  location.replace(href(path));
}

/**
 * Answers whether the screen that is open now is still the open one, for a step that waits for the
 * server before it shows a dialog: by then the person may be on another screen.
 */
export function screenGuard(): () => boolean {
  const turn = router.opened;
  return () => turn === router.opened;
}

export type Navigate = typeof navigate;

/**
 * `navigate` for after a wait for the server: it goes only while the screen open now still is. Someone who
 * has moved on meanwhile is not taken back, away from what they do there. Nor does it go when the session ended
 * during the wait: the person may have stayed to copy their work, and drawing the screen again would lose it.
 */
export function navigateFromHere(): Navigate {
  const stillHere = screenGuard();
  const wasSignedIn = session.me !== null;
  return async (path, options) => {
    if (stillHere() && (session.me || !wasSignedIn)) await navigate(path, options);
  };
}

/**
 * `work`, or nothing once the open screen is left: what only that screen needs, such as its list read again, holds
 * up no one after that. The work itself goes on. With `stillHere`, the guard of the screen it is for, it also waits
 * for nothing when that one was left before.
 */
export function untilLeft<T>(work: Promise<T>, stillHere: () => boolean = () => true): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const left = () => resolve(undefined);
    if (!stillHere()) left();
    router.cleanups.push(left);
    work.then(resolve, reject).finally(() => {
      const at = router.cleanups.indexOf(left);
      if (at >= 0) router.cleanups.splice(at, 1);
    });
  });
}

/** Takes someone who must add a passkey to that step from whatever screen is open: the server refuses all of them until then. */
export async function openPasskeyStep(): Promise<void> {
  if (!session.me || !session.mustAddPasskey || adminPath() === PASSKEY_STEP_PATH) return;
  await navigate(passkeySetupPath(adminPath() + location.search), { replace: true });
}

/** Dialogs sit outside the screen that opened them, so they are cancelled with it: one may show a visitor's address. */
function closeDialogs(): void {
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    dialog.remove();
  }
}

/** Runs the open screen's clean-up and closes its dialogs. */
function leaveScreen(): void {
  for (const cleanup of router.cleanups.splice(0)) cleanup();
  closeDialogs();
}

export async function render(): Promise<void> {
  shownPosition = positionOf(history.state);
  const turn = ++router.opened;
  const isCurrent = () => turn === router.opened;
  leaveScreen();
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

/** The history position the open screen was drawn for; set by every render. */
let shownPosition = 0;

/**
 * Where a Back or Forward is in its handling. Undoing: the step back to the open screen while the
 * person decides, which draws nothing. Confirmed: the step to where they asked to go, after Leave.
 */
let historyStep: "none" | "undoing" | "confirmed" = "none";

/**
 * Back and Forward have already moved when the page hears of them. With unsaved work the move is
 * undone by going the same distance the other way, so no entry is added or lost, and the person is
 * asked; going ahead repeats the move.
 */
export async function leaveByHistory(event: Pick<PopStateEvent, "state">, ask: () => Promise<boolean> = mayLeave): Promise<void> {
  if (historyStep === "undoing") return void (historyStep = "none");
  if (historyStep === "confirmed") {
    historyStep = "none";
    return render();
  }
  const distance = positionOf(event.state) - shownPosition;
  // With the session over nothing is asked (mayLeave), so there is no move to undo. Undoing and repeating
  // it at once would leave two moves under way, and the first would be drawn as the second.
  if (distance !== 0 && session.me && router.current?.leaveWarning?.()) {
    historyStep = "undoing";
    history.go(-distance);
    if (!(await ask())) return;
    historyStep = "confirmed";
    history.go(distance);
    return;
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
    // A file the server answers with, such as a theme's zip: the browser downloads it.
    if (url.pathname.startsWith(`${router.base}/api/`)) return;
    event.preventDefault();
    void navigate(url.pathname.slice(router.base.length) + url.search || "/");
  });
  window.addEventListener("popstate", (event) => void leaveByHistory(event));
  window.addEventListener("beforeunload", (event) => {
    if (router.current?.leaveWarning?.()) event.preventDefault();
  });
}
