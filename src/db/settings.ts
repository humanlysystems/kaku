// Site settings, stored as one JSON row per group. Each group has typed defaults; a stored row is
// merged over them, so a setting added in a later release reads its default until someone saves it.

import type { HomeBlock } from "../../themes/home";
import { sessionLimitsOf } from "../auth/session-limits";
import { DEFAULT_ADMIN_PATH, DEFAULT_FEED_ITEMS, type FEED_ITEM_CHOICES, SESSION } from "../config";
import { nowIso } from "../lib/time";
import { DEFAULT_PHOTOS, FRAME_COLOURS, PHOTO_FRAMES, type PhotoSettings } from "../render/style-variables";
import type { StyleChoices } from "../render/theme-style";
import type { ThemeOptionValues } from "../render/theme-options";
import type { SqlCondition } from "./audit";
import { themeChoicesKey, type UploadedThemeKey } from "../theme-upload/keys";

export interface Section {
  /** The list's address, such as /blog. */
  path: string;
  name: string;
  /** A line about the section; themes show it under the list's title. Missing in sections saved before descriptions existed. */
  description?: string;
  /** What the section lists. */
  type: "post" | "project";
  layout: string;
  layoutOptions: Record<string, string | number>;
  perPage: number | null;
  showCovers: boolean;
  showExcerpts: boolean;
  showDates: boolean;
}

/** The share buttons Settings › Reading offers, in the order themes draw them. */
export const SHARE_BUTTONS = ["copy", "facebook", "x", "linkedin", "bluesky", "threads", "pinterest", "reddit", "email", "native"] as const;
export type ShareButton = (typeof SHARE_BUTTONS)[number];

/** Share buttons on entry pages (Settings › Reading › Sharing). Each button is a plain link. */
export interface SharingSettings {
  enabled: boolean;
  /** Under the title, below the post, or both. */
  placement: "title" | "end" | "both";
  buttons: ShareButton[];
  /** Sections whose entries show no buttons. Kept as the ones turned off, so a section added later shows them. */
  hiddenSections: string[];
  /** Whether pages show the buttons too. */
  pages: boolean;
}

