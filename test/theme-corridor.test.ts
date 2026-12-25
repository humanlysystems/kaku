// The Corridor theme (themes/corridor/) on the golden sample sites, plus what is particular to its
// design: the rail with the menu and the footer links, a page holding a gallery drawn as a wall with
// its excerpt and photo count, and a home page block holding a gallery drawn with slide controls.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import corridorPhotoViewer from "../themes/corridor/assets/scripts/photo-viewer.js?raw";
import { paragraph, stored } from "./body";
import { checkPinnedPostOnSectionList, checkThemeNotes } from "./theme-notes-sample";
import { checkThemeOnGoldenSites } from "./theme-site-checks";

const media = (id: string, width: number, height: number) => ({ id, url: `/media/${id}.jpg`, alt: "", width, height, variants: [], mime: "image/jpeg" });
const gallery = (...ids: string[]) => ({ type: "gallery", attrs: { layout: "grid", images: ids.map((id) => ({ src: `/media/${id}.jpg`, alt: `Photo ${id}`, caption: `Caption ${id}` })) } });

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
  publicationId: `pub-${overrides.entryId}`,
  section: null,
  subtitle: "",
  body_json: stored(paragraph("Text.")),
  excerpt: "",
  cover_media_id: null,
  seo_title: "",
  seo_description: "",
  preview_title: "",
  preview_description: "",
  fields_json: "{}",
  pinned: 0,
  menu_order: 0,
  tags: [],
  category: null,
  author: "Owner",
  published_at: "2026-03-01T09:00:00.000Z",
  updated_at: "2026-03-02T09:00:00.000Z",
  ...overrides,
});

function buildInput(home: BuildInput["settings"]["reading"]["home"]): BuildInput {
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Example Site", intro: "One paragraph about the site." },
      reading: { ...DEFAULT_SETTINGS.reading, home, sections: [{ type: "post", path: "/journal", name: "Journal", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true }] },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "corridor" },
    },
    menus: { header: [{ label: "Wildlife", url: "/wildlife", children: [] }, { label: "Contact", url: "/contact", children: [] }], footer: [{ label: "Colophon", url: "/colophon", children: [] }] },
    entries: [
      publication({ entryId: "w", type: "page", path: "/wildlife", title: "Wildlife", excerpt: "Animals in the wild.", body_json: stored(gallery("a", "b", "c"), paragraph("Shot over ten years."), gallery("d")) }),
      publication({ entryId: "h", type: "page", path: "/featured", title: "Featured", body_json: stored(gallery("a", "b")) }),
      publication({ entryId: "t", type: "page", path: "/colophon", title: "Colophon", excerpt: "How the site is made.", body_json: stored(paragraph("Plain words.")) }),
      publication({ entryId: "j", type: "post", path: "/mornings", section: "/journal", title: "Slow mornings" }),
    ],
    media: { a: media("a", 1200, 800), b: media("b", 800, 1200), c: media("c", 1200, 700), d: media("d", 1000, 1000) },
    redirects: [],
  };
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (input: BuildInput, path: string) => textOf((await renderSite(input, async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));
const corridorCss = BUNDLED_THEMES.corridor.css;

describe("Corridor theme", () => {
  describe("notes", () => {
    checkThemeNotes("corridor", { list: 'class="year-group notes-group"', noteNav: '>More notes</h2>', home: 'class="home-block notes-block span"' });
    checkPinnedPostOnSectionList("corridor");
  });

  checkThemeOnGoldenSites("corridor");

  it("carries an exact copy of the shared photo viewer and loads its own script", () => {
    expect(corridorPhotoViewer).toBe(sharedPhotoViewer);
    expect(BUNDLED_THEMES.corridor.scripts).toEqual(expect.arrayContaining(["scripts/photo-viewer.js", "scripts/corridor.js"]));
  });

  it("puts the initials, the menu, the footer links and the copyright in the rail, and keeps a details menu for phones", async () => {
    const page = await pageOf(buildInput([{ kind: "intro" }]), "/");
    const rail = page.slice(page.indexOf('<header class="site-rail">'), page.indexOf("</header>"));
    expect(rail).toContain('<nav class="rail-menu" aria-label="Main"><ul><li><a href="/wildlife">Wildlife</a></li>');
    expect(rail).toContain('<li><a href="/colophon">Colophon</a></li>');
    expect(rail).toContain('<details class="menu-phone">');
    // The initials stand in a box at the top, and the copyright stands upright at the foot.
    expect(rail).toContain('<span class="rail-logo" aria-hidden="true">ES</span>');
    expect(rail).toMatch(/<p class="rail-line">© \d{4} Example Site/);
  });

  it("draws a page holding a gallery with its excerpt, its photo count and the galleries in the body", async () => {
    const main = mainOf(await pageOf(buildInput([{ kind: "intro" }]), "/wildlife"));
    expect(main).toContain('<h1 class="entry-title">Wildlife</h1><p class="standfirst">Animals in the wild.</p><p class="wall-count">4 photos</p>');
    expect(main).toMatch(/<div class="prose"><div class="gallery gallery-grid" data-count="3">/);
    expect(main).toContain("<figcaption>Caption b</figcaption>");
    // The wall is the stylesheet's doing: a page whose prose holds a gallery scrolls sideways on wide screens.
    expect(corridorCss).toContain("main:has(.page-entry .prose > .gallery) { position: fixed;");
    // The line repeats every five photos: tall, short hung low, tall, two short stacked and hung high.
    expect(corridorCss).toContain(".page-entry:has(.prose > .gallery) .gallery-item:is(:nth-child(5n + 1), :nth-child(5n + 3)) { --photo: var(--tall); grid-row: 1 / -1; align-self: center; }");
    expect(corridorCss).toContain(".page-entry:has(.prose > .gallery) .gallery-item:nth-child(5n + 2) { grid-row: 1 / -1; align-self: center; translate: 0 11vh; }");
  });

  it("draws a plain page as Rail does, with its excerpt under the title and no photo count", async () => {
    const main = mainOf(await pageOf(buildInput([{ kind: "intro" }]), "/colophon"));
    expect(main).toContain('<h1 class="entry-title">Colophon</h1><p class="standfirst">How the site is made.</p></header>');
    expect(main).not.toContain("wall-count");
  });

  it("gives a home page block slide controls, hidden until the script has slides to step through", async () => {
    const main = mainOf(await pageOf(buildInput([{ kind: "page", entryId: "h" }, { kind: "latest", section: "/journal", count: 3 }]), "/"));
    expect(main).toContain('<div class="slide-controls" hidden><button type="button" class="slide-step" data-step="-1" aria-label="Previous photo">');
    expect(main).toContain('<div class="gallery gallery-grid" data-count="2">');
    expect(corridorCss).toContain(".page-block:has(.prose > .gallery) .prose:not(.slides-on) > .gallery:not(.gallery ~ .gallery) > .gallery-item:first-child");
  });

  it("ships the focus ring rule for a wall, which takes focus for its keys", () => {
    expect(corridorCss).toContain("main:focus-visible:has(.page-entry .prose > .gallery) { outline: 2px solid var(--accent-text);");
  });
});
