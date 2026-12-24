// Writes THIRD_PARTY_NOTICES.txt: the licence and copyright notice of every package the Worker, the
// admin app or a site version includes, with their own dependencies, and of the self-hosted fonts.
// Run it after changing a dependency; test/third-party-notices.test.ts fails while the file is stale.

import fs from "node:fs";
import path from "node:path";

/** The packages Kaku's code imports at run time. Their dependencies are followed from their package.json. */
const BUNDLED_PACKAGES = ["highlight.js","prosemirror-model","prosemirror-view","prosemirror-state","prosemirror-commands","prosemirror-keymap","prosemirror-history","prosemirror-schema-list","prosemirror-inputrules","prosemirror-gapcursor","prosemirror-dropcursor","prosemirror-transform","@noble/post-quantum"];
const seen = new Map();
const walk = (n) => { if (seen.has(n)) return; const pj = JSON.parse(fs.readFileSync(path.join("node_modules", n, "package.json"))); seen.set(n, pj); for (const d of Object.keys(pj.dependencies || {})) walk(d); };
BUNDLED_PACKAGES.forEach(walk);
const groups = new Map();
for (const [name, pj] of [...seen].sort((a, b) => a[0].localeCompare(b[0]))) {
  const dir = path.join("node_modules", name);
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  const text = fs.readFileSync(path.join(dir, file), "utf8").replace(/\r/g, "").trim();
  if (!groups.has(text)) groups.set(text, []);
  groups.get(text).push(`${name} ${pj.version} (${pj.license})`);
}
/** The Fontsource families copied into public/_kaku/fonts (scripts/copy-fonts.mjs) and the admin. */
const BUNDLED_FONTS = ["ibm-plex-sans","ibm-plex-mono","bodoni-moda","playfair-display","jost","lora","courier-prime"];
const fontLines = []; let ofl = "";
for (const f of BUNDLED_FONTS) {
  const text = fs.readFileSync(path.join("node_modules/@fontsource", f, "LICENSE"), "utf8").replace(/\r/g, "");
  const first = text.split("\n").find((l) => /copyright/i.test(l)).trim();
  const holder = first.replace(/\s+\S+\.ttf:.*$/, "");
  const pj = JSON.parse(fs.readFileSync(path.join("node_modules/@fontsource", f, "package.json")));
  fontLines.push(`@fontsource/${f} ${pj.version}: ${holder}`);
  const start = text.indexOf("This Font Software is licensed under");
  if (!ofl && start >= 0) ofl = text.slice(start).trim();
}
const rule = "-".repeat(72);
let out = `Third-party notices

Kaku is licensed under the Apache License 2.0 (LICENSE). The Worker, the admin app and the site
versions Kaku builds include the open-source components below. Each keeps its own licence and
copyright notice, reproduced here as its authors ship it. Development tools that are not part of
what Kaku serves (TypeScript, Vite, Vitest, Wrangler) are not listed.

Theme fonts that live in a theme folder carry their own licence file beside the font, in
themes/<theme>/assets/fonts/.

`;
for (const [text, names] of groups) out += `${rule}\n${names.join("\n")}\n${rule}\n\n${text}\n\n`;
out += `${rule}\nFonts self-hosted from Fontsource (SIL Open Font License 1.1)\n${rule}\n\n${fontLines.join("\n")}\n\n${ofl}\n`;
fs.writeFileSync("THIRD_PARTY_NOTICES.txt", out);
console.log(groups.size, "licence texts,", seen.size, "packages,", BUNDLED_FONTS.length, "fonts");
