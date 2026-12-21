// Night: dark only. A magazine with tall photo cards, serif headlines and one accent on deep navy.

import type { Theme, ThemeManifest } from "../../src/render/types";
import { css } from "./style";
import manifest from "./theme.json";
import { entry, home, notFound, section, tag } from "./templates";

const font = (file: string) => ({ source: `/_kaku/fonts/${file}`, contentType: "font/woff2" });

const night: Theme = {
  manifest: manifest as ThemeManifest,
  css,
  assets: {
    "playfair-700": font("playfair-display-latin-700-normal.woff2"),
    "playfair-400-italic": font("playfair-display-latin-400-italic.woff2"),
    "plex-sans-400": font("ibm-plex-sans-latin-400-normal.woff2"),
    "plex-sans-500": font("ibm-plex-sans-latin-500-normal.woff2"),
    "plex-sans-600": font("ibm-plex-sans-latin-600-normal.woff2"),
  },
  home,
  entry,
  section,
  tag,
  notFound,
};

export default night;
