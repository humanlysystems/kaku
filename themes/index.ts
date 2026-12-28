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
const quireTheme = templateTheme(BUNDLED_THEMES["quire"]);
const mountTheme = templateTheme(BUNDLED_THEMES["mount"]);
const folderTheme = templateTheme(BUNDLED_THEMES["folder"]);
const trailTheme = templateTheme(BUNDLED_THEMES["trail"]);
const postcardTheme = templateTheme(BUNDLED_THEMES["postcard"]);
const silverTheme = templateTheme(BUNDLED_THEMES["silver"]);
const leafTheme = templateTheme(BUNDLED_THEMES["leaf"]);
const patchTheme = templateTheme(BUNDLED_THEMES["patch"]);
const paneTheme = templateTheme(BUNDLED_THEMES["pane"]);
const totemTheme = templateTheme(BUNDLED_THEMES["totem"]);
const spreadTheme = templateTheme(BUNDLED_THEMES["spread"]);
const marginTheme = templateTheme(BUNDLED_THEMES["margin"]);
const deskTheme = templateTheme(BUNDLED_THEMES["desk"]);
const duskTheme = templateTheme(BUNDLED_THEMES["dusk"]);
const facetTheme = templateTheme(BUNDLED_THEMES["facet"]);
const bylineTheme = templateTheme(BUNDLED_THEMES["byline"]);
const squareTheme = templateTheme(BUNDLED_THEMES["square"]);
const graphiteTheme = templateTheme(BUNDLED_THEMES["graphite"]);
const tackTheme = templateTheme(BUNDLED_THEMES["tack"]);
const indexTheme = templateTheme(BUNDLED_THEMES["index"]);
const corridorTheme = templateTheme(BUNDLED_THEMES["corridor"]);
const arcanaTheme = templateTheme(BUNDLED_THEMES["arcana"]);
const dashlineTheme = templateTheme(BUNDLED_THEMES["dashline"]);

export const THEMES: Record<ThemeName, Theme> = { minimal, night, iki, ma, satori, wall, stage, "front-page": frontPage, gazette, interview, journal, panel, reference, initial, rail, folio, "index": indexTheme, "tack": tackTheme, "graphite": graphiteTheme, "square": squareTheme, "byline": bylineTheme, "facet": facetTheme, "dusk": duskTheme, "desk": deskTheme, "margin": marginTheme, "spread": spreadTheme, "totem": totemTheme, "pane": paneTheme, "patch": patchTheme, "leaf": leafTheme, "silver": silverTheme, "postcard": postcardTheme, "trail": trailTheme, "folder": folderTheme, "mount": mountTheme, "quire": quireTheme, "corridor": corridorTheme, "arcana": arcanaTheme, "dashline": dashlineTheme };

/** The theme for a setting value; an unknown name falls back to Minimal rather than failing a build. */
export const themeFor = (name: string): Theme => THEMES[name as ThemeName] ?? minimal;
