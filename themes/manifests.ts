// The themes' theme.json files on their own, for code that checks settings without loading any
// template: the admin API validates modes, accents, fonts and layouts against these.

import { homeFollowsTheme, themeHome } from "./home";
import type { Section, SettingsGroups, ThemeChoices, ThemeKey, ThemeName } from "../src/db/settings";
import { isKakuFont } from "../src/fonts/catalogue";
import { fitStyles, type StyleChoices } from "../src/render/theme-style";
import { fitThemeOptions } from "../src/render/theme-options";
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

/** An owner's own colours and type, without what the theme or the site no longer has. */
export const stylesIn = (manifest: ThemeManifest, styles: StyleChoices | undefined, uploadedFonts: readonly string[]): StyleChoices | undefined =>
  fitStyles(styles, manifest.style, (family) => isKakuFont(family) || uploadedFonts.includes(family) || [...manifest.fonts.heading, ...manifest.fonts.body].includes(family));

/**
 * The style choices with each one `manifest` does not offer replaced by the theme's first (its default
 * colour mode). Kaku's fonts and uploaded fonts work in every theme, so those stay.
 */
export function fitAppearance(appearance: SettingsGroups["appearance"], manifest: ThemeManifest, uploadedFonts: readonly string[] = []): SettingsGroups["appearance"] {
  const offers = (list: readonly string[], value: string) => list.some((item) => item.toLowerCase() === value.toLowerCase());
  const font = (list: readonly string[], value: string) => (list.includes(value) || uploadedFonts.includes(value) || isKakuFont(value) ? value : (list[0] ?? value));
  const { styles, themeOptions, ...rest } = appearance;
  const fitted = stylesIn(manifest, styles, uploadedFonts);
  const options = fitThemeOptions(themeOptions, manifest.options);
  return {
    ...rest,
    mode: (manifest.modes as readonly string[]).includes(appearance.mode) ? appearance.mode : manifest.defaultMode,
    accent: offers(manifest.accents, appearance.accent) ? appearance.accent : (manifest.accents[0] ?? appearance.accent),
    headingFont: font(manifest.fonts.heading, appearance.headingFont),
    bodyFont: font(manifest.fonts.body, appearance.bodyFont),
    ...(fitted ? { styles: fitted } : {}),
    ...(options ? { themeOptions: options } : {}),
  };
}

/** Each section on the nearest layout the theme offers, keeping only options that layout declares. */
export function fitSectionLayouts(sections: Section[], theme: ThemeKey, manifest: ThemeManifest = manifestFor(theme)): Section[] {
  return sections.map((item) => {
    const layout = nearestLayout(manifest, item.layout);
    return { ...item, layout, layoutOptions: validLayoutOptions(manifest, layout, item.layoutOptions) };
  });
}

/** What a theme change starts from: the manifests of both themes, the new theme's kept choices and the uploaded fonts. */
export interface ThemeChange {
  from: ThemeManifest;
  to: ThemeManifest;
  kept?: ThemeChoices | undefined;
  uploadedFonts?: readonly string[];
}

/**
 * The reading settings a theme change saves: each section on the layout the owner chose in the new
 * theme, else on that theme's default layout, and the theme's own home page unless the owner has
 * set out their own.
 */
export function readingInTheme(reading: SettingsGroups["reading"], { from, to, kept }: ThemeChange): SettingsGroups["reading"] {
  const defaultLayout = to.layouts[0]!;
  const defaultOptions = Object.fromEntries(Object.entries(defaultLayout.options ?? {}).map(([key, values]) => [key, values[0]!]));
  const sections = reading.sections.map((item) => {
    const chosen = kept?.layouts[item.path];
    const offered = chosen && to.layouts.some((layout) => layout.id === chosen.layout);
    return { ...item, ...(offered ? { layout: chosen.layout, layoutOptions: validLayoutOptions(to, chosen.layout, chosen.layoutOptions) } : { layout: defaultLayout.id, layoutOptions: defaultOptions }) };
  });
  return { ...reading, sections, ...(homeFollowsTheme(from, reading) ? { home: themeHome(to, reading.sections, reading.home) } : {}) };
}

/** The settings a switch to `theme` saves: what the owner chose in it before, else its defaults. */
export function settingsInTheme<T extends Pick<SettingsGroups, "appearance" | "reading">>(settings: T, theme: ThemeKey, change: ThemeChange = { from: manifestFor(settings.appearance.theme), to: manifestFor(theme) }): T {
  if (settings.appearance.theme === theme) return settings;
  const { to, kept, uploadedFonts } = change;
  // The styles and options belong to the theme being left, so none of them follow into the new one.
  const { styles: _styles, themeOptions: _options, ...ownNothing } = settings.appearance;
  const { mode, accent, headingFont, bodyFont, styles, themeOptions }: Omit<ThemeChoices, "layouts"> = kept ?? { mode: to.defaultMode, accent: to.accents[0]!, headingFont: to.fonts.heading[0]!, bodyFont: to.fonts.body[0]! };
  return { ...settings, appearance: fitAppearance({ ...ownNothing, theme, mode, accent, headingFont, bodyFont, ...(styles ? { styles } : {}), ...(themeOptions ? { themeOptions } : {}) }, to, uploadedFonts), reading: readingInTheme(settings.reading, change) };
}

/** Keeps only the options the layout declares, with values from its fixed set. */
export function validLayoutOptions(manifest: ThemeManifest, layoutId: string, options: Record<string, string | number>): Record<string, string | number> {
  const declared = manifest.layouts.find((layout) => layout.id === layoutId)?.options ?? {};
  return Object.fromEntries(Object.entries(options).filter(([key, value]) => (Object.hasOwn(declared, key) ? declared[key] ?? [] : []).includes(value)));
}
