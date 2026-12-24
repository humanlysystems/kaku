// The bundled themes as the admin needs to know them. What each theme offers (colour modes,
// accents, fonts, list layouts and their options, image shape, menu placement, text case, motion)
// comes from its own themes/<name>/theme.json, the same file the server validates appearance saves
// against, so the two cannot disagree. This file adds only what theme.json does not carry: the card
// wording, accent names, preview colours, layout tile drawings and the labels of layout options.

import ikiManifest from "../../../themes/iki/theme.json";
import maManifest from "../../../themes/ma/theme.json";
import minimalManifest from "../../../themes/minimal/theme.json";
import nightManifest from "../../../themes/night/theme.json";
import satoriManifest from "../../../themes/satori/theme.json";
import wallManifest from "../../../themes/wall/theme.json";
import stageManifest from "../../../themes/stage/theme.json";
import frontPageManifest from "../../../themes/front-page/theme.json";
import gazetteManifest from "../../../themes/gazette/theme.json";
import interviewManifest from "../../../themes/interview/theme.json";
import journalManifest from "../../../themes/journal/theme.json";
import panelManifest from "../../../themes/panel/theme.json";
import referenceManifest from "../../../themes/reference/theme.json";
import initialManifest from "../../../themes/initial/theme.json";
import railManifest from "../../../themes/rail/theme.json";
import folioManifest from "../../../themes/folio/theme.json";

export type BundledThemeName = "minimal" | "night" | "iki" | "ma" | "satori" | "wall" | "stage" | "front-page" | "gazette" | "interview" | "journal" | "panel" | "reference" | "initial" | "rail" | "folio";
/** A bundled theme, or an uploaded theme's version as the appearance setting stores it (src/theme-upload/keys.ts). */
export type ThemeName = BundledThemeName | `uploaded-${string}`;
export type ColourMode = "light" | "dark" | "auto";
export type MenuPlacement = "top" | "left" | "right" | "off";
/** Photo layouts and text layouts map to each other's first layout when the theme changes. */
export type LayoutKind = "photo" | "text";
/** The small drawing on a layout's choice tile and the shape of the Layouts preview. */
export type LayoutShape = "year-list" | "thumb-list" | "lines" | "numbered" | "cards" | "grid" | "masonry" | "offset" | "alternating";

export interface LayoutOption {
  /** The key stored in the section's layoutOptions. */
  key: string;
  label: string;
  /** The first value is the default. */
  values: { value: string | number; label: string }[];
}

export interface ThemeLayout {
  id: string;
  label: string;
  kind: LayoutKind;
  shape: LayoutShape;
  options: LayoutOption[];
}

export interface ThemeAccent {
  value: string;
  label: string;
}

export interface ThemeDefinition {
  name: ThemeName;
  label: string;
  /** The one line under the name on the theme card. */
  description: string;
  /** What the home page starts with, for the theme card. */
  homePage: string;
  modes: ColourMode[];
  defaultMode: ColourMode;
  /** The first accent is the default. */
  accents: ThemeAccent[];
  /** Font names exactly as theme.json lists them; the server accepts no others. */
  fonts: { heading: string[]; body: string[] };
  /** The theme.json categories the filter row counts (THEME_CATEGORIES in src/render/types.ts). */
  categories: string[];
  /** The first layout is the default for a new section. */
  layouts: ThemeLayout[];
  /** The crop the layouts use, such as "3:2" or "1:1", as theme.json writes it. */
  imageShape: string;
  noImage: "text-card" | "hide-image";
  menuDefault: MenuPlacement;
  textCase: "as-written" | "lower";
  motion: "none" | "fade-in";
  /** Colours and site name the preview tiles draw with; set as CSS variables at run time. */
  preview: { background: string; ink: string; accent: string; siteName: string; sideMenu: boolean; /** Behind the Style tab's sample text, where it is not the background above. */ paper?: string };
}