/** What site search can cover (Settings › Reading › Search). */
export const SEARCH_TYPES = ["post", "page", "project"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

/** Site search (SettingsReadingSearch mockup): on by default, covering every kind of entry. */
export interface SearchSettings {
  enabled: boolean;
  covers: SearchType[];
}


export type { HomeBlock };
export { FRAME_COLOURS, PHOTO_FRAMES };
export type { PhotoSettings };

/**
 * What the home page shows (SettingsReading mockup), as in WordPress's Reading settings: one section's
 * latest posts as a list with later pages, one static page, or the owner's own mix of blocks.
 */
export type HomeShows = { kind: "latest"; section: string } | { kind: "page"; entryId: string } | { kind: "mix" };

export interface SettingsGroups {
  general: {
    title: string;
    tagline: string;
    language: string;
    timeZone: string;
    dateFormat: "d MMMM yyyy" | "MMMM d, yyyy" | "yyyy-MM-dd";
    iconMediaId: string | null;
    contactEmail: string;
    /** Handles without the address part, such as "yoursite" for GitHub or "@name@server" for Mastodon. */
    social: Partial<Record<SocialNetwork, string>>;
    ownerName: string;
    intro: string;
  };
  reading: {
    postsPerPage: number;
    readingTime: boolean;
    feedContent: "full" | "excerpt";
    /** Posts in each feed, newest first. Missing in settings published before it existed, which had 20. */
    feedItems?: (typeof FEED_ITEM_CHOICES)[number];
    sections: Section[];
    home: HomeBlock[];
    /** Missing in settings saved before it existed; homeShowsOf reads those from home. */
    homeShows?: HomeShows;
    comments: {
      enabled: boolean;
      closeAfterDays: 0 | 30 | 90 | 365;
      holdFirst: "always" | "none";
      nestDepth: 0 | 2 | 3 | 4 | 5;
      notifyOwners: boolean;
    };
    sharing: SharingSettings;
    search: SearchSettings;
  };
  seo: {
    /** The home page's title in search results; empty falls back to the site title. */
    searchTitle: string;
    /** Used by pages without a description of their own. */
    defaultDescription: string;
    /** Shared when a page has no cover. */
    shareImageMediaId: string | null;
    answerEngines: boolean;
    trainingCrawlers: boolean;
    /** Publish llms.txt and llms-full.txt. */
    llmsTxt: boolean;
    llmsSummary: string;
    noindex: boolean;
    googleVerification: string;
    bingVerification: string;
  };
  email: {
    /** The contact form on /contact. */
    contactForm: boolean;
    /** The owner or editor who gets new messages by email; null sends them to every owner. */
    notifyUserId: string | null;
    translateMessages: boolean;
  };
  appearance: {
    /** A bundled theme's name, or an uploaded theme's exact version (src/theme-upload/keys.ts). */
    theme: ThemeKey;
    mode: "light" | "dark" | "auto";
    accent: string;
    headingFont: string;
    bodyFont: string;
    textSize: "small" | "medium" | "large";
    roundedImages: boolean;
    menuPlacement: "top" | "left" | "right" | "off";
    footerText: string;
    showCredit: boolean;
    showSocial: boolean;
    /** Post and page text: left, or justified with hyphenation on screens wider than a phone. */
    textAlign: "left" | "justify";
    photos: PhotoSettings;
    /** The owner's own colours and type for this theme. Left out while the theme is as its author made it. */
    styles?: StyleChoices;
    /** What the owner set of the options this theme declares. Left out while all are at the theme's own values. */
    themeOptions?: ThemeOptionValues;
  };
  privacy: {
    /** Publish the generated policy at /privacy and link it from the footer. */
    policy: boolean;
    /** The owner's own plain text, added to the end of the policy. */
    ownText: string;
    /** Ask each visitor once whether they accept cookies. */
    cookieNotice: boolean;
    cookieText: string;
  };
  security: {
    adminPath: string;
    ownerEmailCodes: boolean;
    /** Everyone adds a passkey before anything else in the admin. Turns codes for owners off. */
    requirePasskeys: boolean;
    newDeviceEmail: boolean;
    /** Minutes without activity before anyone is signed out; one of SESSION.idleMinuteChoices. */
    sessionIdleMinutes: number;
    /** Hours before everyone signs in again, even while working; one of SESSION.maxHourChoices. */
    sessionMaxHours: number;
  };
  integrations: {
    support: SupportLink | null;
    webAnalyticsToken: string;
    /** Google Analytics' measurement ID, such as G-ABC123DEF4; empty when off. */
    googleAnalyticsId: string;
    newsletter: boolean;
    /** The Cloudflare account the dashboard reads visits and usage from; empty until a token is saved. */
    cloudflareAccountId: string;
    ai: { provider: AiProvider; model: string; baseUrl: string } | null;
    aiSpam: { comments: boolean; messages: boolean };
    akismet: { comments: boolean; messages: boolean };
  };
}

export const SUPPORT_PROVIDERS = ["buymeacoffee", "kofi", "paypal", "stripe", "razorpay"] as const;
export type SupportProvider = (typeof SUPPORT_PROVIDERS)[number];

/** Where a page name becomes an address, for the services that give each person a page. */
export const SUPPORT_PAGE_BASES: Partial<Record<SupportProvider, string>> = { buymeacoffee: "https://buymeacoffee.com/", kofi: "https://ko-fi.com/", paypal: "https://paypal.me/" };

/** The page name in a support address; empty for a pasted payment link, as SupportLink.username is. */
export function supportPageName(provider: SupportProvider, url: string): string {
  const base = SUPPORT_PAGE_BASES[provider];
  return base && url.startsWith(base) ? url.slice(base.length) : "";
}

/** The support button from Integrations › Manage. `url` is the full https address the button opens. */
export interface SupportLink {
  provider: SupportProvider;
  /** The page name for Buy Me a Coffee, Ko-fi and PayPal.me; empty for pasted Stripe and Razorpay links. */
  username: string;
  url: string;
  buttonText: string;
  placement: "end-of-post" | "block-only";
  enabled: boolean;
}

export const SOCIAL_NETWORKS = ["github", "mastodon", "linkedin", "instagram", "facebook", "x", "bluesky", "threads", "tumblr", "youtube"] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export const THEME_NAMES = ["minimal", "night", "iki", "ma", "satori", "wall", "stage", "gazette", "front-page", "interview", "reference", "journal", "panel", "initial", "rail", "folio", "index", "tack", "graphite", "square", "byline", "facet", "dusk", "desk", "margin", "spread", "totem", "pane", "patch", "leaf", "silver", "postcard", "trail", "folder", "mount", "quire", "corridor", "arcana", "dashline"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];
export type ThemeKey = ThemeName | UploadedThemeKey;
export const AI_PROVIDERS = ["workers-ai", "claude", "openai", "grok", "gemini", "ollama-cloud", "custom"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export type SettingsGroup = keyof SettingsGroups;

export const DEFAULT_SETTINGS: SettingsGroups = {
  general: {
    title: "My site",
    tagline: "",
    language: "en",
    timeZone: "UTC",
    dateFormat: "d MMMM yyyy",
    iconMediaId: null,
    contactEmail: "",
    social: {},
    ownerName: "",
    intro: "",
  },
  reading: {
    postsPerPage: 10,
    readingTime: true,
    feedContent: "full",
    feedItems: DEFAULT_FEED_ITEMS,
    sections: [
      { path: "/blog", name: "Blog", type: "post", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
    ],
    // No homeShows here: a stored home without one is read by homeShowsOf, which a default would hide.
    home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }],
    comments: { enabled: true, closeAfterDays: 0, holdFirst: "always", nestDepth: 5, notifyOwners: true },
    // Off, as in WordPress and Ghost: a site shows share buttons only once its owner turns them on.
    sharing: { enabled: false, placement: "end", buttons: ["copy", "facebook", "x", "linkedin", "bluesky", "pinterest", "email", "native"], hiddenSections: [], pages: false },
    // On, as in WordPress: every site has a search page from the start.
    search: { enabled: true, covers: ["post", "page", "project"] },
  },
  seo: {
    searchTitle: "",
    defaultDescription: "",
    shareImageMediaId: null,
    answerEngines: true,
    trainingCrawlers: false,
    llmsTxt: true,
    llmsSummary: "",
    noindex: false,
    googleVerification: "",
    bingVerification: "",
  },
  email: { contactForm: true, notifyUserId: null, translateMessages: true },
  appearance: {
    theme: "minimal",
    mode: "auto",
    accent: "#C2410C",
    headingFont: "Charter",
    bodyFont: "Charter",
    textSize: "medium",
    roundedImages: false,
    menuPlacement: "top",
    footerText: "",
    showCredit: true,
    showSocial: true,
    textAlign: "left",
    photos: DEFAULT_PHOTOS,
  },
  // Both off: whether a site shows a policy or a notice is its owner's decision.
  privacy: { policy: false, ownText: "", cookieNotice: false, cookieText: "This site uses cookies to count visits. You can accept or decline them." },
  security: { adminPath: DEFAULT_ADMIN_PATH, ownerEmailCodes: false, requirePasskeys: false, newDeviceEmail: true, sessionIdleMinutes: SESSION.idleMinutes, sessionMaxHours: SESSION.maxHours },
  integrations: {
    support: null,
    webAnalyticsToken: "",
    googleAnalyticsId: "",
    newsletter: false,
    cloudflareAccountId: "",
    ai: null,
    aiSpam: { comments: false, messages: false },
    akismet: { comments: false, messages: false },
  },
};

/**
 * A group as stored, over its defaults. Reading also gets its home page choice worked out when the
 * stored row has none (homeShowsOf), so every reader sees the same choice.
 */
function withDefaults<G extends SettingsGroup>(group: G, stored: object | null): SettingsGroups[G] {
  const value = { ...DEFAULT_SETTINGS[group], ...(stored ?? {}) } as SettingsGroups[G];
  // Settings shows, and saves again, the limits that are in force.
  if (group === "security") return { ...value, ...sessionLimitsOf(value as SettingsGroups["security"]) };
  if (group !== "reading") return value;
  const reading = value as SettingsGroups["reading"];
  return { ...reading, homeShows: homeShowsOf(reading) } as SettingsGroups[G];
}

export async function readSettings<G extends SettingsGroup>(db: D1Database, group: G): Promise<SettingsGroups[G]> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(group).first<{ value_json: string }>();
  return withDefaults(group, row ? (JSON.parse(row.value_json) as object) : null);
}

