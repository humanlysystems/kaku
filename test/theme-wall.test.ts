// The Wall theme (themes/wall/) on the golden sample sites, plus what is particular to its design:
// one wall of tiles across the home blocks, the hang drawn from tile positions in CSS, the post's
// photo column, the menu column and the shared photo files.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import wallPhotoViewer from "../themes/wall/assets/scripts/photo-viewer.js?raw";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { heading, paragraph, photo, stored } from "./body";
import { checkPinnedPostOnSectionList, checkThemeNotes } from "./theme-notes-sample";

const entry = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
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

function wallSite(): BuildInput {
  const section = { layout: "wall", layoutOptions: {}, perPage: 2, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Your Site", tagline: "Photographs and notes" },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        home: [{ kind: "latest", section: "/journal", count: 5 }, { kind: "projects", section: "/work" }],
        sections: [
          { ...section, type: "post", path: "/journal", name: "Journal", description: "Travel and making." },
          { ...section, type: "project", path: "/work", name: "Work" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "wall", menuPlacement: "left" },
    },
    menus: { header: [{ label: "Journal", url: "/journal", children: [] }], footer: [] },
    entries: [
      entry({ entryId: "p1", type: "post", path: "/lake", section: "/journal", title: "The lake", tags: ["travel", "film"], cover_media_id: "lake", published_at: "2026-12-10T09:00:00.000Z", body_json: stored(paragraph("Opening."), photo("/media/steps.jpg", "Steps", "The steps."), heading("Later"), paragraph("More.")) }),
      entry({ entryId: "p2", type: "post", path: "/bench", section: "/journal", title: "The bench", excerpt: "An hour before bed.", published_at: "2026-12-01T09:00:00.000Z" }),
      entry({ entryId: "p3", type: "post", path: "/note", section: "/journal", title: "A short note", published_at: "2026-11-01T09:00:00.000Z" }),
      entry({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Chair", cover_media_id: "lake", fields_json: JSON.stringify({ line: "An oak chair.", status: "active", ownPage: true }) }),
    ],
    media: { lake: { id: "lake", url: "/media/lake.jpg", alt: "A lake", width: 800, height: 1000, variants: [], mime: "image/jpeg" } },
    authors: {},
    redirects: [],
  };
}

// The tests run in the Workers runtime, where a ?raw import of a .css file comes back empty and there
// is no file system, so the stylesheets are read from the built bundle: photos.css, then style.css.
const photosPart = (css: string, styleStart: string): string => css.slice(0, css.indexOf(styleStart));
const wallCss = BUNDLED_THEMES.wall.css;

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (path: string) => textOf((await renderSite(wallSite(), async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Wall theme", () => {
  describe("notes", () => {
    checkThemeNotes("wall", { list: 'class="note-wall"', noteNav: 'aria-label="More notes"', home: 'class="home-notes"' });
    checkPinnedPostOnSectionList("wall");
  });

  checkThemeOnGoldenSites("wall");

  it("keeps photos.css and photo-viewer.js as exact copies of the shared files", () => {
    // Minimal's copy is checked against themes/shared/ in its own test, so matching it matches the shared file.
    const wallPhotos = photosPart(wallCss, "/* Wall's stylesheet.");
    expect(wallPhotos).toContain("@keyframes shot-sheen");
    expect(wallPhotos).toBe(photosPart(BUNDLED_THEMES.minimal.css, "/* Minimal's stylesheet."));
    expect(wallPhotoViewer).toBe(sharedPhotoViewer);
    expect(BUNDLED_THEMES.wall.scripts).toEqual(["scripts/photo-viewer.js"]);
  });

  it("hangs every home block's entries on one wall, with a hidden title and links to each section", async () => {
    const main = mainOf(await pageOf("/"));
    expect(main).toContain('<h1 class="visually-hidden">Your Site</h1>');
    expect(main.match(/<ul class="wall"/g)).toHaveLength(1);
    const wall = main.slice(main.indexOf('<ul class="wall"'), main.indexOf("</ul>", main.indexOf('<ul class="wall"')));
    expect(wall.match(/<li class="tile/g)).toHaveLength(4);
    // A cover sits in a loading frame with the tags under the title; a project shows its line.
    expect(wall).toContain('<span class="shot tile-shot"><img src="/media/lake.jpg" alt="A lake" width="800" height="1000" decoding="async"></span><figcaption class="tile-caption"><span class="tile-title">The lake</span><span class="tile-meta">travel, film</span></figcaption>');
    expect(wall).toContain('<a class="tile-link" href="/chair">');
    expect(wall).toContain('<span class="tile-meta">An oak chair.</span>');
    // A post without a cover keeps its place as a tinted slot holding its excerpt.
    expect(wall).toContain('<li class="tile tile-text"><a class="tile-link" href="/bench"><figure><span class="tile-slot"><span class="tile-slot-text">An hour before bed.</span></span>');
    expect(main).toContain('<nav class="wall-more" aria-label="All entries"><a href="/journal">All journal</a><a href="/work">All work</a></nav>');
  });

  it("derives the hang from tile positions: a run of twelve on wide screens and six on phones", () => {
    for (let place = 1; place <= 12; place++) expect(wallCss).toContain(`.wall > :nth-child(12n + ${place})`);
    for (let place = 1; place <= 6; place++) expect(wallCss).toContain(`.wall > :nth-child(6n + ${place})`);
    expect(wallCss).toContain("translate: 0 calc(var(--tile-drop) * 1cqw)");
  });

  it("draws the section list with its description, count and Wall's own page links", async () => {
    const main = mainOf(await pageOf("/journal"));
    expect(main).toContain('<h1 class="list-title">Journal</h1><p class="list-description">Travel and making.</p></div><p class="list-count">3 posts, newest first</p>');
    expect(main).toContain('<nav class="pages" aria-label="Pages"><span class="pages-count">Page 1 of 2</span><a class="pages-older" href="/journal/page/2" rel="next">Older posts</a></nav>');
  });

  it("puts the cover with its photos and the text in its own column, and floats body photos into the photo column", async () => {
    const page = await pageOf("/lake");
    const main = mainOf(page);
    expect(main).toContain('<article class="entry">\n<figure class="entry-cover"><span class="shot"><img src="/media/lake.jpg"');
    expect(main.indexOf('class="entry-cover"')).toBeLessThan(main.indexOf('class="entry-head"'));
    expect(main).toContain('<h1 class="entry-title">The lake</h1>');
    expect(wallCss).toContain(".entry-cover, .entry > .prose > :is(figure, .photo-block, .gallery) { --photo-column: calc(100% - var(--text-column) - 56px); float: left; clear: left;");
  });

  it("holds the name, tagline, menu, tags and footer lines in the menu column, with a Menu button for phones", async () => {
    const page = await pageOf("/");
    const side = page.slice(page.indexOf('<div class="side">'), page.indexOf("<main"));
    expect(side).toContain('<a class="site-name" href="/">Your Site</a>');
    expect(side).toContain('<p class="site-tagline">Photographs and notes</p>');
    expect(side).toContain('<nav class="menu-main" aria-label="Main">');
    expect(side).toContain('<details class="menu-phone">');
    expect(side).toContain('<h2 class="side-label" id="side-tags-title">Tags</h2><ul class="tag-count-list"><li><a href="/tag/film">film</a> <span class="tag-count" aria-hidden="true">1</span>');
    expect(side).toContain('<footer class="site-footer">');
  });
});
