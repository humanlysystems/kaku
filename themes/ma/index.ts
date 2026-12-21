// Ma: light only, a portfolio. The header menu on the left, wide-spaced capital headings, offset
// photo grids, a projects-first home page and photos that fade in as they scroll into view.

import type { Theme, ThemeManifest } from "../../src/render/types";
import { assets, css } from "./style";
import { entry, home, notFound, section, tag } from "./templates";
import manifest from "./theme.json";

const theme: Theme = { manifest: manifest as ThemeManifest, css, assets, home, entry, section, tag, notFound };

export default theme;
