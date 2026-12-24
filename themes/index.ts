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
const wall = templateTheme(BUNDLED_THEMES["wall"]);
const stage = templateTheme(BUNDLED_THEMES["stage"]);
const frontPage = templateTheme(BUNDLED_THEMES["front-page"]);
const gazette = templateTheme(BUNDLED_THEMES["gazette"]);
const interview = templateTheme(BUNDLED_THEMES["interview"]);
const journal = templateTheme(BUNDLED_THEMES["journal"]);
const panel = templateTheme(BUNDLED_THEMES["panel"]);
const reference = templateTheme(BUNDLED_THEMES["reference"]);
const initial = templateTheme(BUNDLED_THEMES["initial"]);
const rail = templateTheme(BUNDLED_THEMES["rail"]);
const folio = templateTheme(BUNDLED_THEMES["folio"]);

export const THEMES: Record<ThemeName, Theme> = { minimal, night, iki, ma, satori, wall, stage, "front-page": frontPage, gazette, interview, journal, panel, reference, initial, rail, folio };

/** The theme for a setting value; an unknown name falls back to Minimal rather than failing a build. */
export const themeFor = (name: string): Theme => THEMES[name as ThemeName] ?? minimal;
