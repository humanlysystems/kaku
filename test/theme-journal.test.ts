// The Journal theme (themes/journal/) on the golden sample sites, plus what is particular to its
// design: the large name with topic chips, a lead story and cards in the first latest block, section
// colours taken from position in CSS, the post's section chip, byline and related cards, and the
// shared photo files kept as copies of themes/shared/.

import { describe, expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import type { BuildInput } from "../src/render/input";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import journalPhotosCss from "../themes/journal/assets/photos.css?raw";
import journalPhotoViewer from "../themes/journal/assets/scripts/photo-viewer.js?raw";
import { GOLDEN_SITES } from "./theme-golden-sites";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkThemeNotes } from "./theme-notes-checks";

/** The full golden site drawn with Journal, as saved. */
async function journalSite(change: (input: BuildInput) => BuildInput = (input) => input) {
  const input = GOLDEN_SITES.full!();
  const site = await renderSite(change({ ...input, settings: { ...input.settings, appearance: { ...input.settings.appearance, theme: "journal" } } }), async () => null);
  return (path: string): string => {
    const file = site.files.get(path);
    if (!file) throw new Error(`No page at ${path}`);
    return typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body);
  };
}

/** The theme's stylesheets as the build joins them (a ?raw import of a .css file reads empty under the Workers test pool). */
const journalStyle = BUNDLED_THEMES.journal.css;
const mainOf = (page: string): string => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Journal theme", () => {
  checkThemeOnGoldenSites("journal");

  it("keeps photos.css and photo-viewer.js as exact copies of the shared files", () => {
    expect(journalPhotosCss).toBe(sharedPhotosCss);
    expect(journalPhotoViewer.length).toBeGreaterThan(1000);
    expect(journalPhotoViewer).toBe(sharedPhotoViewer);
  });

  it("bundles Bricolage Grotesque and Atkinson Hyperlegible Next, light mode only", () => {
    expect(BUNDLED_THEMES.journal.manifest.fonts).toEqual({ heading: ["Bricolage Grotesque", "Atkinson Hyperlegible Next"], body: ["Atkinson Hyperlegible Next", "Bricolage Grotesque"] });
    expect(BUNDLED_THEMES.journal.manifest.modes).toEqual(["light"]);
    const families = new Set([...journalStyle.matchAll(/@font-face \{ font-family: "([^"]+)"/g)].map((match) => match[1]));
    expect([...families]).toEqual(["Bricolage Grotesque", "Atkinson Hyperlegible Next"]);
  });

  it("opens the home page with the name, then chips for everything, each section block and each tag", async () => {
    const page = mainOf((await journalSite())("/"));
    expect(page).toMatch(/<h1 class="intro-name">[^<]+<\/h1>/);
    const chips = page.slice(page.indexOf('<nav class="topics"'), page.indexOf("</nav>"));
    expect(page.indexOf('<nav class="topics"')).toBeGreaterThan(page.indexOf('class="intro"'));
    expect(chips).toContain('<a class="chip chip-all" href="/" aria-current="page">Everything</a>');
    // One chip per latest or projects block (Writing and Field Projects), in the blocks' order.
    expect(chips.match(/<li class="chip-section">/g)).toHaveLength(2);
    expect(chips.indexOf('href="/blog"')).toBeLessThan(chips.indexOf('href="/work"'));
    expect(chips).toContain('<li class="chip-tag"><a class="chip chip-outline" href="/tag/walking">walking</a></li>');
  });

  it("draws a latest block as one lead story and cards, each card with the section's label", async () => {
    const page = mainOf((await journalSite())("/"));
    const block = page.slice(page.indexOf('<section class="block block-section block-latest"'), page.indexOf("</section>", page.indexOf("block-latest")));
    expect(block.match(/<article class="lead/g)).toHaveLength(1);
    expect(block).toContain('<h3 class="lead-title" id="lead-2"><a href="/second-post">Second &lt;post&gt;</a></h3>');
    // The lead's entry is not repeated among the cards.
    expect(block.match(/href="\/second-post"/g)).toHaveLength(2);
    expect(block).toMatch(/<span class="entry-label"><span class="dot" aria-hidden="true"><\/span>Writing<\/span><span class="card-title">Third post<\/span>/);
    // Both link texts are written; CSS shows "Show older posts" under the first latest block and
    // the count link under later ones.
    expect(block).toMatch(/<span class="more-first">Show older posts<\/span><span class="more-rest">All \d+ writing<\/span>/);
  });

  it("takes section colours from position, since sections carry no colour", () => {
    for (const step of ["3n+1", "3n+2", "3n+3"]) {
      expect(journalStyle).toContain(`.chip-section:nth-child(${step} of .chip-section), .block-section:nth-child(${step} of .block-section) {`);
      expect(journalStyle).toContain(`body:has(.menu-desktop > ul > li:nth-child(${step}) a[aria-current]) {`);
    }
    expect(journalStyle).toContain(".block-latest:nth-child(1 of .block-latest) .block-head { order: 1;");
  });

  it("heads a post with its section chip from the header menu, the title and a byline", async () => {
    const page = mainOf((await journalSite())("/first-post"));
    expect(page).toContain('<header class="col post-head"><a class="section-chip" href="/blog"><span class="dot" aria-hidden="true"></span>Writing</a><h1 class="post-title">First post</h1><p class="dek">The short answer.</p><div class="byline">');
    expect(page).toContain('<span class="byline-meta"><time datetime="2025-06-09T09:00:00.000Z">');
  });

  it("ends a post with up to three related cards instead of older and newer links", async () => {
    const page = mainOf((await journalSite())("/second-post"));
    const related = page.slice(page.indexOf('<section class="related"'));
    expect(related).toContain('<h2 class="related-title" id="related-title">You might also like</h2>');
    expect(related).toContain('href="/third-post"');
    expect(related).not.toContain('href="/second-post"');
    expect(page).not.toContain("post-nav");
  });

  it("keeps tag pages neutral and lists every tag with its count", async () => {
    const page = mainOf((await journalSite())("/tag/walking"));
    expect(page).toContain('<div class="listing listing-mixed">');
    expect(page).toMatch(/<a class="chip chip-outline" href="\/tag\/walking" aria-current="page">walking <span class="tag-count" aria-hidden="true">2<\/span>/);
    expect(journalStyle).toContain(".listing-mixed, .search-page, .not-found { --tint: #FFFFFF;");
  });
});

checkThemeNotes("journal", { list: '<div class="listing notes-page">', note: '<article class="post note-entry">', home: '<section class="block block-notes home-notes"' });
