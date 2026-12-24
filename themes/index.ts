// The bundled themes, compiled into the Worker. Each is in the template format, read from
// ./bundled.generated.ts (written by scripts/build-themes.mjs), and sits behind the Theme interface.

import type { ThemeName } from "../src/db/settings";
import type { Theme } from "../src/render/types";
import { templateTheme } from "../src/theme-format/theme";
import { BUNDLED_THEMES } from "./bundled.generated";

const minimal = templateTheme(BUNDLED_THEMES.minimal);
const night = templateTheme(BUNDLED_THEMES.night);
const satori = templateTheme(BUNDLED_THEMES.satori);
const iki = templateTheme(BUNDLED_THEMES.iki);
const ma = templateTheme(BUNDLED_THEMES.ma);

export const THEMES: Record<ThemeName, Theme> = { minimal, night, iki, ma, satori };

/** The theme for a setting value; an unknown name falls back to Minimal rather than failing a build. */
export const themeFor = (name: string): Theme => THEMES[name as ThemeName] ?? minimal;
