// Night, Iki, Ma and Satori in the template format draw what their TypeScript versions drew.
// test/golden/<theme>-*.json holds every page each TypeScript theme rendered for the sample sites in
// theme-golden-sites.ts (with that theme's layouts), captured inside the Worker test runner before
// the TypeScript was removed. Each page here must match after normalising the whitespace between
// tags, the footer year and the stylesheet's content hash.
//
// The capture then had these intended changes applied by a script, and nothing else:
// - the <body> classes Kaku writes for template themes (view-home, view-entry with the page width,
//   view-list), the <main> element's one class, and Kaku's scripts in <head> as the page's
//   features call for them (image frames, search, contents, share, the photo viewer);
// - a post or page with no author on a site with no owner name is signed with the site title, as in
//   Minimal;
// - Satori's home columns lose their columns-N class (CSS counts them with :has()) and its contact
//   button reads Send message, as Kaku's contact form part does in every theme;
// - Iki and Ma set each intro paragraph in its own <p>; Iki's alternating rows name the photo side
//   on the list (rows-alternate, rows-left, rows-right) and Ma's reversed feature rows lose
//   is-reversed, since CSS takes every second row; home project cards and rows follow the section's
//   cover setting; a Ma project names the section it is listed in (Quiet one names Quiet, not the first projects section);
// - the added features: the search button and box in the header, /search drawn with the theme's
//   search template, every tag with its count under a tag archive, and loading frames (shot) around
//   content pictures, with a figure around Ma's full-width cover;
// - later changes on main: the image frames script's new name, the privacy policy's line for
//   signed-in sessions, a project without its own page linking to its section rather than to an
//   address no page has, Ma's project links skipping such projects, as Minimal's do, paused and
//   archived projects leaving the home page, the forms' message for a check that can't be reached, and
//   a home page block leaving out the descriptions its section switches off.

import { describe, expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import ikiFull from "./golden/iki-full.json";
import ikiPlain from "./golden/iki-plain.json";
import ikiUs from "./golden/iki-us.json";
import maFull from "./golden/ma-full.json";
import maPlain from "./golden/ma-plain.json";
import maUs from "./golden/ma-us.json";
import nightFull from "./golden/night-full.json";
import nightPlain from "./golden/night-plain.json";
import nightUs from "./golden/night-us.json";
import satoriFull from "./golden/satori-full.json";
import satoriPlain from "./golden/satori-plain.json";
import satoriUs from "./golden/satori-us.json";
import { themedGoldenSites } from "./theme-golden-sites";
import type { ThemeName } from "../src/db/settings";

type SampleName = "full" | "plain" | "us";
const GOLDEN: Partial<Record<ThemeName, Record<SampleName, Record<string, string>>>> = {
  iki: { full: ikiFull, plain: ikiPlain, us: ikiUs },
  ma: { full: maFull, plain: maPlain, us: maUs },
  night: { full: nightFull, plain: nightPlain, us: nightUs },
  satori: { full: satoriFull, plain: satoriPlain, us: satoriUs },
};
const SAMPLE_NAMES: SampleName[] = ["full", "plain", "us"];

const normalise = (page: string): string =>
  page
    .replace(/(<html lang="[^"]*") data-theme="[^"]*"/, "$1")
    .replace(/>\s*\n\s*</g, "><")
    .replace(/© \d{4}/g, "© YEAR")
    .replace(/\/_kaku\/site\/[0-9a-f]{20}\.css/g, "/_kaku/site/SHEET.css");

async function pagesOf(theme: ThemeName, name: SampleName): Promise<Record<string, string>> {
  const build = themedGoldenSites(theme)[name];
  if (!build) throw new Error(`No sample site named ${name}`);
  const site = await renderSite(build(), async () => null);
  const pages: Record<string, string> = {};
  for (const [path, file] of site.files) if (file.contentType.startsWith("text/html")) pages[path] = String(file.body);
  pages["/404"] = String(site.notFound.body);
  return pages;
}

for (const [theme, samples] of Object.entries(GOLDEN) as [ThemeName, Record<SampleName, Record<string, string>>][]) {
  describe(`${theme} templates against the TypeScript ${theme}`, () => {
    for (const name of SAMPLE_NAMES) {
      it(`draws every page of the ${name} sample site the same`, async () => {
        const pages = await pagesOf(theme, name);
        expect(Object.keys(pages).sort()).toEqual(Object.keys(samples[name]).sort());
        for (const [path, golden] of Object.entries(samples[name])) expect(normalise(pages[path] ?? ""), `${theme} ${name} ${path}`).toBe(normalise(golden));
      });
    }
  });
}
