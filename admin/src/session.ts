// What the admin knows about the site and the signed-in person. Loaded once at start and refreshed
// after changes that affect the rail (counts, name, colours).

import { api, apiConfig, ApiError, pageOwner } from "./api";
import type { MaintenanceState } from "./components/maintenance";

export type Role = "owner" | "editor" | "author";
export type AdminTheme = "light" | "dark" | "auto";

export interface SiteConfig {
  turnstileSiteKey: string;
  codesAvailable: boolean;
  siteTitle: string;
  siteOrigin: string;
  iconUrl: string | null;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  role: Role;
  adminTheme: AdminTheme;
  passkeys: number;
}

export interface RailCounts {
  posts: number;
  notes: number;
  pages: number;
  projects: number;
  media: number;
  messages: number;
}

export const session = {
  config: null as SiteConfig | null,
  me: null as Me | null,
  /** The session ended and the person stayed on the page to copy unsaved work. */
  keptToCopy: false,
  mustAddPasskey: false,
  /** Whether an emailed code may confirm this person, as the server last said. */
  codesAllowed: true,
  /** When an owner without a passkey must add one, while their 7-day grace period runs; null otherwise. */
  passkeyDeadline: null as string | null,
  /** The site asks everyone for a passkey; the step that adds one says so. */
  passkeysForAll: false,
  /** When the server ends this session if nothing more happens, by this computer's clock. */
  signsOutAt: 0,
  /** Whether maintenance mode is on, for the notice in the frame; null until first read. */
  maintenance: null as MaintenanceState | null,
  /** The site's time zone, in which every publishing date is chosen; null until /me is read. */
  siteTimeZone: null as string | null,
  counts: { posts: 0, notes: 0, pages: 0, projects: 0, media: 0, messages: 0 } as RailCounts,
};

// pageOwner outlives the session, so this page had one before.
apiConfig.sessionState = () => (pageOwner.id === null || session.me ? "open" : session.keptToCopy ? "kept" : "left");

/** Listed by name, so a misspelt one is a type error rather than a "no" for everyone. */
type Capability = "editOthers" | "pagesProjects" | "menusTheme" | "uploadThemes" | "messages" | "settings" | "users";

const CAPABILITIES: Record<Capability, Role[]> = {
  editOthers: ["owner", "editor"],
  pagesProjects: ["owner", "editor"],
  menusTheme: ["owner", "editor"],
  uploadThemes: ["owner"],
  messages: ["owner", "editor"],
  settings: ["owner"],
  users: ["owner"],
};

/** Mirrors the server's role table for showing and hiding controls; the server still checks. */
export const can = (capability: Capability, person: Me | null = session.me): boolean => Boolean(person && CAPABILITIES[capability].includes(person.role));

/** The admin's tab icon: the site icon from Settings › General, or Kaku's own when none is set. */
export function showTabIcon(iconUrl: string | null): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) link.href = iconUrl ?? "/favicon.ico";
}

export async function loadConfig(): Promise<SiteConfig> {
  session.config = await api.get<SiteConfig>("/auth/config");
  showTabIcon(session.config.iconUrl);
  return session.config;
}

/** What this page changed in the person's own data, and when: a read sent before that still brings the older value. */
const ownChanges = new Map<string, { change: Partial<Me>; turn: number }>();
let changeTurns = 0;

/** Shows the person's own change at once. Until it is `stored`, no read of the account replaces it either. */
export function changeMe<Key extends keyof Me>(key: Key, value: Me[Key], stored: boolean): void {
  if (!session.me) return;
  session.me[key] = value;
  ownChanges.set(key, { change: { [key]: value } as Partial<Me>, turn: stored ? ++changeTurns : Infinity });
}

/**
 * Loads the signed-in person, or returns null when there is no session. Another tab may have signed in
 * someone else, or they may have signed in on this one: `signInTo` is where they are going then. A page is
 * never handed from one person to another; it starts afresh. So does one whose own person signs in again
 * after their session ended, or what the old screens left running would go on under the new session. A read
 * that is no sign-in, such as the one after removing a passkey, never makes an ended page active again. An open
 * page that is refused asks once more, as its cookie may have been replaced meanwhile; refused again, it
 * goes the way of every ended session, with its question about unsaved work, and the error is thrown.
 */
