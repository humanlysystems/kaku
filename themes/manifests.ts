// The themes' theme.json files on their own, for code that checks settings without loading any
// template: the admin API validates modes, accents, fonts and layouts against these.

import type { HomeBlock, Section, ThemeName } from "../src/db/settings";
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

const DEFAULT_LATEST_COUNT = 5;

/**
 * The home page a theme sets out, from its homeDefault, on the site's own sections: "latest:<name>"
 * takes the post section at /<name>, else the first post section; "projects:<name>" the same for
 * projects. A block with no section to show is left out. Pages the owner placed on the home page stay,
 * after the theme's blocks, and a latest block keeps the count the owner gave that section.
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
  return [...blocks, ...current.filter((block) => block.kind === "page")];
}

/** Keeps only the options the layout declares, with values from its fixed set. */
export function validLayoutOptions(manifest: ThemeManifest, layoutId: string, options: Record<string, string | number>): Record<string, string | number> {
  const declared = manifest.layouts.find((layout) => layout.id === layoutId)?.options ?? {};
  return Object.fromEntries(Object.entries(options).filter(([key, value]) => (declared[key] ?? []).includes(value)));
}
