// The themes' theme.json files on their own, for code that checks settings without loading any
// template: the admin API validates modes, accents, fonts and layouts against these.

import type { HomeBlock, Section, SettingsGroups, ThemeKey, ThemeName } from "../src/db/settings";
import type { ThemeLayout, ThemeManifest } from "../src/render/types";
import iki from "./iki/theme.json";
import ma from "./ma/theme.json";
import minimal from "./minimal/theme.json";
import night from "./night/theme.json";
import satori from "./satori/theme.json";
import wall from "./wall/theme.json";
import stage from "./stage/theme.json";
import frontPage from "./front-page/theme.json";
import gazette from "./gazette/theme.json";
import interview from "./interview/theme.json";
import journal from "./journal/theme.json";
import panel from "./panel/theme.json";
import reference from "./reference/theme.json";
import initial from "./initial/theme.json";
import rail from "./rail/theme.json";
import folio from "./folio/theme.json";
import quireTheme from "./quire/theme.json";
import mountTheme from "./mount/theme.json";
import folderTheme from "./folder/theme.json";
import trailTheme from "./trail/theme.json";
import postcardTheme from "./postcard/theme.json";
import silverTheme from "./silver/theme.json";
import leafTheme from "./leaf/theme.json";
import patchTheme from "./patch/theme.json";
import paneTheme from "./pane/theme.json";
import totemTheme from "./totem/theme.json";
import spreadTheme from "./spread/theme.json";
import marginTheme from "./margin/theme.json";
import deskTheme from "./desk/theme.json";
import duskTheme from "./dusk/theme.json";
import facetTheme from "./facet/theme.json";
import bylineTheme from "./byline/theme.json";
import squareTheme from "./square/theme.json";
import graphiteTheme from "./graphite/theme.json";
import tackTheme from "./tack/theme.json";
import indexTheme from "./index/theme.json";
import corridorTheme from "./corridor/theme.json";
import arcanaTheme from "./arcana/theme.json";
import dashlineTheme from "./dashline/theme.json";

export const MANIFESTS = { minimal, night, iki, ma, satori, wall, stage, "front-page": frontPage, gazette, interview, journal, panel, reference, initial, rail, folio, "index": indexTheme, "tack": tackTheme, "graphite": graphiteTheme, "square": squareTheme, "byline": bylineTheme, "facet": facetTheme, "dusk": duskTheme, "desk": deskTheme, "margin": marginTheme, "spread": spreadTheme, "totem": totemTheme, "pane": paneTheme, "patch": patchTheme, "leaf": leafTheme, "silver": silverTheme, "postcard": postcardTheme, "trail": trailTheme, "folder": folderTheme, "mount": mountTheme, "quire": quireTheme, "corridor": corridorTheme, "arcana": arcanaTheme, "dashline": dashlineTheme } as unknown as Record<ThemeName, ThemeManifest>;

/**
 * A bundled theme's manifest; any other name, an uploaded theme's included, reads Minimal's. Code that
 * can meet an uploaded theme reads its manifest first (src/theme-upload/store.ts, manifestForKey) and
 * passes it to the functions below.
 */
export const manifestFor = (name: string): ThemeManifest => MANIFESTS[name as ThemeName] ?? MANIFESTS.minimal;

/** Every font any bundled theme offers. */
export const ALL_FONTS: readonly string[] = [...new Set(Object.values(MANIFESTS).flatMap((manifest) => [...manifest.fonts.heading, ...manifest.fonts.body]))];

const layoutKind = (id: string): ThemeLayout["kind"] | null => {
  for (const manifest of Object.values(MANIFESTS)) {
    const found = manifest.layouts.find((layout) => layout.id === id);
    if (found) return found.kind;
  }
  return null;
};

/**
 * The layout a section gets in a theme: its own if the theme has it, else the theme's first layout of
 * the same kind (photo or text), else the theme's default. See docs/design.md, "Appearance settings".
 */
export function nearestLayout(manifest: ThemeManifest, layoutId: string): string {
  if (manifest.layouts.some((layout) => layout.id === layoutId)) return layoutId;
  const kind = layoutKind(layoutId);
  return manifest.layouts.find((layout) => layout.kind === kind)?.id ?? manifest.layouts[0]?.id ?? layoutId;
}