/** The fields of theme.json the admin reads; the full schema is ThemeManifest in src/render/types.ts. */
export interface ThemeManifestFile {
  name: string;
  categories?: string[];
  modes: ColourMode[];
  defaultMode: ColourMode;
  accents: string[];
  fonts: { heading: string[]; body: string[] };
  layouts: { id: string; label: string; kind: LayoutKind; options?: Record<string, readonly (string | number)[]> }[];
  imageShape: ThemeDefinition["imageShape"];
  noImage: ThemeDefinition["noImage"];
  menuDefault: MenuPlacement;
  textCase: ThemeDefinition["textCase"];
  motion: ThemeDefinition["motion"];
}

/** What the admin alone knows about a theme: its card, its preview and the drawings of its layouts. */
export interface ThemeExtras {
  manifest: ThemeManifestFile;
  description: string;
  homePage: string;
  preview: Omit<ThemeDefinition["preview"], "accent">;
  /** The drawing for each layout id; a layout missing here draws as plain lines. */
  shapes: Record<string, LayoutShape>;
}

/** Names for the swatches' tooltips, by colour; an accent missing here is named by its value. */
const ACCENT_NAMES: Record<string, string> = {
  "#C2410C": "Orange",
  "#1D4ED8": "Blue",
  "#1F6B37": "Green",
  "#1D1D1F": "Ink",
  "#F97362": "Coral",
  "#F5B83D": "Amber",
  "#5EC2B7": "Teal",
  "#A78BFA": "Violet",
  "#A8432B": "Rust",
  "#1A1A1A": "Ink",
  "#7A5C3E": "Walnut",
  "#2F4A3A": "Forest",
  "#111111": "Ink",
  "#B4532A": "Terracotta",
  "#2E5E8C": "Blue",
  "#5A6B3B": "Olive",
  "#E2B43F": "Gold",
  "#7FB8A4": "Sage",
  "#D98C6C": "Clay",
  "#B9A6E8": "Lavender",
};

/** Labels for layout options and their values; an option or value missing here shows as stored. */
const OPTION_LABELS: Record<string, { label: string; values: Record<string, string> }> = {
  columns: { label: "Columns", values: {} },
  imageSide: { label: "Photo side", values: { alternate: "Alternate", left: "Left", right: "Right" } },
};

const layoutOptions = (options: Record<string, readonly (string | number)[]> = {}): LayoutOption[] =>
  Object.entries(options).map(([key, values]) => ({
    key,
    label: OPTION_LABELS[key]?.label ?? key,
    values: values.map((value) => ({ value, label: OPTION_LABELS[key]?.values[String(value)] ?? String(value) })),
  }));

export function definition(name: ThemeName, extras: ThemeExtras): ThemeDefinition {
  const { manifest } = extras;
  const accents = manifest.accents.map((value) => ({ value, label: ACCENT_NAMES[value.toUpperCase()] ?? value }));
  return {
    name,
    label: manifest.name,
    description: extras.description,
    homePage: extras.homePage,
    modes: manifest.modes,
    defaultMode: manifest.defaultMode,
    accents,
    fonts: manifest.fonts,
    categories: manifest.categories ?? [],
    layouts: manifest.layouts.map((item) => ({ id: item.id, label: item.label, kind: item.kind, shape: extras.shapes[item.id] ?? "lines", options: layoutOptions(item.options) })),
    imageShape: manifest.imageShape,
    noImage: manifest.noImage,
    menuDefault: manifest.menuDefault,
    textCase: manifest.textCase,
    motion: manifest.motion,
    // The preview's accent is the theme's default accent, so a tile matches a fresh install.
    preview: { ...extras.preview, accent: accents[0]?.value ?? extras.preview.ink },
  };
}

