// Copies the Latin WOFF2 files of the theme fonts from node_modules into public/_kaku/fonts, where the
// Publisher reads them when it builds a site version. Fonts are self-hosted: visitors never load
// them from a third-party font service.

import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const FAMILIES = ["ibm-plex-sans", "bodoni-moda", "playfair-display", "jost", "lora", "courier-prime"];
const target = "public/_kaku/fonts";
mkdirSync(target, { recursive: true });
let copied = 0;
for (const family of FAMILIES) {
  const source = join("node_modules/@fontsource", family, "files");
  for (const file of readdirSync(source).filter((name) => name.includes("-latin-") && name.endsWith(".woff2"))) {
    copyFileSync(join(source, file), join(target, file));
    copied++;
  }
}
console.log(`Copied ${copied} font files to ${target}`);
