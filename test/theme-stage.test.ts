// The Stage theme (themes/stage/) on the golden sample sites, plus what is particular to its design:
// one index grid on the home page holding every block's posts, posts with the photo beside the text
// on the dark panel, and grid slots that stay plain links to the post, so the sheet script
// (assets/scripts/stage-sheet.js) is an extra and the site works without it.

import { describe, expect, it } from "vitest";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { settingsInTheme } from "../themes/manifests";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import stagePhotosCss from "../themes/stage/assets/photos.css?raw";
import stagePhotoViewer from "../themes/stage/assets/scripts/photo-viewer.js?raw";
import stageSheetScript from "../themes/stage/assets/scripts/stage-sheet.js?raw";
import { GOLDEN_SITES } from "./theme-golden-sites";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkPinnedPostOnSectionList, checkThemeNotes } from "./theme-notes-sample";

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

/** The full golden site switched to Stage, the way Appearance saves a switch. */
function stageSite(): BuildInput {
  const input = GOLDEN_SITES.full!();
  return { ...input, settings: settingsInTheme(input.settings, "stage") };
}

async function pages(input: BuildInput): Promise<Map<string, string>> {
  const site = await renderSite(input, async () => null);
  return new Map([...site.files].filter(([, file]) => file.contentType.startsWith("text/html")).map(([path, file]) => [path, textOf(file.body)]));
}

describe("Stage theme", () => {
  describe("notes", () => {
    checkThemeNotes("stage", { list: 'class="note-lines"', noteNav: 'aria-label="More notes"', home: 'class="home-notes"' });
    checkPinnedPostOnSectionList("stage");
  });

  checkThemeOnGoldenSites("stage");

  it("carries exact copies of the shared photo stylesheet and full-screen viewer", () => {
    expect(stagePhotosCss).toBe(sharedPhotosCss);
    expect(stagePhotoViewer).toBe(sharedPhotoViewer);
  });

  it("ships the sheet script with the theme", () => {
    expect(BUNDLED_THEMES.stage.scripts).toContain("scripts/stage-sheet.js");
    expect(stageSheetScript).toContain("history.pushState");
  });

  it("draws the home page as one index grid holding every block's entries, under a hidden <h1>", async () => {
    const main = mainOf((await pages(stageSite())).get("/")!);
    expect(main).toMatch(/<h1 class="visually-hidden">Example Site<\/h1>/);
    expect(main.match(/<ul class="grid"/g)).toHaveLength(1);
    const grid = main.slice(main.indexOf('<ul class="grid"'), main.indexOf('<nav class="index-foot"'));
    // Posts from the Writing block and projects from the Field Projects block share the grid.
    expect(grid).toContain('href="/first-post" data-sheet');
    expect(grid).toContain('href="/c-project" data-sheet');
    expect(main).toContain('<a href="/blog">All writing</a>');
  });

  it("frames each slot with crop marks and gives a post without a cover its first letter", async () => {
    const main = mainOf((await pages(stageSite())).get("/")!);
    expect(main).toContain('<span class="crop"><span class="shot slot"><img src="/media/wide.jpg"');
    expect(main).toMatch(/<span class="slot slot-letter" aria-hidden="true">[^<]<\/span><\/span><span class="cell-title">/);
  });

  it("keeps a project without a page of its own out of the sheet: its slot is not a link", async () => {
    const main = mainOf((await pages(stageSite())).get("/")!);
    expect(main).not.toContain('href="/b-project"');
    expect(main).toMatch(/<div class="cell-link"><span class="crop">[\s\S]*?Ünder way/);
  });

  it("draws a post with the photo beside the text on the dark panel, the facts and Back to index", async () => {
    const main = mainOf((await pages(stageSite())).get("/first-post")!);
    expect(main).toContain('<article class="entry entry-dark">');
    expect(main).toMatch(/<figure class="entry-cover"><span class="crop"><span class="shot"><img src="\/media\/wide.jpg"/);
    expect(main).toContain('<h1 class="entry-title">First post</h1>');
    expect(main).toContain('<a class="back-link" href="/"><span aria-hidden="true">↩</span>Back to index</a>');
    expect(main).toContain('<dl class="entry-facts"><dt>By</dt>');
    expect(main).toContain('<ul class="entry-tags" aria-label="Tags">');
  });

  it("leaves the cover out of a post whose owner set it to show no cover", async () => {
    const main = mainOf((await pages(stageSite())).get("/third-post")!);
    expect(main).not.toContain("entry-cover");
  });

  it("gives the sheet what it reads from the post page: the cover, kicker, title, facts and text", async () => {
    const post = (await pages(stageSite())).get("/first-post")!;
    for (const selector of ["entry-cover", "entry-kicker", "entry-title", "entry-facts", "prose"]) {
      expect(stageSheetScript).toContain(`.${selector}`);
      expect(post).toContain(`class="${selector}"`);
    }
  });
});
