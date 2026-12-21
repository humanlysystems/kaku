// Satori: dark only. Typewriter type with a serif for large titles, cream text, a gold accent,
// lowercase labels ending in an underscore and the home page's blocks as numbered columns.

import type { Theme, ThemeManifest } from "../../src/render/types";
import { css } from "./style";
import manifest from "./theme.json";
import { entry, home, notFound, section, tag } from "./templates";

const font = (file: string) => ({ source: `/_kaku/fonts/${file}`, contentType: "font/woff2" });

const satori: Theme = {
  manifest: manifest as ThemeManifest,
  css,
  assets: {
    "courier-prime-400": font("courier-prime-latin-400-normal.woff2"),
    "courier-prime-400-italic": font("courier-prime-latin-400-italic.woff2"),
  },
  home,
  entry,
  section,
  tag,
  notFound,
};

export default satori;
