// The Rail theme (themes/rail/) on the golden sample sites, plus what is particular to its design:
// the home's year groups with the year turned in the rail, the section on each row, the "Read by
// section" list drawn from the home blocks, and the post's date in the rail with its section link.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import railPhotoViewer from "../themes/rail/assets/scripts/photo-viewer.js?raw";
import { paragraph, quote, stored } from "./body";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkPinnedPostOnSectionList, checkThemeNotes } from "./theme-notes-sample";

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
  const section = { layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Example Site", intro: "One paragraph about the site." },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        home,
        sections: [
          { ...section, type: "post", path: "/journal", name: "Journal", description: "Longer pieces." },
          { ...section, type: "post", path: "/notes", name: "Notes" },
          { ...section, type: "project", path: "/work", name: "Work" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "rail" },
    },
    menus: { header: [{ label: "Journal", url: "/journal", children: [] }, { label: "Notes", url: "/notes", children: [] }], footer: [] },
    entries: [
      publication({ entryId: "j1", type: "post", path: "/mornings", section: "/journal", title: "Slow mornings", excerpt: "The first hour.", body_json: stored(paragraph("Before."), quote("A quote."), paragraph("After.")), published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "j2", type: "post", path: "/coast", section: "/journal", title: "The coast path", published_at: "2025-10-12T09:00:00.000Z" }),
      publication({ entryId: "n1", type: "post", path: "/lists", section: "/notes", title: "Lists I keep", published_at: "2026-11-25T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Field Chair", fields_json: JSON.stringify({ line: "An oak chair.", status: "active", ownPage: true }) }),
    ],
    media: {},
    redirects: [],
  };
}

// Stylesheets come from the built bundles: the test setup turns a stylesheet imported with ?raw into an
// empty string. A bundle's css is its stylesheets in name order, so photos.css comes before style.css.
const photosPart = (css: string, styleStart: string): string => css.slice(0, css.indexOf(styleStart));
const railPhotosCss = photosPart(BUNDLED_THEMES.rail.css, "/* Rail's stylesheet");
const railStyle = BUNDLED_THEMES.rail.css.slice(railPhotosCss.length);

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (input: BuildInput, path: string) => textOf((await renderSite(input, async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Rail theme", () => {
  describe("notes", () => {
    checkThemeNotes("rail", { list: 'class="year-group notes-group"', noteNav: '>More notes</h2>', home: 'class="home-block notes-block span"' });
    checkPinnedPostOnSectionList("rail");
  });

  checkThemeOnGoldenSites("rail");

  it("carries exact copies of the shared photo stylesheet and viewer", () => {
    expect(railPhotosCss.length).toBeGreaterThan(1000);
    // Minimal's test holds its copy to the shared file; Rail's copy matches Minimal's.
    expect(railPhotosCss).toBe(photosPart(BUNDLED_THEMES.minimal.css, "/* Minimal's stylesheet"));
    expect(railPhotoViewer).toBe(sharedPhotoViewer);
  });

  it("groups each latest block by year with the year in the rail and the section on every row", async () => {
    const main = mainOf(await pageOf(buildInput([{ kind: "intro" }, { kind: "latest", section: "/journal", count: 5 }]), "/"));
    expect([...main.matchAll(/<div class="year-group dated-group"><div class="rail-cell"><h3 class="year">(\d{4})<\/h3>/g)].map((match) => match[1])).toEqual(["2026", "2025"]);
    expect(main).toMatch(/<span class="row-title">Slow mornings<\/span><span class="row-sub">The first hour\.<\/span><\/span><span class="row-side">Journal<\/span>/);
    expect(main).toContain('<a href="/journal">All journal</a>');
  });

  it("keeps the accent for the first year group of a list and greys the ones after it in CSS", () => {
    expect(railStyle).toContain(".dated-group ~ .dated-group .year { color: var(--past); }");
  });

  it("names each section above its years only when the home holds more than one latest block", async () => {
    const main = mainOf(await pageOf(buildInput([{ kind: "latest", section: "/journal", count: 5 }, { kind: "latest", section: "/notes", count: 5 }, { kind: "projects", section: "/work" }]), "/"));
    expect(main).toContain('<h2 class="block-label col" id="home-block-1">Journal</h2>');
    expect(main).toContain('<h2 class="block-label col" id="home-block-2">Notes</h2>');
    expect(main).toContain('<span class="row-side">Notes</span>');
    expect(railStyle).toContain("main:not(:has(.latest-block ~ .latest-block)) .latest-block > .block-label");
    // Projects draw as rows too, with the status where a post has its date.
    expect(main).toMatch(/<a class="row" href="\/chair"><span class="row-date">Active<\/span>/);
  });

  it("lists the home's sections under Read by section with their descriptions and counts", async () => {
    const main = mainOf(await pageOf(buildInput([{ kind: "latest", section: "/journal", count: 5 }, { kind: "projects", section: "/work" }]), "/"));
    const list = main.slice(main.indexOf('<ul class="section-list">'));
    expect(list).toContain('<a href="/journal"><span class="section-name">Journal</span><span class="section-description">Longer pieces.</span><span class="section-count">2 entries</span></a>');
    expect(list).toContain('<span class="section-count">1 project</span>');
  });

  it("puts the post's date in the rail, links its section from the menu and keeps one h1", async () => {
    const page = await pageOf(buildInput([{ kind: "intro" }]), "/mornings");
    const main = mainOf(page);
    expect(main).toMatch(/<p class="year rail-date" aria-hidden="true">18 Dec<\/p>/);
    expect(main).toContain(' in <a class="meta-link" href="/journal">Journal</a>');
    expect(main).toContain('<p class="standfirst">The first hour.</p>');
    expect(main).toContain("<blockquote>");
    expect(page.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("works without scripts: the phone menu is a details element and Feed is a plain link", async () => {
    const page = await pageOf(buildInput([{ kind: "intro" }]), "/");
    expect(page).toContain('<details class="menu-phone">');
    expect(page).toContain('<a class="header-feed" href="/feed.xml">Feed</a>');
  });
});
