// What the admin knows about the site and the signed-in person. Loaded once at start and refreshed
// after changes that affect the rail (counts, name, colours).

import { api, ApiError } from "./api";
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
  mustAddPasskey: false,
  /** When an owner without a passkey must add one, while their 7-day grace period runs; null otherwise. */
  passkeyDeadline: null as string | null,
  /** The site asks everyone for a passkey; the step that adds one says so. */
  passkeysForAll: false,
  /** Whether maintenance mode is on, for the notice in the frame; null until first read. */
  maintenance: null as MaintenanceState | null,
  /** The site's time zone, in which every publishing date is chosen; null until /me is read. */
  siteTimeZone: null as string | null,
  counts: { posts: 0, notes: 0, pages: 0, projects: 0, media: 0, messages: 0 } as RailCounts,
};

const CAPABILITIES: Record<string, Role[]> = {
  editOthers: ["owner", "editor"],
  pagesProjects: ["owner", "editor"],
  menusTheme: ["owner", "editor"],
  uploadThemes: ["owner"],
  messages: ["owner", "editor"],
  settings: ["owner"],
  users: ["owner"],
};

/** Mirrors the server's role table for showing and hiding controls; the server still checks. */
export const can = (capability: keyof typeof CAPABILITIES): boolean => Boolean(session.me && CAPABILITIES[capability]?.includes(session.me.role));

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

/** Loads the signed-in person, or returns null when there is no session. */
export async function loadMe(): Promise<Me | null> {
  try {
    const data = await api.get<{ user: Me; mustAddPasskey: boolean; passkeyDeadline: string | null; passkeysForAll: boolean; siteTimeZone: string }>("/me");
    session.me = data.user;
    session.siteTimeZone = data.siteTimeZone;
    session.mustAddPasskey = data.mustAddPasskey;
    session.passkeyDeadline = data.passkeyDeadline;
    session.passkeysForAll = data.passkeysForAll;
    return session.me;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return (session.me = null);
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
    const data = await api.get<{ siteTimeZone: string }>("/me");
    if (data.siteTimeZone) session.siteTimeZone = data.siteTimeZone;
  } catch {
    // Keep the zone already held; a failed read is not a reason to fall back to the browser's zone.
  }
  return session.siteTimeZone;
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
  counts: { type: string; status: string; n: number }[];
  media: number;
  newMessages: number;
}

export async function loadCounts(): Promise<RailCounts> {
  const data = await api.get<DashboardCounts>("/dashboard");
  const byType = (type: string) => data.counts.filter((row) => row.type === type).reduce((sum, row) => sum + row.n, 0);
  session.counts = { posts: byType("post"), notes: byType("note"), pages: byType("page"), projects: byType("project"), media: data.media, messages: data.newMessages };
  return session.counts;
}

/** Applies the person's admin colours: light, dark or following the system. */
export function applyTheme(theme: AdminTheme): void {
  const dark = theme === "dark" || (theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
