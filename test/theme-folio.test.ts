// The Folio theme (themes/folio/) on the golden sample sites, plus what is particular to its design:
// the home page as a table of contents in parts, the post as a book page with a numbered plate and
// an asterism, and the shared photo files kept as copies of themes/shared/.

import { describe, expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import type { BuildInput } from "../src/render/input";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import folioPhotoViewer from "../themes/folio/assets/scripts/photo-viewer.js?raw";
import { GOLDEN_SITES } from "./theme-golden-sites";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkPinnedGroupInYearList, checkThemeNotes } from "./theme-notes-checks";

/** The full golden site drawn with Folio, as saved. */
async function folioSite(change: (input: BuildInput) => BuildInput = (input) => input) {
  const input = GOLDEN_SITES.full!();
  const site = await renderSite(change({ ...input, settings: { ...input.settings, appearance: { ...input.settings.appearance, theme: "folio" } } }), async () => null);
  return (path: string): string => {
    const file = site.files.get(path);
    if (!file) throw new Error(`No page at ${path}`);
    return typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body);
  };
}

// Stylesheets come from the built bundles: the test setup turns a stylesheet imported with ?raw into an
// empty string. A bundle's css is its stylesheets in name order, so photos.css comes before style.css.
const photosPart = (css: string, styleStart: string): string => css.slice(0, css.indexOf(styleStart));
const folioStyle = BUNDLED_THEMES.folio.css.slice(BUNDLED_THEMES.folio.css.indexOf("/* Folio's stylesheet"));

const mainOf = (page: string): string => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Folio theme", () => {
  checkThemeOnGoldenSites("folio");

  it("keeps photos.css and photo-viewer.js as exact copies of the shared files", () => {
    const folioPhotos = photosPart(BUNDLED_THEMES.folio.css, "/* Folio's stylesheet");
    expect(folioPhotos.length).toBeGreaterThan(1000);
    // Minimal's test holds its copy to the shared file; Folio's copy matches Minimal's.
    expect(folioPhotos).toBe(photosPart(BUNDLED_THEMES.minimal.css, "/* Minimal's stylesheet"));
    expect(folioPhotoViewer).toBe(sharedPhotoViewer);
    expect(sharedPhotoViewer.length).toBeGreaterThan(1000);
  });

  it("bundles EB Garamond and loads no other family", () => {
    expect(BUNDLED_THEMES.folio.manifest.fonts).toEqual({ heading: ["EB Garamond"], body: ["EB Garamond"] });
    const families = new Set([...folioStyle.matchAll(/font-family:\s*"([^"]+)"/g)].map((match) => match[1]));
    expect([...families]).toEqual(["EB Garamond"]);
  });

  it("draws the home page as a table of contents: the intro first, then one numbered part per section", async () => {
    const page = mainOf((await folioSite())("/"));
    const heading = page.indexOf('<h1 class="contents-heading">Contents</h1>');
    expect(heading).toBeGreaterThan(page.indexOf('class="preface"'));
    // Part numbers come from a CSS counter, since templates have no arithmetic.
    expect(page.match(/class="part-number"/g)).toHaveLength(2);
    expect(folioStyle).toContain('content: "Part " counter(part, upper-roman)');
    expect(page).toContain('<a href="/blog">All 3 entries</a>');
    expect(page).toMatch(/<a class="leader-row" href="\/a-project"><span class="leader-title"><span class="leader-name">A project<\/span><span class="leader-line">, <i>One line about it\.<\/i><\/span><\/span><span class="leader" aria-hidden="true"><\/span><span class="leader-end">Making now<\/span><\/a>/);
    // The page block is a part of the contents without a number.
    expect(page).toContain('class="part part-page"');
  });

  it("leaves the year off dates in the newest year only", async () => {
    const page = mainOf((await folioSite())("/"));
    expect(page).toContain('<ol class="leaders leaders-newest">');
    expect(page).toMatch(/<time class="leader-end" datetime="2025-06-09T09:00:00.000Z">9 Jun<span class="leader-year"> 2025<\/span><\/time>/);
    expect(folioStyle).toContain(".leaders-newest .leader-year, .year-group .leader-year { display: none; }");
  });

  it("sets a post as a book page: a numbered plate, tags as a sentence, an asterism and the way back to the contents", async () => {
    const pages = await folioSite();
    const post = mainOf(pages("/first-post"));
    expect(post).toMatch(/<figure class="plate plate-cover"><span class="shot"><img [^>]*><\/span><figcaption class="plate-caption"><\/figcaption><\/figure>/);
    expect(post).toContain('Filed under <a href="/tag/walking">walking</a> and <a href="/tag/notes">notes</a>.');
    expect(post).toContain('<p class="asterism" aria-hidden="true">⁂</p>');
    expect(post).toContain('<span class="leader-label">Return</span><span class="leader-title">to the contents</span>');
    // The golden post's author has no profile, so the byline names them without a link.
    expect(post).toContain(', by Guest Writer');
    // An inline cover sits at the top of the text, framed the same way.
    expect(mainOf(pages("/second-post"))).toMatch(/<div class="prose"><figure class="plate plate-cover">/);
    expect(folioStyle).toContain('.plate-caption:empty::before { content: "Plate " counter(plate, upper-roman); }');
  });

  it("folds a side menu into the Menu button on phones and keeps a top menu on the page", () => {
    expect(folioStyle).toMatch(/:is\(\[data-menu="left"\], \[data-menu="right"\]\) \.menu-desktop \{ display: none; \}/);
    expect(folioStyle).toMatch(/:is\(\[data-menu="left"\], \[data-menu="right"\]\) \.menu-phone \{ display: block; \}/);
  });
});

checkThemeNotes("folio", { list: '<div class="list-page notes-page">', note: '<article class="post note-entry">', home: '<section class="part home-notes"' });

describe("Folio year lists", () => {
  checkPinnedGroupInYearList("folio");
});
