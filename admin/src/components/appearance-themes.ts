// The five bundled themes as the admin needs to know them: what each card says, which colour modes,
// accents, fonts and list layouts each one offers, and the colours its preview tiles draw with.
//
// Deferred: the admin does not read themes/<name>/theme.json yet. This static catalogue, taken from
// docs/design.md ("Themes"), docs/design/themes and those theme.json files, stands in for them; once
// the server sends each theme's theme.json, the admin reads these fields from there and this file
// keeps only what the admin alone needs (card wording and preview colours).

export type ThemeName = "minimal" | "night" | "iki" | "ma" | "satori";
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
  /** Font names as the appearance validator in src/api/settings.ts accepts them. */
  fonts: { heading: string[]; body: string[] };
  /** The first layout is the default for a new section. */
  layouts: ThemeLayout[];
  imageShape: "3:2" | "3:4" | "4:5";
  noImage: "text-card" | "hide-image";
  menuDefault: MenuPlacement;
  textCase: "as-written" | "lower";
  motion: "none" | "fade-in";
  /** Colours and site name the preview tiles draw with; set as CSS variables at run time. */
  preview: { background: string; ink: string; accent: string; siteName: string; sideMenu: boolean };
}

const COLUMNS: LayoutOption = { key: "columns", label: "Columns", values: [{ value: 2, label: "2" }, { value: 3, label: "3" }] };
const PHOTO_SIDE: LayoutOption = {
  key: "imageSide",
  label: "Photo side",
  values: [
    { value: "alternate", label: "Alternate" },
    { value: "left", label: "Left" },
    { value: "right", label: "Right" },
  ],
};

const layout = (id: string, label: string, kind: LayoutKind, shape: LayoutShape, options: LayoutOption[] = []): ThemeLayout => ({ id, label, kind, shape, options });

