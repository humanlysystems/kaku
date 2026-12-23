// The bundled themes, compiled into the Worker. Minimal is in the template format, read from
// ./bundled.generated.ts (written by scripts/build-themes.mjs); Night, Iki, Ma and Satori are still
// TypeScript. Both kinds sit behind the same Theme interface, so the renderer draws them alike.

import type { ThemeName } from "../src/db/settings";
import type { Theme } from "../src/render/types";
import iki from "./iki/index";
import ma from "./ma/index";
import night from "./night/index";
import satori from "./satori/index";
import { templateTheme } from "../src/theme-format/theme";
import { BUNDLED_THEMES } from "./bundled.generated";

const minimal = templateTheme(BUNDLED_THEMES.minimal);

export const THEMES: Record<ThemeName, Theme> = { minimal, night, iki, ma, satori };

/** The theme for a setting value; an unknown name falls back to Minimal rather than failing a build. */
export const themeFor = (name: string): Theme => THEMES[name as ThemeName] ?? minimal;
