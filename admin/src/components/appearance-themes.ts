// The bundled themes as the admin needs to know them. What each theme offers (colour modes,
// accents, fonts, list layouts and their options, image shape, menu placement, text case, motion)
// comes from its own themes/<name>/theme.json, the same file the server validates appearance saves
// against, so the two cannot disagree. This file adds only what theme.json does not carry: the card
// wording, accent names, preview colours, layout tile drawings and the labels of layout options.

import type { ThemeStyle } from "../../../src/render/theme-style";
import type { ThemeOption } from "../../../src/render/theme-options";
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
import quireThemeManifest from "../../../themes/quire/theme.json";
import corridorThemeManifest from "../../../themes/corridor/theme.json";
import arcanaThemeManifest from "../../../themes/arcana/theme.json";
import dashlineThemeManifest from "../../../themes/dashline/theme.json";
import mountThemeManifest from "../../../themes/mount/theme.json";
import folderThemeManifest from "../../../themes/folder/theme.json";
import trailThemeManifest from "../../../themes/trail/theme.json";
import postcardThemeManifest from "../../../themes/postcard/theme.json";
import silverThemeManifest from "../../../themes/silver/theme.json";
import leafThemeManifest from "../../../themes/leaf/theme.json";
import patchThemeManifest from "../../../themes/patch/theme.json";
import paneThemeManifest from "../../../themes/pane/theme.json";
import totemThemeManifest from "../../../themes/totem/theme.json";
import spreadThemeManifest from "../../../themes/spread/theme.json";
import marginThemeManifest from "../../../themes/margin/theme.json";
import deskThemeManifest from "../../../themes/desk/theme.json";
import duskThemeManifest from "../../../themes/dusk/theme.json";
import facetThemeManifest from "../../../themes/facet/theme.json";
import bylineThemeManifest from "../../../themes/byline/theme.json";
import squareThemeManifest from "../../../themes/square/theme.json";
import graphiteThemeManifest from "../../../themes/graphite/theme.json";
import tackThemeManifest from "../../../themes/tack/theme.json";
import indexThemeManifest from "../../../themes/index/theme.json";

export type BundledThemeName = "minimal" | "night" | "iki" | "ma" | "satori" | "wall" | "stage" | "gazette" | "front-page" | "interview" | "reference" | "journal" | "panel" | "initial" | "rail" | "folio" | "index" | "tack" | "graphite" | "square" | "byline" | "facet" | "dusk" | "desk" | "margin" | "spread" | "totem" | "pane" | "patch" | "leaf" | "silver" | "postcard" | "trail" | "folder" | "mount" | "quire" | "corridor" | "arcana" | "dashline";
/** A bundled theme, or an uploaded theme's version as the appearance setting stores it (src/theme-upload/keys.ts). */
export type ThemeName = BundledThemeName | `uploaded-${string}`;
export type ColourMode = "light" | "dark" | "auto";
export type MenuPlace = "top" | "left" | "right";
export type MenuPlacement = MenuPlace | "off";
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

export type LayoutDetail = "covers" | "excerpts" | "dates";
type LayoutHides = Partial<Record<"post" | "project", readonly LayoutDetail[]>>;

export interface ThemeLayout {
  id: string;
  label: string;
  kind: LayoutKind;
  shape: LayoutShape;
  options: LayoutOption[];
  /** The details the layout never draws (theme.json), which get no checkbox. */
  hides: LayoutHides;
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
  /**
   * Which facts the card lists under All (Appearance mockup): what the theme offers (colour, home page,
   * list layouts, header menu), or its kind and fonts, as the later themes' cards do. Under a category
   * every card lists kind and fonts (AppearanceThemesFilter mockup).
   */
  cardFacts: "offers" | "kind";
  modes: ColourMode[];
  defaultMode: ColourMode;
  /** The first accent is the default. */
  accents: ThemeAccent[];
  /** The shade of each accent the theme draws on its dark pages. */
  accentsOnDark: Record<string, string>;
  /** What Appearance › Style can change in it. */
  style?: ThemeStyle;
  /** The switches and choices the theme declares for itself; empty for most themes. */
  options: ThemeOption[];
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
  /** Where the theme can draw the header menu. */
  menuPlaces: MenuPlace[];
  textCase: "as-written" | "lower";
  motion: "none" | "fade-in";
  /** Colours and site name the preview tiles draw with; set as CSS variables at run time. */
  preview: { background: string; ink: string; accent: string; siteName: string; sideMenu: boolean; /** Behind the Style tab's sample text, where it is not the background above. */ paper?: string };
}