// Deferred: Night, Iki, Ma and Satori declare fonts in theme.json (Playfair Display, Bodoni Moda,
// Lora, Jost, Courier Prime) that the appearance validator in src/api/settings.ts does not accept
// yet, so each offers the closest fonts from the validator's list until it does.
export const THEMES: ThemeDefinition[] = [
  {
    name: "minimal",
    label: "Minimal",
    description: "Text-first, posts by year",
    homePage: "Intro, latest posts, projects",
    modes: ["light", "dark", "auto"],
    defaultMode: "auto",
    accents: [
      { value: "#C2410C", label: "Orange" },
      { value: "#1D4ED8", label: "Blue" },
      { value: "#1F6B37", label: "Green" },
      { value: "#1D1D1F", label: "Ink" },
    ],
    fonts: { heading: ["Charter", "IBM Plex Sans"], body: ["Charter", "IBM Plex Sans"] },
    layouts: [layout("year-list", "List by year", "text", "year-list"), layout("cards", "Cards", "photo", "cards", [COLUMNS]), layout("masonry", "Masonry", "photo", "masonry")],
    imageShape: "3:2",
    noImage: "text-card",
    menuDefault: "top",
    textCase: "as-written",
    motion: "none",
    preview: { background: "#FFFFFF", ink: "#1D1D1F", accent: "#C2410C", siteName: "Your Site", sideMenu: false },
  },
  {
    name: "night",
    label: "Night",
    description: "Dark magazine, photo cards",
    homePage: "Latest stories as photo cards",
    modes: ["dark"],
    defaultMode: "dark",
    accents: [
      { value: "#F97362", label: "Coral" },
      { value: "#F5B83D", label: "Amber" },
      { value: "#5EC2B7", label: "Teal" },
      { value: "#A78BFA", label: "Violet" },
    ],
    fonts: { heading: ["IBM Plex Serif", "Charter"], body: ["IBM Plex Sans", "Charter"] },
    layouts: [layout("photo-cards", "Photo cards", "photo", "cards"), layout("thumb-list", "List with thumbnails", "text", "thumb-list")],
    imageShape: "3:2",
    noImage: "text-card",
    menuDefault: "top",
    textCase: "as-written",
    motion: "none",
    preview: { background: "#0E1220", ink: "#F1F2F6", accent: "#F97362", siteName: "Your Site", sideMenu: false },
  },
  {
    name: "iki",
    label: "Iki",
    description: "Editorial, photo-led",
    homePage: "Lead story, latest stories",
    modes: ["light"],
    defaultMode: "light",
    accents: [
      { value: "#A8432B", label: "Rust" },
      { value: "#1A1A1A", label: "Ink" },
      { value: "#7A5C3E", label: "Walnut" },
      { value: "#2F4A3A", label: "Forest" },
    ],
    fonts: { heading: ["IBM Plex Serif", "Charter"], body: ["Charter", "IBM Plex Sans"] },
    layouts: [layout("alternating", "Alternating", "photo", "alternating", [PHOTO_SIDE]), layout("photo-grid", "Photo grid", "photo", "grid")],
    imageShape: "3:4",
    noImage: "hide-image",
    menuDefault: "top",
    textCase: "as-written",
    motion: "none",
    preview: { background: "#FAF8F5", ink: "#1A1A1A", accent: "#A8432B", siteName: "YOUR SITE", sideMenu: false },
  },
  {
    name: "ma",
    label: "Ma",
    description: "Airy portfolio, projects first",
    homePage: "Intro, then projects",
    modes: ["light"],
    defaultMode: "light",
    accents: [{ value: "#1D1D1F", label: "Ink" }],
    fonts: { heading: ["IBM Plex Sans"], body: ["IBM Plex Sans", "Charter"] },
    layouts: [layout("offset-grid", "Offset grid", "photo", "offset"), layout("alternating", "Alternating", "photo", "alternating"), layout("journal-list", "Journal list", "text", "lines")],
    imageShape: "4:5",
    noImage: "hide-image",
    menuDefault: "left",
    textCase: "as-written",
    motion: "fade-in",
    preview: { background: "#FFFFFF", ink: "#111111", accent: "#1D1D1F", siteName: "YOUR SITE", sideMenu: true },
  },
  {
    name: "satori",
    label: "Satori",
    description: "Typewriter type, gold accent",
    homePage: "Intro, numbered sections",
    modes: ["dark"],
    defaultMode: "dark",
    accents: [{ value: "#D4A23A", label: "Gold" }],
    fonts: { heading: ["IBM Plex Mono", "Charter"], body: ["IBM Plex Mono"] },
    layouts: [layout("numbered-list", "Numbered list", "text", "numbered"), layout("plain-list", "Plain list", "text", "lines")],
    imageShape: "3:2",
    noImage: "hide-image",
    menuDefault: "top",
    textCase: "lower",
    motion: "none",
    preview: { background: "#07060A", ink: "#EEE4CF", accent: "#D4A23A", siteName: "yoursite_", sideMenu: false },
  },
];

const FALLBACK_THEME = THEMES[0]!;

export const themeByName = (name: string): ThemeDefinition => THEMES.find((theme) => theme.name === name) ?? FALLBACK_THEME;

/** A layout id from any theme, for labels and kinds of layouts the active theme does not offer. */
export const anyLayout = (id: string): ThemeLayout | undefined => THEMES.flatMap((theme) => theme.layouts).find((item) => item.id === id);

export const MODE_LABEL: Record<ColourMode, string> = { light: "Light", dark: "Dark", auto: "Automatic" };

/** "Dark only" or "Light only" for a one-mode theme, null when the theme offers a choice. */
export const singleModeLabel = (theme: ThemeDefinition): string | null => (theme.modes.length === 1 ? `${MODE_LABEL[theme.modes[0]!]} only` : null);

/** The default values of a layout's options, for a section that switches to it. */
export const defaultLayoutOptions = (item: ThemeLayout): Record<string, string | number> => Object.fromEntries(item.options.map((option) => [option.key, option.values[0]!.value]));