export async function loadMe(signInTo: string | null = null, retried = false): Promise<Me | null> {
  const askedAt = changeTurns;
  try {
    const data = await api.get<{ user: Me; mustAddPasskey: boolean; passkeyDeadline: string | null; passkeysForAll: boolean; codesAllowed?: boolean; siteTimeZone: string; signsOutInMs: number }>("/me", { quiet: true });
    if (pageOwner.id && (pageOwner.id !== data.user.id || (signInTo !== null && !session.me))) {
      apiConfig.onOtherPerson(signInTo ?? undefined);
      // The page is on its way out, and the steps after a sign-in would draw this one for the new session.
      if (signInTo !== null) return new Promise(() => undefined);
      return session.me;
    }
    if (pageOwner.id && !session.me) return null;
    session.me = data.user;
    for (const { change, turn } of ownChanges.values()) if (turn > askedAt) Object.assign(session.me, change);
    session.keptToCopy = false;
    pageOwner.id = data.user.id;
    session.signsOutAt = Date.now() + data.signsOutInMs;
    session.siteTimeZone = data.siteTimeZone;
    session.mustAddPasskey = data.mustAddPasskey;
    session.passkeyDeadline = data.passkeyDeadline;
    session.codesAllowed = data.codesAllowed ?? true;
    session.passkeysForAll = data.passkeysForAll;
    return session.me;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
    if (!session.me || signInTo !== null) return (session.me = null);
    if (!retried) return loadMe(null, true);
    apiConfig.onSignedOut();
    throw error;
  }
}

/**
 * Reads the site's time zone again from /me. The zone can change after sign-in (Settings › General, in
 * this tab or another), so the date controls ask for it each time they open rather than trust the copy
 * read at startup. When /me cannot be reached the copy already held stays.
 */
export async function refreshSiteTimeZone(): Promise<string | null> {
  try {
    const data = await api.get<ConfirmWays & { user: { id: string }; siteTimeZone: string }>("/me");
    if (data.user.id === pageOwner.id) noteConfirmWays(data);
    if (data.siteTimeZone) session.siteTimeZone = data.siteTimeZone;
  } catch {
    // Keep the zone already held; a failed read is not a reason to fall back to the browser's zone.
  }
  return session.siteTimeZone;
}

/** The part of /me that says how this person can confirm it's them. */
export interface ConfirmWays {
  user: { passkeys: number };
  codesAllowed?: boolean;
}

/** Every answer about this person counts: another tab may have changed it, and the next question may get no answer. */
export function noteConfirmWays({ user, codesAllowed = true }: ConfirmWays): void {
  if (session.me) session.me.passkeys = user.passkeys;
  session.codesAllowed = codesAllowed;
}

/** Your account with its add-a-passkey panel first, where an accepted invite leads. */
export const ADD_PASSKEY_PATH = "/account?add-passkey=1";
/** The step that comes before every other screen for someone who must add a passkey. */
export const PASSKEY_STEP_PATH = "/passkey";

/** Where someone who must add a passkey goes: the step, holding `next` for afterwards. */
export function passkeySetupPath(next: string): string {
  const [path = ""] = next.split("?");
  if (path.replace(/\/+$/, "") === PASSKEY_STEP_PATH) return next;
  return `${PASSKEY_STEP_PATH}?next=${encodeURIComponent(next === ADD_PASSKEY_PATH ? "/" : next)}`;
}

interface DashboardCounts {
  /** Entries on the site by kind, the same numbers the Dashboard shows. */
  content: Record<"post" | "note" | "page" | "project", number>;
  media: number;
  /** `messages` is null for an author, who may not read them. */
  counts: { messages: { new: number } | null };
}

let countsAsked = 0;
let countsShown = 0;

/**
 * Takes the rail's counts from an answer of /dashboard. Call it as the request is sent and hand the result
 * the answer: they can arrive out of order, and one asked for earlier never replaces a later one.
 */
export function countsTaker(): (answer: DashboardCounts) => RailCounts {
  const turn = ++countsAsked;
  return ({ content, media, counts }) => {
    if (turn < countsShown) return session.counts;
    countsShown = turn;
    session.counts = { posts: content.post, notes: content.note, pages: content.page, projects: content.project, media, messages: counts.messages?.new ?? 0 };
    return session.counts;
  };
}

export async function loadCounts(background = false): Promise<RailCounts> {
  const take = countsTaker();
  return take(await api.get<DashboardCounts>("/dashboard", { background, settles: true }));
}

/** Applies the person's admin colours: light, dark or following the system. */
let appliedTheme: AdminTheme = "auto";

/** The colours in use: the person's choice, or the last one applied on a page kept after their session ended. */
export const currentTheme = (): AdminTheme => session.me?.adminTheme ?? appliedTheme;

export function applyTheme(theme: AdminTheme): void {
  appliedTheme = theme;
  const dark = theme === "dark" || (theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