/** Where the header menu really is under a theme: the saved place, or the theme's own when it cannot draw that one. */
export function menuPlacementIn(theme: Pick<ThemeDefinition, "menuDefault" | "menuPlaces">, saved: MenuPlacement): MenuPlacement {
  if (saved === "off" || theme.menuPlaces.includes(saved)) return saved;
  return theme.menuDefault === "off" ? theme.menuPlaces[0]! : theme.menuDefault;
}

/** "top only", "left or right" or "top, left or right". */
export const menuPlacesText = ({ menuPlaces }: Pick<ThemeDefinition, "menuPlaces">): string =>
  menuPlaces.length === 1 ? `${menuPlaces[0]} only` : `${menuPlaces.slice(0, -1).join(", ")} or ${menuPlaces.at(-1)}`;

/** The fields of theme.json the admin reads; the full schema is ThemeManifest in src/render/types.ts. */
export interface ThemeManifestFile {
  name: string;
  categories?: string[];
  modes: ColourMode[];
  defaultMode: ColourMode;
  accents: string[];
  accentsOnDark?: Record<string, string>;
  /** The palette and the parts that follow it, as ThemeStyle; missing in an uploaded theme written before themes had one. A JSON import has no tuples, so `definition` gives it its type. */
  style?: object;
  options?: ThemeOption[];
  fonts: { heading: string[]; body: string[] };
  layouts: { id: string; label: string; kind: LayoutKind; options?: Record<string, readonly (string | number)[]>; hides?: LayoutHides }[];
  imageShape: ThemeDefinition["imageShape"];
  noImage: ThemeDefinition["noImage"];
  menuDefault: MenuPlacement;
  menuPlaces?: MenuPlace[];
  textCase: ThemeDefinition["textCase"];
  motion: ThemeDefinition["motion"];
}

/** What the admin alone knows about a theme: its card, its preview and the drawings of its layouts. */
export interface ThemeExtras {
  manifest: ThemeManifestFile;
  description: string;
  homePage: string;
  /** "offers" when left out. */
  cardFacts?: ThemeDefinition["cardFacts"];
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
  "#073B3E": "Teal",
  "#3A1D3F": "Plum",
  "#14284B": "Navy",
  "#4A1620": "Oxblood",
  "#1D5FD1": "Blue",
  "#1C7A4A": "Green",
  "#6D3FC4": "Violet",
};

/** Labels for layout options and their values; an option or value missing here shows as stored. */
const OPTION_LABELS: Record<string, { label: string; values: Record<string, string> }> = {
  columns: { label: "Columns", values: {} },
  imageSide: { label: "Photo side", values: { alternate: "Alternate", left: "Left", right: "Right" } },
};

const layoutOptions = (options: Record<string, readonly (string | number)[]> = {}): LayoutOption[] =>
  Object.entries(options).map(([key, values]) => {
    // Own keys only: an uploaded theme's option names are not trusted to avoid names like valueOf.
    const labels = Object.hasOwn(OPTION_LABELS, key) ? OPTION_LABELS[key] : undefined;
    const valueLabel = (value: string | number): string | undefined => (labels && Object.hasOwn(labels.values, String(value)) ? labels.values[String(value)] : undefined);
    return { key, label: labels?.label ?? key, values: values.map((value) => ({ value, label: valueLabel(value) ?? String(value) })) };
  });

export function definition(name: ThemeName, extras: ThemeExtras): ThemeDefinition {
  const { manifest } = extras;
  const accents = manifest.accents.map((value) => ({ value, label: ACCENT_NAMES[value.toUpperCase()] ?? value }));
  return {
    name,
    label: manifest.name,
    description: extras.description,
    homePage: extras.homePage,
    cardFacts: extras.cardFacts ?? "offers",
    modes: manifest.modes,
    defaultMode: manifest.defaultMode,
    accents,
    accentsOnDark: manifest.accentsOnDark ?? {},
    style: manifest.style as ThemeStyle | undefined,
    options: manifest.options ?? [],
    fonts: manifest.fonts,
    categories: manifest.categories ?? [],
    layouts: manifest.layouts.map((item) => ({ id: item.id, label: item.label, kind: item.kind, shape: (Object.hasOwn(extras.shapes, item.id) ? extras.shapes[item.id] : undefined) ?? "lines", options: layoutOptions(item.options), hides: item.hides ?? {} })),
    imageShape: manifest.imageShape,
    noImage: manifest.noImage,
    menuDefault: manifest.menuDefault,
    menuPlaces: manifest.menuPlaces ?? ["top", "left", "right"],
    textCase: manifest.textCase,
    motion: manifest.motion,
    // The preview's accent is the theme's default accent, so a tile matches a fresh install.
    preview: { ...extras.preview, accent: accents[0]?.value ?? extras.preview.ink },
  };
}

