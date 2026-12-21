// Iki: light only, editorial and photo-led. A centred masthead, Bodoni headlines, drop caps, large
// pull quotes and story lists where photo and text swap sides.

import type { Theme, ThemeManifest } from "../../src/render/types";
import { assets, css } from "./style";
import { entry, home, notFound, section, tag } from "./templates";
import manifest from "./theme.json";

const theme: Theme = { manifest: manifest as ThemeManifest, css, assets, home, entry, section, tag, notFound };

export default theme;