const DEFAULT_LATEST_COUNT = 5;

/**
 * The home page a theme sets out, from its homeDefault, on the site's own sections: "latest:<name>"
 * takes the post section at /<name>, else the first post section; "projects:<name>" the same for
 * projects. A block with no section to show is left out. Pages and the Notes block the owner placed on
 * the home page stay, after the theme's blocks, since notes are not a section a theme can name; a
 * latest block keeps the count the owner gave that section.
 */
export function themeHome(manifest: ThemeManifest, sections: Section[], current: HomeBlock[]): HomeBlock[] {
  const sectionFor = (type: Section["type"], name: string) => sections.find((item) => item.type === type && item.path === `/${name}`) ?? sections.find((item) => item.type === type);
  const blocks = manifest.homeDefault.flatMap((entry): HomeBlock[] => {
    const [kind, name = ""] = entry.split(":");
    if (kind === "intro") return [{ kind: "intro" }];
    const found = sectionFor(kind === "projects" ? "project" : "post", name);
    if (!found) return [];
    if (kind === "projects") return [{ kind: "projects", section: found.path }];
    const count = current.find((block) => block.kind === "latest" && block.section === found.path);
    return [{ kind: "latest", section: found.path, count: count?.kind === "latest" ? count.count : DEFAULT_LATEST_COUNT }];
  });
  return [...blocks, ...current.filter((block) => block.kind === "page" || block.kind === "notes")];
}

/**
 * The style choices a theme switch leaves: each one the new theme also offers stays, and each one it
 * does not takes the theme's first (its default colour mode). The admin's AppearanceStore.switchTheme
 * makes the same choices for the draft it saves.
 */
export function switchedAppearance(appearance: SettingsGroups["appearance"], theme: ThemeKey, manifest: ThemeManifest = manifestFor(theme)): SettingsGroups["appearance"] {
  const offers = (list: readonly string[], value: string) => list.some((item) => item.toLowerCase() === value.toLowerCase());
  return {
    ...appearance,
    theme,
    mode: (manifest.modes as readonly string[]).includes(appearance.mode) ? appearance.mode : manifest.defaultMode,
    accent: offers(manifest.accents, appearance.accent) ? appearance.accent : (manifest.accents[0] ?? appearance.accent),
    headingFont: manifest.fonts.heading.includes(appearance.headingFont) ? appearance.headingFont : (manifest.fonts.heading[0] ?? appearance.headingFont),
    bodyFont: manifest.fonts.body.includes(appearance.bodyFont) ? appearance.bodyFont : (manifest.fonts.body[0] ?? appearance.bodyFont),
  };
}

/** Each section on the nearest layout the theme offers, keeping only options that layout declares. */
export function fitSectionLayouts(sections: Section[], theme: ThemeKey, manifest: ThemeManifest = manifestFor(theme)): Section[] {
  return sections.map((item) => {
    const layout = nearestLayout(manifest, item.layout);
    return { ...item, layout, layoutOptions: validLayoutOptions(manifest, layout, item.layoutOptions) };
  });
}

/** The settings a switch to `theme` saves: style, section layouts and the theme's home page. */
export function settingsInTheme<T extends Pick<SettingsGroups, "appearance" | "reading">>(settings: T, theme: ThemeKey, manifest: ThemeManifest = manifestFor(theme)): T {
  if (settings.appearance.theme === theme) return settings;
  const { reading } = settings;
  return { ...settings, appearance: switchedAppearance(settings.appearance, theme, manifest), reading: { ...reading, sections: fitSectionLayouts(reading.sections, theme, manifest), home: themeHome(manifest, reading.sections, reading.home) } };
}

/** Keeps only the options the layout declares, with values from its fixed set. */
export function validLayoutOptions(manifest: ThemeManifest, layoutId: string, options: Record<string, string | number>): Record<string, string | number> {
  const declared = manifest.layouts.find((layout) => layout.id === layoutId)?.options ?? {};
  return Object.fromEntries(Object.entries(options).filter(([key, value]) => (Object.hasOwn(declared, key) ? declared[key] ?? [] : []).includes(value)));
}