// The JSON imports type their unions as plain strings; the casts restore them, as themes/manifests.ts
// does for the server. The order, names, descriptions and home page lines follow the Appearance mockup.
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
    description: "Photos in columns, side menu",
    homePage: "Photo wall",
    preview: { background: "#EDEEEB", ink: "#1B1C1A", siteName: "Your Site", sideMenu: true },
    shapes: { wall: "offset" },
  }),
  definition("stage", {
    manifest: stageManifest as ThemeManifestFile,
    description: "Square grid, posts open on a sheet",
    homePage: "Photo grid",
    preview: { background: "#E2E2DF", ink: "#141414", siteName: "Your Site", sideMenu: false },
    shapes: { grid: "grid", lines: "lines" },
  }),
  definition("gazette", {
    manifest: gazetteManifest as ThemeManifestFile,
    description: "Bold front page, ruled columns",
    homePage: "Lead story, columns",
    preview: { background: "#FCFCF9", ink: "#000000", siteName: "Your Site", sideMenu: false },
    shapes: { grid: "grid", rows: "thumb-list", lines: "lines" },
  }),
  definition("front-page", {
    manifest: frontPageManifest as ThemeManifestFile,
    description: "Latest three on top, the rest below",
    homePage: "Latest three, then the rest",
    preview: { background: "#FFFFFF", ink: "#231F20", siteName: "Your Site", sideMenu: false },
    shapes: { front: "thumb-list", notes: "lines" },
  }),
  definition("interview", {
    manifest: interviewManifest as ThemeManifestFile,
    description: "Conversations and long reads",
    homePage: "Intro, latest posts",
    preview: { background: "#F5F7F6", ink: "#1D2B4F", siteName: "Your Site", sideMenu: false },
    shapes: { rows: "lines", prints: "grid" },
  }),
  definition("reference", {
    manifest: referenceManifest as ThemeManifestFile,
    description: "Contents, article, facts",
    homePage: "Sections index, latest entries",
    preview: { background: "#FAFBF9", ink: "#1C2320", siteName: "Your Site", sideMenu: false },
    shapes: { index: "lines", thumbnails: "thumb-list" },
  }),
  definition("journal", {
    manifest: journalManifest as ThemeManifestFile,
    description: "Friendly blog with topic chips",
    homePage: "Lead story, cards",
    preview: { background: "#F4F7F5", ink: "#1D2B2C", siteName: "Your Site", sideMenu: false },
    shapes: { cards: "cards", list: "lines" },
  }),
  definition("panel", {
    manifest: panelManifest as ThemeManifestFile,
    description: "Thick outlines and flat colour",
    homePage: "Panels, letter tiles",
    preview: { background: "#FFFFFF", ink: "#1B1530", siteName: "Your Site", sideMenu: false },
    shapes: { panels: "grid", "year-list": "year-list" },
  }),
  definition("initial", {
    manifest: initialManifest as ThemeManifestFile,
    description: "One colour, letter tiles",
    cardFacts: "kind",
    homePage: "Initial tile and name, latest posts",
    preview: { background: "#FFFFFF", ink: "#2433C9", siteName: "Your Site", sideMenu: false },
    shapes: { letters: "thumb-list", index: "lines", grid: "grid" },
  }),
  definition("rail", {
    manifest: railManifest as ThemeManifestFile,
    description: "Years set up a side rail",
    cardFacts: "kind",
    homePage: "Intro sentence, then the year list",
    preview: { background: "#F3F4F6", ink: "#17181C", siteName: "Your Site", sideMenu: false },
    shapes: { "year-list": "year-list" },
  }),
  definition("folio", {
    manifest: folioManifest as ThemeManifestFile,
    description: "The site as a small book",
    cardFacts: "kind",
    homePage: "A table of contents in parts",
    preview: { background: "#EFEFEC", ink: "#1F1E1C", siteName: "YOUR SITE", sideMenu: false },
    shapes: { contents: "lines" },
  }),
  definition("index", {
    manifest: indexThemeManifest as ThemeManifestFile,
    description: "Dense index, one line each",
    cardFacts: "kind",
    homePage: "Intro, latest posts by year, then projects",
    preview: { background: "#FFFFFF", ink: "#202124", siteName: "Your Site", sideMenu: true },
    shapes: { "index-list": "lines" },
  }),
  definition("tack", {
    manifest: tackThemeManifest as ThemeManifestFile,
    description: "Text cards on a grey board",
    cardFacts: "kind",
    homePage: "Intro, pinned posts, latest as cards",
    preview: { background: "#ECEEF1", ink: "#1E2229", siteName: "Your Site", sideMenu: false },
    shapes: { "text-cards": "cards", "photo-cards": "cards" },
  }),
  definition("graphite", {
    manifest: graphiteThemeManifest as ThemeManifestFile,
    description: "Pencil greys, one column",
    cardFacts: "kind",
    homePage: "Intro, then the latest posts",
    preview: { background: "#FFFFFF", ink: "#2E3033", siteName: "Your Site", sideMenu: false },
    shapes: { "column": "lines" },
  }),
  definition("square", {
    manifest: squareThemeManifest as ThemeManifestFile,
    description: "Everything in squares",
    cardFacts: "kind",
    homePage: "Intro, then posts and projects as squares",
    preview: { background: "#FFFFFF", ink: "#1A1C20", siteName: "Your Site", sideMenu: false },
    shapes: { "squares": "grid" },
  }),
  definition("byline", {
    manifest: bylineThemeManifest as ThemeManifestFile,
    description: "The post page comes first",
    cardFacts: "kind",
    homePage: "Latest post as a lead, then each section",
    preview: { background: "#FFFFFF", ink: "#1B2330", siteName: "Your Site", sideMenu: false },
    shapes: { "story-list": "thumb-list" },
  }),
  definition("facet", {
    manifest: facetThemeManifest as ThemeManifestFile,
    description: "Ruled sheet, offset frames",
    cardFacts: "kind",
    homePage: "Intro, a framed lead, then sections side by side",
    preview: { background: "#E8E9EC", ink: "#22242A", siteName: "Your Site", sideMenu: false },
    shapes: { "ruled-sheet": "offset" },
  }),
  definition("dusk", {
    manifest: duskThemeManifest as ThemeManifestFile,
    description: "Long reads in bottle green",
    cardFacts: "kind",
    homePage: "Headline, a lead post, then rows with photos",
    preview: { background: "#13201C", ink: "#EEF2EC", siteName: "Your Site", sideMenu: false },
    shapes: { "long-reads": "thumb-list" },
  }),
  definition("desk", {
    manifest: deskThemeManifest as ThemeManifestFile,
    description: "A reading app with a highlighter",
    cardFacts: "kind",
    homePage: "The feed, with the other sections in a side column",
    preview: { background: "#FFFFFF", ink: "#262626", siteName: "Your Site", sideMenu: false },
    shapes: { "feed-side": "thumb-list" },
  }),
  definition("margin", {
    manifest: marginThemeManifest as ThemeManifestFile,
    description: "Ruled page, red margin line",
    cardFacts: "kind",
    homePage: "Intro, then sections with dates in the margin",
    preview: { background: "#F8F7FC", ink: "#1B1934", siteName: "Your Site", sideMenu: false },
    shapes: { "ruled-page": "lines" },
  }),
  definition("spread", {
    manifest: spreadThemeManifest as ThemeManifestFile,
    description: "Headlines inside the photos",
    cardFacts: "kind",
    homePage: "A lead story, then story cards",
    preview: { background: "#FFFFFF", ink: "#241B3A", siteName: "Your Site", sideMenu: false },
    shapes: { "story-cards": "cards" },
  }),
  definition("totem", {
    manifest: totemThemeManifest as ThemeManifestFile,
    description: "Dark, the name down the spine",
    cardFacts: "kind",
    homePage: "The author's headline, then the feed beside the other sections",
    preview: { background: "#1F1A23", ink: "#F2ECF4", siteName: "Your Site", sideMenu: true },
    shapes: { "spine": "thumb-list" },
  }),
  definition("pane", {
    manifest: paneThemeManifest as ThemeManifestFile,
    description: "One window on a night backdrop",
    cardFacts: "kind",
    homePage: "Headline, a lead beside the next posts, then panels",
    preview: { background: "#0F0E24", ink: "#ECEBF7", siteName: "Your Site", sideMenu: false },
    shapes: { "window": "offset" },
  }),
  definition("patch", {
    manifest: patchThemeManifest as ThemeManifestFile,
    description: "Search first, reading bars",
    cardFacts: "kind",
    homePage: "Intro, posts with reading bars, then the other sections",
    preview: { background: "#FFFFFF", ink: "#0E2A47", siteName: "Your Site", sideMenu: false },
    shapes: { "reading-bars": "thumb-list" },
  }),
  definition("leaf", {
    manifest: leafThemeManifest as ThemeManifestFile,
    description: "Photos on the left, story on the right",
    cardFacts: "kind",
    homePage: "Each post as a photo beside its story",
    preview: { background: "#FFFFFF", ink: "#22262A", siteName: "Your Site", sideMenu: false },
    shapes: { "photo-story": "alternating" },
  }),
  definition("silver", {
    manifest: silverThemeManifest as ThemeManifestFile,
    description: "Dark, notes on a film strip",
    cardFacts: "kind",
    homePage: "The newest post across the page, then a film strip",
    preview: { background: "#1B1A18", ink: "#E4E1DA", siteName: "Your Site", sideMenu: false },
    shapes: { "film-strip": "grid" },
  }),
  definition("postcard", {
    manifest: postcardThemeManifest as ThemeManifestFile,
    description: "A table of postcards",
    cardFacts: "kind",
    homePage: "A table of postcards in two widths",
    preview: { background: "#FFFFFF", ink: "#1C2230", siteName: "Your Site", sideMenu: false },
    shapes: { "postcards": "cards" },
  }),
  definition("trail", {
    manifest: trailThemeManifest as ThemeManifestFile,
    description: "Sections as stops on a route",
    cardFacts: "kind",
    homePage: "Each section as a stop, photo and posts",
    preview: { background: "#FFFFFF", ink: "#2C3A44", siteName: "Your Site", sideMenu: false },
    shapes: { "route": "alternating" },
  }),
  definition("folder", {
    manifest: folderThemeManifest as ThemeManifestFile,
    description: "Coloured folders with tabs",
    cardFacts: "kind",
    homePage: "Each section as a coloured folder with a tab",
    preview: { background: "#3034C4", ink: "#FFFFFF", siteName: "Your Site", sideMenu: false },
    shapes: { "folders": "cards" },
  }),
  definition("mount", {
    manifest: mountThemeManifest as ThemeManifestFile,
    description: "Work mounted on a green mat",
    cardFacts: "kind",
    homePage: "Work first, as a mosaic of plates",
    preview: { background: "#D3DACB", ink: "#15181A", siteName: "Your Site", sideMenu: false },
    shapes: { "mounted": "grid" },
  }),
  definition("quire", {
    manifest: quireThemeManifest as ThemeManifestFile,
    description: "One calm column for long reading",
    cardFacts: "kind",
    homePage: "One reading column with an author row",
    preview: { background: "#FFFFFF", ink: "#1D1B24", siteName: "Your Site", sideMenu: false },
    shapes: { "column": "thumb-list" },
  }),
  definition("corridor", {
    manifest: corridorThemeManifest as ThemeManifestFile,
    description: "Photo galleries along a sideways wall",
    cardFacts: "kind",
    homePage: "Intro, latest posts, projects",
    preview: { background: "#FFFFFF", ink: "#1C1B18", siteName: "Your Site", sideMenu: true },
    shapes: { "year-list": "year-list" },
  }),
  definition("arcana", {
    manifest: arcanaThemeManifest as ThemeManifestFile,
    description: "Posts as oracle cards on a dark table",
    cardFacts: "kind",
    homePage: "Intro, a draw of three cards, then the rest and projects",
    preview: { background: "#073B3E", ink: "#F1E6D3", siteName: "Your Site", sideMenu: false },
    shapes: { "card-spread": "cards" },
  }),
  definition("dashline", {
    manifest: dashlineThemeManifest as ThemeManifestFile,
    description: "Ruled grid with dashed lines",
    cardFacts: "kind",
    homePage: "Intro, the newest post large, the rest in a ruled grid, then projects",
    preview: { background: "#FFFFFF", ink: "#111111", siteName: "Your Site", sideMenu: false },
    shapes: { "ruled-grid": "cards" },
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