export async function readAllSettings(db: D1Database): Promise<SettingsGroups> {
  const { results } = await db.prepare("SELECT key, value_json FROM settings").all<{ key: string; value_json: string }>();
  const stored = new Map(results.map((row) => [row.key, JSON.parse(row.value_json) as object]));
  const all = {} as Record<SettingsGroup, unknown>;
  for (const group of Object.keys(DEFAULT_SETTINGS) as SettingsGroup[]) all[group] = withDefaults(group, stored.get(group) ?? null);
  return all as SettingsGroups;
}

/** The group's row exactly as stored, for replaceSettingsStatement; null while the defaults are in use. */
export const storedSettings = async (db: D1Database, group: SettingsGroup): Promise<string | null> =>
  (await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(group).first<{ value_json: string }>())?.value_json ?? null;

/** A group together with its row as stored, for a save that changes part of the group and keeps the rest. */
export interface HeldSettings<G extends SettingsGroup> {
  stored: string | null;
  value: SettingsGroups[G];
}

export async function holdSettings<G extends SettingsGroup>(db: D1Database, group: G): Promise<HeldSettings<G>> {
  const stored = await storedSettings(db, group);
  return { stored, value: withDefaults(group, stored === null ? null : (JSON.parse(stored) as object)) };
}

/**
 * Writes a group only while its row is still `expected` (from storedSettings). Otherwise the value is
 * NULL, which the column refuses, and that error undoes the whole batch this is in; isSettingsConflict
 * recognises it. A condition on this statement alone would leave the rest of the batch in place.
 * `onlyIf` is one more thing that must still hold, such as the key a switch depends on.
 */
