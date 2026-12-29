// The site's input in a look that is not saved: a theme preview draws one page with it, and the Publisher draws the
// whole site with it ahead of the save (Publisher.prepare).

import { settingsInTheme } from "../../themes/manifests";
import type { AppearanceDraft } from "../db/appearance-drafts";
import { readThemeChoices, type ThemeKey, uploadedFontFamilies } from "../db/settings";
import type { BuildInput } from "../render/input";
import type { ThemeManifest } from "../render/types";
import { themeChoicesKey } from "../theme-upload/keys";
import { manifestForKey } from "../theme-upload/store";

/**
 * The input as the site would be after a switch to `theme`, whose theme.json is `manifest`, with
 * the unsaved changes of `draft`.
 */
export async function changesInTheme(db: D1Database, input: Pick<BuildInput, "settings">, theme: ThemeKey, manifest: ThemeManifest, draft: AppearanceDraft | null): Promise<Pick<BuildInput, "settings"> & Partial<Pick<BuildInput, "menus">>> {
  const [from, choices, uploadedFonts] = await Promise.all([manifestForKey(db, input.settings.appearance.theme), readThemeChoices(db), uploadedFontFamilies(db)]);
  const change = { from, to: manifest, kept: choices[themeChoicesKey(theme)], uploadedFonts };
  const settings = settingsInTheme(input.settings, theme, change);
  if (!draft) return { settings };
  const looks = new Map(draft.sections.map((look) => [look.path, look]));
  const sections = settings.reading.sections.map((section) => ({ ...section, ...looks.get(section.path) }));
  return { menus: draft.menus, settings: { ...settings, appearance: draft.appearance, reading: { ...settings.reading, sections } } };
}