// The JSON imports type their unions as plain strings; the casts restore them, as themes/manifests.ts
// does for the server.
export const THEMES: ThemeDefinition[] = [
  definition("minimal", {
    manifest: minimalManifest as ThemeManifestFile,
    description: "Text-first, posts by year",
    homePage: "Intro, latest posts, projects",
    preview: { background: "#FFFFFF", ink: "#1D1D1F", siteName: "Your Site", sideMenu: false, paper: "#FBFAF7" },
    shapes: { "year-list": "year-list", cards: "cards", masonry: "masonry" },
  }),
  definition("night", {
    manifest: nightManifest as ThemeManifestFile,
    description: "Dark magazine, photo cards",
    homePage: "Latest stories as photo cards",
    preview: { background: "#0E1220", ink: "#F1F2F6", siteName: "Your Site", sideMenu: false },
    shapes: { "photo-cards": "cards", "thumb-list": "thumb-list" },
  }),
  definition("iki", {
    manifest: ikiManifest as ThemeManifestFile,
    description: "Editorial, photo-led",
    homePage: "Lead story, latest stories",
    preview: { background: "#FAF8F5", ink: "#1A1A1A", siteName: "YOUR SITE", sideMenu: false },
    shapes: { alternating: "alternating", "photo-grid": "grid" },
  }),
  definition("ma", {
    manifest: maManifest as ThemeManifestFile,
    description: "Airy portfolio, projects first",
    homePage: "Intro, then projects",
    preview: { background: "#FFFFFF", ink: "#111111", siteName: "YOUR SITE", sideMenu: true },
    shapes: { "offset-grid": "offset", alternating: "alternating", "journal-list": "lines" },
  }),
  definition("satori", {
    manifest: satoriManifest as ThemeManifestFile,
    description: "Typewriter type, gold accent",
    homePage: "Intro, numbered sections",
    preview: { background: "#07060A", ink: "#EEE4CF", siteName: "yoursite_", sideMenu: false },
    shapes: { "numbered-list": "numbered", "plain-list": "lines" },
  }),
  definition("wall", {
    manifest: wallManifest as ThemeManifestFile,
    description: "Photos hung in three uneven columns",
    homePage: "A wall of the newest photos",
    preview: { background: "#EDEEEB", ink: "#1B1C1A", siteName: "Your Site", sideMenu: true },
    shapes: { wall: "offset" },
  }),
  definition("stage", {
    manifest: stageManifest as ThemeManifestFile,
    description: "Square photo index with crop marks",
    homePage: "The newest posts as a square grid",
    preview: { background: "#E2E2DF", ink: "#141414", siteName: "Your Site", sideMenu: false },
    shapes: { grid: "grid", lines: "lines" },
  }),
  definition("front-page", {
    manifest: frontPageManifest as ThemeManifestFile,
    description: "Magazine front with a tall lead story",
    homePage: "Newest post as a tall lead, then lists",
    preview: { background: "#FFFFFF", ink: "#231F20", siteName: "Your Site", sideMenu: false },
    shapes: { front: "thumb-list", notes: "lines" },
  }),
  definition("gazette", {
    manifest: gazetteManifest as ThemeManifestFile,
    description: "A weekly's front page, ruled in black",
    homePage: "Name across the top, then a lead story",
    preview: { background: "#FCFCF9", ink: "#000000", siteName: "Your Site", sideMenu: false },
    shapes: { grid: "grid", rows: "thumb-list", lines: "lines" },
  }),
  definition("interview", {
    manifest: interviewManifest as ThemeManifestFile,
    description: "Conversations on grid paper, one ink",
    homePage: "Headline, intro and the latest card",
    preview: { background: "#F5F7F6", ink: "#1D2B4F", siteName: "Your Site", sideMenu: false },
    shapes: { rows: "lines", prints: "grid" },
  }),
  definition("journal", {
    manifest: journalManifest as ThemeManifestFile,
    description: "Friendly blog, rounded cards",
    homePage: "Name, topics, lead story, cards",
    preview: { background: "#F4F7F5", ink: "#1D2B2C", siteName: "Your Site", sideMenu: false },
    shapes: { cards: "cards", list: "lines" },
  }),
  definition("panel", {
    manifest: panelManifest as ThemeManifestFile,
    description: "Thick outlines laid out as a comic page",
    homePage: "Hero line, intro bubble, panels",
    preview: { background: "#FFFFFF", ink: "#1B1530", siteName: "Your Site", sideMenu: false },
    shapes: { panels: "grid", "year-list": "year-list" },
  }),
  definition("reference", {
    manifest: referenceManifest as ThemeManifestFile,
    description: "A personal encyclopedia",
    homePage: "Introduction, then an index of sections",
    preview: { background: "#FAFBF9", ink: "#1C2320", siteName: "Your Site", sideMenu: false },
    shapes: { index: "lines", thumbnails: "thumb-list" },
  }),
  definition("initial", {
    manifest: initialManifest as ThemeManifestFile,
    description: "Printed in one ink, with letter tiles",
    homePage: "Initial tile and name, latest posts",
    preview: { background: "#FFFFFF", ink: "#2433C9", siteName: "Your Site", sideMenu: false },
    shapes: { letters: "thumb-list", index: "lines", grid: "grid" },
  }),
  definition("rail", {
    manifest: railManifest as ThemeManifestFile,
    description: "Everything by year, turned up a rail",
    homePage: "Intro sentence, then the year list",
    preview: { background: "#F3F4F6", ink: "#17181C", siteName: "Your Site", sideMenu: false },
    shapes: { "year-list": "year-list" },
  }),
  definition("folio", {
    manifest: folioManifest as ThemeManifestFile,
    description: "The site set as a small book",
    homePage: "A table of contents in parts",
    preview: { background: "#EFEFEC", ink: "#1F1E1C", siteName: "YOUR SITE", sideMenu: false },
    shapes: { contents: "lines" },
  }),
];