export const replaceSettingsStatement = <G extends SettingsGroup>(db: D1Database, group: G, expected: string | null, value: SettingsGroups[G], userId: string, onlyIf: SqlCondition = { sql: "1", bindings: [] }): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at, updated_by)
       SELECT ?, CASE WHEN (SELECT value_json FROM settings WHERE key = ?) IS ? AND (${onlyIf.sql}) THEN ? END, ?, ? WHERE true
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(group, group, expected, ...onlyIf.bindings, JSON.stringify(value), nowIso(), userId);

/**
 * Fails the batch it is in, the way replaceSettingsStatement does, when the group's row is no longer
 * `expected`, and otherwise leaves the row as it is. A change that reads a group and decides it need
 * not write it (removing a font no menu uses) still depends on that read, so a concurrent save of the
 * group undoes it rather than slipping in between.
 */
export const settingsUnchangedStatement = (db: D1Database, group: SettingsGroup, expected: string | null): D1PreparedStatement =>
  db.prepare("UPDATE settings SET value_json = CASE WHEN value_json IS ? THEN value_json END WHERE key = ?").bind(expected, group);

/** The same for one menu, whose row is `expected` (null while the menu has never been saved). */
export const replaceMenuStatement = (db: D1Database, location: string, expected: string | null, itemsJson: string, userId: string): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO menus (location, items_json, updated_at, updated_by)
       SELECT ?, CASE WHEN (SELECT items_json FROM menus WHERE location = ?) IS ? THEN ? END, ?, ? WHERE true
       ON CONFLICT (location) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(location, location, expected, itemsJson, nowIso(), userId);

export const isSettingsConflict = (error: unknown): boolean => error instanceof Error && /NOT NULL constraint failed: (?:settings\.value_json|menus\.items_json)/.test(error.message);

export const writeSettingsStatement = <G extends SettingsGroup>(db: D1Database, group: G, value: SettingsGroups[G], userId: string | null): D1PreparedStatement =>
  db
    .prepare("INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
    .bind(group, JSON.stringify(value), nowIso(), userId);

/** The family names of the uploaded fonts, which work in every theme. */
export const uploadedFontFamilies = async (db: D1Database): Promise<string[]> => (await db.prepare("SELECT family FROM fonts").all<{ family: string }>()).results.map((row) => row.family);

/** What the owner chose in one theme. It is kept while another theme is active and is back on return. */
export interface ThemeChoices extends Pick<SettingsGroups["appearance"], "mode" | "accent" | "headingFont" | "bodyFont" | "styles" | "themeOptions"> {
  /** By section address. */
  layouts: Record<string, Pick<Section, "layout" | "layoutOptions">>;
}

/** The settings row for ThemeChoices, by themeChoicesKey. It is no settings group: no screen saves it as a whole. */
const THEME_CHOICES_ROW = "theme_choices";

export const readThemeChoices = async (db: D1Database): Promise<Record<string, ThemeChoices>> =>
  JSON.parse((await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(THEME_CHOICES_ROW).first<{ value_json: string }>())?.value_json ?? "{}") as Record<string, ThemeChoices>;

/** Keeps the choices of the theme being left. It writes that one theme's entry, so it never undoes another's. */
export function keepThemeChoicesStatement(db: D1Database, appearance: SettingsGroups["appearance"], sections: Section[], userId: string): D1PreparedStatement {
  const { mode, accent, headingFont, bodyFont, styles, themeOptions } = appearance;
  const choices: ThemeChoices = { mode, accent, headingFont, bodyFont, ...(styles ? { styles } : {}), ...(themeOptions ? { themeOptions } : {}), layouts: Object.fromEntries(sections.map(({ path, layout, layoutOptions }) => [path, { layout, layoutOptions }])) };
  return db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?1, json_set('{}', ?2, json(?3)), ?4, ?5)
       ON CONFLICT (key) DO UPDATE SET value_json = json_set(value_json, ?2, json(?3)), updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(THEME_CHOICES_ROW, `$."${themeChoicesKey(appearance.theme)}"`, JSON.stringify(choices), nowIso(), userId);
}

/**
 * What a site's home page shows. Settings saved before the choice existed have none: there, a home
 * of one page block was the "one page" choice, and anything else a mix of blocks.
 */
export function homeShowsOf(reading: Pick<SettingsGroups["reading"], "home" | "homeShows">): HomeShows {
  if (reading.homeShows) return reading.homeShows;
  const [only, ...more] = reading.home;
  return only?.kind === "page" && more.length === 0 ? { kind: "page", entryId: only.entryId } : { kind: "mix" };
}
