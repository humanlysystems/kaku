// The Reference theme (themes/reference/) on the golden sample sites, plus what is particular to its design:
// a home page that indexes the sections and features the pinned entry, and posts with numbered contents
// on the left and an "About this entry" panel built from the entry's own fields on the right.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import referencePhotoViewer from "../themes/reference/assets/scripts/photo-viewer.js?raw";
import { heading, paragraph, stored } from "./body";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkPinnedPostOnSectionList, checkThemeNotes } from "./theme-notes-sample";

// Stylesheets come from the built bundles: the test setup turns a stylesheet imported with ?raw into an
// empty string. A bundle's css is its stylesheets in name order, so photos.css comes before style.css.
const photosPart = (css: string, styleStart: string): string => css.slice(0, css.indexOf(styleStart));
const REFERENCE_STYLE_START = "/* Reference's stylesheet";
const referenceStyle = BUNDLED_THEMES.reference.css.slice(BUNDLED_THEMES.reference.css.indexOf(REFERENCE_STYLE_START));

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

/** One posts section and one projects section on the home page, a pinned post with a cover caption, and a post with headings. */
function buildInput(): BuildInput {
  const section = { layout: "index", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const headings = stored(paragraph("Opening."), heading("Choosing the notebook"), paragraph("A."), heading("What goes on a page"), paragraph("B."), heading("The weekly review"), paragraph("C."));
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Example Site", intro: "An index of notes." },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        home: [{ kind: "intro" }, { kind: "latest", section: "/notes", count: 6 }, { kind: "projects", section: "/work" }],
        sections: [
          { ...section, type: "post", path: "/notes", name: "Notes", description: "Short entries on tools." },
          { ...section, type: "project", path: "/work", name: "Work" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "reference", accent: "#1F5C85", headingFont: "Alegreya", bodyFont: "Alegreya" },
    },
    menus: { header: [{ label: "Notes", url: "/notes", children: [] }, { label: "Work", url: "/work", children: [] }], footer: [{ label: "About", url: "/about", children: [] }] },
    entries: [
      publication({ entryId: "n1", type: "post", path: "/notebooks", section: "/notes", title: "A year of notebooks", tags: ["habits"], body_json: headings, published_at: "2026-11-30T09:00:00.000Z" }),
      publication({ entryId: "n2", type: "post", path: "/mornings", section: "/notes", title: "Slow mornings", excerpt: "The first hour.", tags: ["habits"], cover_media_id: "cover", fields_json: JSON.stringify({ coverCaption: "The window at seven." }), pinned: 1, published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Field Chair", menu_order: 1, fields_json: JSON.stringify({ line: "An oak chair.", group: "Furniture", status: "active", ownPage: true }) }),
      publication({ entryId: "about", type: "page", path: "/about", title: "About" }),
    ],
    media: { cover: { id: "cover", url: "/media/cover.jpg", alt: "A window", width: 1600, height: 900, variants: [], mime: "image/jpeg" } },
    redirects: [],
  };
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const mainOf = async (path: string) => {
  const page = textOf((await renderSite(buildInput(), async () => null)).files.get(path)?.body ?? "");
  return page.slice(page.indexOf("<main"), page.indexOf("</main>"));
};

describe("Reference theme", () => {
  describe("notes", () => {
    checkThemeNotes("reference", { list: 'class="note-list" aria-label="Notes, newest first"', noteNav: 'aria-label="Older and newer notes"', home: 'class="home-notes"' });
    checkPinnedPostOnSectionList("reference");
  });

  checkThemeOnGoldenSites("reference");

  it("carries exact copies of the shared photo rules and full-screen view", () => {
    const referencePhotos = photosPart(BUNDLED_THEMES.reference.css, REFERENCE_STYLE_START);
    expect(referencePhotos.length).toBeGreaterThan(1000);
    // Minimal's test holds its copy to the shared file; Reference's copy matches Minimal's.
    expect(referencePhotos).toBe(photosPart(BUNDLED_THEMES.minimal.css, "/* Minimal's stylesheet"));
    expect(referencePhotoViewer).toBe(sharedPhotoViewer);
    expect(sharedPhotoViewer.length).toBeGreaterThan(1000);
    expect(Object.keys(BUNDLED_THEMES.reference.assets)).toContain("scripts/photo-viewer.js");
  });

  it("indexes each section on the home page with its description, count, latest date and entries", async () => {
    const main = await mainOf("/");
    expect(main).toContain('<h1 class="visually-hidden">Example Site, home</h1>');
    expect(main).toContain('<h2 class="rule-heading" id="sections-title">Sections</h2>');
    expect(main).toContain('<h3 class="section-name" id="section-2"><a href="/notes">Notes</a></h3><p class="section-description">Short entries on tools.</p><p class="section-count">2 entries, latest 30 November 2026</p>');
    expect(main).toContain('<li><a href="/chair">Field Chair</a> <span class="muted">(Furniture)</span></li>');
    expect(main).toContain('<p class="section-count">1 project</p>');
  });

  it("features the pinned entry with its framed cover and caption, and lists latest entries in the side panel", async () => {
    const main = await mainOf("/");
    const featured = main.slice(main.indexOf('<section class="featured"'), main.indexOf("</section>", main.indexOf('<section class="featured"')));
    expect(featured).toContain('<figure class="featured-cover"><span class="shot"><img src="/media/cover.jpg" alt="A window" width="1600" height="900"');
    expect(featured).toContain("<figcaption>The window at seven.</figcaption>");
    expect(featured).toContain('<a class="featured-title" href="/mornings">Slow mornings</a> The first hour.');
    expect(main).toContain('<span><a href="/notebooks">A year of notebooks</a> <span class="muted">in Notes</span></span>');
    expect(main).toContain('<h2 class="side-title" id="see-also-title">See also</h2><ul class="see-also-list"><li><a href="/about">About</a></li></ul>');
  });

  it("draws a post with a breadcrumb, numbered contents beside the text and the facts panel", async () => {
    const main = await mainOf("/notebooks");
    expect(main).toContain('<nav class="breadcrumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li class="crumb" data-current="true"><a href="/notes">Notes</a></li><li aria-current="page">A year of notebooks</li></ol></nav>');
    expect(main).toContain('<div class="entry-layout has-contents">');
    expect(main).toContain('<div class="toc"><a class="toc-top" href="#top">Beginning</a><nav class="contents"');
    expect(main).toContain('<article class="entry" id="top">');
    expect(main).toContain('<p class="facts-kind">Entry<span class="crumb in-section" data-current="true"> in Notes</span></p>');
    expect(main).toContain("<dt>Published</dt><dd><time datetime=\"2026-11-30T09:00:00.000Z\">30 November 2026</time></dd>");
    expect(main).toContain('<div class="crumb" data-current="true"><dt>Section</dt><dd><a href="/notes">Notes</a></dd></div>');
    expect(main).toContain('<dt>Tags</dt><dd><a href="/tag/habits">habits</a></dd>');
    expect(main).toContain('<dt>Related</dt><dd><ul class="facts-related"><li><a href="/mornings">Slow mornings</a></li></ul></dd>');
    expect(main).toContain('<span class="post-nav-label">Newer<span class="crumb in-section" data-current="true"> in Notes</span></span><span class="post-nav-title">Slow mornings</span>');
  });

  it("numbers the contents and the headings with CSS counters, which need no script", () => {
    expect(referenceStyle).toContain(".has-contents .prose > h2 { counter-increment: entry-section; }");
    expect(referenceStyle).toContain(".contents-list > li { counter-increment: contents; }");
    expect(Object.keys(BUNDLED_THEMES.reference.assets).filter((asset) => asset.startsWith("scripts/"))).toEqual(["scripts/photo-viewer.js"]);
  });

  it("leaves out the contents column and its Beginning link on a post without headings", async () => {
    const main = await mainOf("/mornings");
    expect(main).toContain('<div class="entry-layout">');
    expect(main).not.toContain("toc-top");
    expect(main).toContain('<figure class="entry-cover"><span class="shot"><img src="/media/cover.jpg"');
    expect(main).toContain('<figcaption class="cover-caption">The window at seven.</figcaption>');
    // The newest post has no newer one, so the second link leads back to its section, as the post mock shows.
    expect(main).toContain('<span class="post-nav-label">Newest entry, back to</span><span class="post-nav-title">All Notes entries</span>');
  });
});