const FALLBACK_THEME = THEMES[0]!;

/** The current version of each uploaded theme, as GET /appearance/themes last listed them (src/components/uploaded-themes.ts). */
let uploadedThemes: ThemeDefinition[] = [];

export const registerUploadedThemes = (themes: ThemeDefinition[]): void => void (uploadedThemes = themes);

/** Every theme a card offers: the bundled ones, then the uploaded ones. */
export const allThemes = (): ThemeDefinition[] => [...THEMES, ...uploadedThemes];

export const themeByName = (name: string): ThemeDefinition => allThemes().find((theme) => theme.name === name) ?? FALLBACK_THEME;

/** A layout id from any theme, for labels and kinds of layouts the active theme does not offer. */
export const anyLayout = (id: string): ThemeLayout | undefined => allThemes().flatMap((theme) => theme.layouts).find((item) => item.id === id);

export const MODE_LABEL: Record<ColourMode, string> = { light: "Light", dark: "Dark", auto: "Automatic" };

/** "Dark only" or "Light only" for a one-mode theme, null when the theme offers a choice. */
export const singleModeLabel = (theme: ThemeDefinition): string | null => (theme.modes.length === 1 ? `${MODE_LABEL[theme.modes[0]!]} only` : null);

/** The site page and screen size a theme preview opens with; home on a desktop unless given. */
export interface PreviewView {
  page: string;
  phone: boolean;
}

/** The admin address of the theme preview (ThemePreview mockup) for a theme, page and screen size. */
export function themePreviewPath(name: ThemeName, view: PreviewView = { page: "/", phone: false }): string {
  const query = new URLSearchParams({ ...(view.page !== "/" ? { page: view.page } : {}), ...(view.phone ? { screen: "phone" } : {}) }).toString();
  return `/appearance/preview/${name}${query ? `?${query}` : ""}`;
}

/** The default values of a layout's options, for a section that switches to it. */
export const defaultLayoutOptions = (item: ThemeLayout): Record<string, string | number> => Object.fromEntries(item.options.map((option) => [option.key, option.values[0]!.value]));
