// The Initial theme (themes/initial/) on the golden sample sites, plus what is particular to its design:
// one ink for every colour, letter tiles on the home page, the post page's section link, byline and
// older/latest navigation, and the shared photo files kept as copies.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import initialPhotoViewer from "../themes/initial/assets/scripts/photo-viewer.js?raw";
import { paragraph, stored } from "./body";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkThemeNotes } from "./theme-notes-checks";

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
  publicationId: `pub-${overrides.entryId}`,
  section: null,
  subtitle: "",
  body_json: stored(paragraph("Most mornings start with the kettle.")),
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

/** A site in Initial with a Journal in letter tiles, Notes in the two-column index and Work. */
function buildInput(): BuildInput {
  const section = { layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Your Site", ownerName: "Rowan Hale", intro: "I write and make things." },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sections: [
          { ...section, type: "post", path: "/journal", name: "Journal", layout: "letters" },
          { ...section, type: "post", path: "/notes", name: "Notes", layout: "index" },
          { ...section, type: "project", path: "/work", name: "Work", layout: "" },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/journal", count: 4 }, { kind: "latest", section: "/notes", count: 4 }, { kind: "projects", section: "/work" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "initial", accent: "#2433C9" },
    } as BuildInput["settings"],
    menus: { header: [{ label: "Journal", url: "/journal", children: [] }, { label: "Notes", url: "/notes", children: [] }], footer: [] },
    entries: [
      publication({ entryId: "j1", type: "post", path: "/mornings", section: "/journal", title: "Notes on slow mornings", excerpt: "The kettle first.", published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "j2", type: "post", path: "/coast", section: "/journal", title: "walking the coast", published_at: "2026-10-12T09:00:00.000Z" }),
      publication({ entryId: "n1", type: "post", path: "/notebooks", section: "/notes", title: "A year of notebooks", published_at: "2026-11-30T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Field Chair", fields_json: JSON.stringify({ line: "Oak and wool.", status: "active", ownPage: true }) }),
    ],
    media: {},
    authors: {},
    redirects: [],
  };
}

// The test runner hands CSS imported with ?raw back empty, so the stylesheets are read from the built
// bundle, where each theme's photos.css comes first and its style.css follows from its opening comment.
const splitBundle = (css: string, styleOpening: string): [photos: string, style: string] => [css.slice(0, css.indexOf(styleOpening)), css.slice(css.indexOf(styleOpening))];
const [initialPhotosCss, initialStyle] = splitBundle(BUNDLED_THEMES.initial.css, "/* Initial's stylesheet.");
const [minimalPhotosCss] = splitBundle(BUNDLED_THEMES.minimal.css, "/* Minimal's stylesheet.");

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (path: string) => textOf((await renderSite(buildInput(), async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Initial theme", () => {
  checkThemeOnGoldenSites("initial");

  it("keeps photos.css the same as every bundled theme's and photo-viewer.js an exact copy of the shared file", () => {
    expect(initialPhotosCss.length).toBeGreaterThan(1000);
    expect(initialPhotosCss).toBe(minimalPhotosCss);
    expect(sharedPhotoViewer.length).toBeGreaterThan(1000);
    expect(initialPhotoViewer).toBe(sharedPhotoViewer);
  });

  it("prints in one ink: the only colours named are the default accent, white paper and the form notices", () => {
    const named = new Set(initialStyle.match(/#[0-9a-f]{3,8}\b/gi)?.map((colour) => colour.toUpperCase()));
    expect([...named].sort()).toEqual(["#1F7A3A", "#2433C9", "#B42318", "#FFFFFF"]);
    expect(initialStyle).toContain("--ink: var(--accent, #2433C9)");
    for (const tint of ["--muted", "--wash", "--slot", "--hairline"]) expect(initialStyle).toMatch(new RegExp(`${tint}: color-mix\\(in srgb, var\\(--ink\\)`));
  });

  it("opens the home page with the owner's initial in a tile and marks every entry with its own letter", async () => {
    const main = mainOf(await pageOf("/"));
    expect(main).toContain('<span class="tile tile-intro" aria-hidden="true">R</span><div class="intro-text"><h1 class="intro-name">Rowan Hale</h1>');
    expect(main).toMatch(/<ol class="letters"><li class="lead">.*?<span class="tile tile-lead" aria-hidden="true">N<\/span><span class="entry-text"><span class="entry-title">Notes on slow mornings<\/span><span class="entry-excerpt">The kettle first\.<\/span>/s);
    // A lower-case first letter is set as a capital by the tile's CSS, so the markup keeps it as written.
    expect(main).toContain('<li class="row"><a class="entry-link" href="/coast"><span class="tile tile-row" aria-hidden="true">w</span>');
    expect(main).toContain('<ol class="index"><li><a class="entry-link" href="/notebooks"><span class="tile tile-small" aria-hidden="true">A</span>');
    // A project without a cover shows its letter in the picture slot.
    expect(main).toContain('<ul class="grid projects"><li><a class="entry-link photo-card" href="/chair"><span class="slot slot-letter" aria-hidden="true">F</span><span class="entry-title">Field Chair</span><span class="entry-excerpt">Oak and wool.</span></a></li></ul>');
    expect(main).toContain('<a class="all-link" href="/journal">All 2 entries</a>');
  });

  it("draws a post with its section link from the menu, the byline, and the older and latest navigation", async () => {
    const main = mainOf(await pageOf("/mornings"));
    expect(main).toContain('<p class="entry-section"><a href="/journal">Journal</a></p><h1 class="entry-title">Notes on slow mornings</h1>');
    expect(main).toContain('<div class="col prose prose-post"><p>Most mornings');
    expect(main).toContain('<a class="post-nav-older" href="/coast"><span class="tile tile-nav" aria-hidden="true">w</span>');
    expect(main).toContain('<span class="post-nav-label">This is the latest entry</span><a class="post-nav-title" href="/journal">Back to Journal</a>');
  });

  it("draws the drop cap with CSS alone, so the first letter stays in the text", () => {
    expect(initialStyle).toContain(".prose-post > p:first-of-type:not(.photo-block)::first-letter");
    expect(initialStyle).toContain(".prose-post > p:first-of-type:not(.photo-block)::before");
  });
});

checkThemeNotes("initial", { list: '<div class="stack list notes-page">', note: '<article class="post note-entry">', home: '<section class="home-block home-notes"' });
