// Writes THIRD_PARTY_NOTICES.txt: the licence and copyright notice of every package the Worker, the
// admin app or a site version includes, with the packages they depend on, and of every font Kaku or
// a bundled theme serves. Run it after changing a dependency or a theme font.
// With --check it writes nothing and fails when the file differs from what it would write; npm run
// check runs it that way. test/third-party-notices.test.ts also checks versions inside the test pool.

import fs from "node:fs";
import path from "node:path";

/**
 * What Kaku serves, read from package.json by the same rule test/third-party-notices.test.ts uses:
 * every dependency, plus the editor's ProseMirror modules and the Fontsource fonts, which are
 * devDependencies because Vite bundles them. Their own dependencies are followed from their package.json.
 */
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
const served = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.devDependencies).filter((name) => name.startsWith("prosemirror-") || name.startsWith("@fontsource/"))];
const FONTSOURCE = "@fontsource/";
const BUNDLED_PACKAGES = served.filter((name) => !name.startsWith(FONTSOURCE));
const BUNDLED_FONTS = served.filter((name) => name.startsWith(FONTSOURCE)).map((name) => name.slice(FONTSOURCE.length));

const OUTPUT = "THIRD_PARTY_NOTICES.txt";
const RULE = "-".repeat(72);
const OFL_START = "This Font Software is licensed under";

const readText = (file) => fs.readFileSync(file, "utf8").replace(/\r/g, "").trim();

/** Finds a package the way Node does: in the importer's own node_modules first, then in each folder above it. */
function resolvePackage(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    if (dir === path.dirname(dir)) throw new Error(`${name} is not installed (needed from ${fromDir})`);
  }
}

/** Every served package with its resolved folder, keyed by folder so a nested second version is kept too. */
function servedPackages() {
  const found = new Map();
  const visit = (name, fromDir) => {
    const dir = resolvePackage(name, fromDir);
    if (found.has(dir)) return;
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    found.set(dir, manifest);
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, dir);
  };
  for (const name of BUNDLED_PACKAGES) visit(name, process.cwd());
  return [...found].sort(([, a], [, b]) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** The holder lines of an OFL file: each copyright line above the licence text, without the per-file list that follows it. */
const copyrightHolders = (text) => [...new Set(text.slice(0, text.indexOf(OFL_START)).split("\n").filter((line) => /copyright|©/i.test(line)).map((line) => line.trim().replace(/\s+\S+\.(?:ttf|otf):.*$/, "")))];

function packageSections() {
  const groups = new Map();
  for (const [dir, manifest] of servedPackages()) {
    const file = fs.readdirSync(dir).find((name) => /^licen[cs]e/i.test(name));
    if (!file) throw new Error(`${manifest.name} ships no licence file`);
    const text = readText(path.join(dir, file));
    groups.set(text, [...(groups.get(text) ?? []), `${manifest.name} ${manifest.version} (${manifest.license})`]);
  }
  return [...groups].map(([text, names]) => `${RULE}\n${names.join("\n")}\n${RULE}\n\n${text}\n`);
}

/** Fontsource families and theme fonts, all under the SIL Open Font License 1.1: one holder line each, then the licence once. */
function fontSection() {
  const lines = [];
  let licence = "";
  const addOfl = (text) => {
    const start = text.indexOf(OFL_START);
    if (start < 0) return false;
    licence ||= text.slice(start);
    return true;
  };
  for (const family of BUNDLED_FONTS) {
    const dir = path.join("node_modules/@fontsource", family);
    const text = readText(path.join(dir, "LICENSE"));
    if (!addOfl(text)) throw new Error(`@fontsource/${family} is not under the SIL Open Font License`);
    lines.push(`@fontsource/${family} ${JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version}: ${copyrightHolders(text).join(" ")}`);
  }
  const themeHolders = new Map();
  for (const theme of fs.readdirSync("themes").sort()) {
    const fonts = path.join("themes", theme, "assets/fonts");
    if (!fs.existsSync(fonts)) continue;
    for (const file of fs.readdirSync(fonts).filter((name) => name.endsWith(".txt")).sort()) {
      const text = readText(path.join(fonts, file));
      if (!addOfl(text)) throw new Error(`${fonts}/${file} is not an SIL Open Font License file`);
      if (copyrightHolders(text).length === 0) throw new Error(`${fonts}/${file} names no copyright holder`);
      for (const holder of copyrightHolders(text)) themeHolders.set(holder, [...(themeHolders.get(holder) ?? []), theme]);
    }
  }
  for (const [holder, themes] of [...themeHolders].sort(([a], [b]) => a.localeCompare(b))) lines.push(`${holder} (theme fonts: ${[...new Set(themes)].join(", ")})`);
  return `${RULE}\nFonts (SIL Open Font License 1.1)\n${RULE}\n\n${lines.join("\n")}\n\n${licence}\n`;
}

const notices = `Third-party notices

Kaku is licensed under the Apache License 2.0 (LICENSE). The Worker, the admin app and the site
versions Kaku builds include the open-source components below. Each keeps its own licence and
copyright notice, reproduced here as its authors ship it. Development tools that are not part of
what Kaku serves (TypeScript, Vite, Vitest, Wrangler) are not listed. Theme folders also keep each
font's licence file beside the font, in themes/<theme>/assets/fonts/.

${[...packageSections(), fontSection()].join("\n")}`;

if (process.argv.includes("--check")) {
  const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, "utf8") : "";
  if (current !== notices) {
    console.error(`${OUTPUT} is out of date: run node scripts/third-party-notices.mjs`);
    process.exit(1);
  }
} else {
  fs.writeFileSync(OUTPUT, notices);
  console.log(`Wrote ${OUTPUT}`);
}
