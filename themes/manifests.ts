// The themes' theme.json files on their own, for code that checks settings without loading any
// template: the admin API validates modes, accents, fonts and layouts against these.

import type { ThemeName } from "../src/db/settings";
import type { ThemeLayout, ThemeManifest } from "../src/render/types";
import iki from "./iki/theme.json";
import ma from "./ma/theme.json";
import minimal from "./minimal/theme.json";
import night from "./night/theme.json";
import satori from "./satori/theme.json";

export const MANIFESTS = { minimal, night, iki, ma, satori } as unknown as Record<ThemeName, ThemeManifest>;

export const manifestFor = (name: ThemeName): ThemeManifest => MANIFESTS[name] ?? MANIFESTS.minimal;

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

/** Keeps only the options the layout declares, with values from its fixed set. */
export function validLayoutOptions(manifest: ThemeManifest, layoutId: string, options: Record<string, string | number>): Record<string, string | number> {
  const declared = manifest.layouts.find((layout) => layout.id === layoutId)?.options ?? {};
  return Object.fromEntries(Object.entries(options).filter(([key, value]) => (declared[key] ?? []).includes(value)));
}
