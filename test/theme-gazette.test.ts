// The Gazette theme (themes/gazette/) on the golden sample sites, plus what is particular to its design.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type SettingsGroups } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { settingsInTheme } from "../themes/manifests";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import gazettePhotosCss from "../themes/gazette/assets/photos.css?raw";
import gazettePhotoViewer from "../themes/gazette/assets/scripts/photo-viewer.js?raw";
import gazetteManifest from "../themes/gazette/theme.json";
import { heading, paragraph, stored } from "./body";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkThemeNotes } from "./theme-notes-checks";

/** The theme's stylesheets as the build joins them; CSS files imported with ?raw read as empty here. */
const gazetteStyle = BUNDLED_THEMES.gazette.css;

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
  publicationId: `pub-${overrides.entryId}`,
  section: null,
  subtitle: "",
  body_json: stored(paragraph("Opening."), heading("First part"), paragraph("A."), heading("Second part"), paragraph("B."), heading("Third part"), paragraph("C.")),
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

const post = (index: number, overrides: Partial<PublicationData> = {}) =>
  publication({ entryId: `j${index}`, type: "post", path: `/post-${index}`, section: "/journal", title: `Journal post ${index}`, excerpt: `Deck ${index}.`, cover_media_id: "wide", published_at: `2026-11-${String(28 - index).padStart(2, "0")}T09:00:00.000Z`, ...overrides });

const STRIP_HOME: SettingsGroups["reading"]["home"] = [
  { kind: "latest", section: "/journal", count: 5 },
  { kind: "latest", section: "/notes", count: 5 },
  { kind: "projects", section: "/work" },
];
const withHome = <T extends Pick<SettingsGroups, "reading">>(settings: T): T => ({ ...settings, reading: { ...settings.reading, home: STRIP_HOME } });

/** A site with a journal of six posts, a notes section and a projects section, switched to Gazette. */
function buildInput(): BuildInput {
  const section = { layout: "", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const settings = {
    general: { ...DEFAULT_SETTINGS.general, title: "Your Site", tagline: "Notes and projects" },
    reading: {
      ...DEFAULT_SETTINGS.reading,
      sections: [
        { ...section, type: "post" as const, path: "/journal", name: "Journal", description: "Longer pieces." },
        { ...section, type: "post" as const, path: "/notes", name: "Notes" },
        { ...section, type: "project" as const, path: "/work", name: "Work" },
      ],
    },
    seo: DEFAULT_SETTINGS.seo,
    appearance: DEFAULT_SETTINGS.appearance,
  };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    // The home page is set out here, not taken from Gazette's homeDefault, which no longer names a
    // second posts section: the strip is the block after the first posts block, whichever section it shows.
    settings: withHome(settingsInTheme(settings, "gazette")),
    menus: { header: [{ label: "Journal", url: "/journal", children: [] }, { label: "Notes", url: "/notes", children: [] }], footer: [] },
    entries: [
      post(1, { category: "Travel", tags: ["walking"] }),
      post(2, { cover_media_id: null }),
      post(3),
      post(4),
      post(5),
      post(6),
      publication({ entryId: "n1", type: "post", path: "/note-1", section: "/notes", title: "A short note", published_at: "2026-12-01T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "A chair", cover_media_id: "wide", fields_json: JSON.stringify({ line: "Oak.", status: "active", ownPage: true }) }),
    ],
    media: { wide: { id: "wide", url: "/media/wide.jpg", alt: "A window", width: 1600, height: 900, variants: [], mime: "image/jpeg" } },
    authors: {},
    redirects: [],
  };
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (input: BuildInput, path: string) => textOf((await renderSite(input, async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));
const sectionsOf = (main: string, className: string) => [...main.matchAll(new RegExp(`<section class="${className}"[\\s\\S]*?</section>`, "g"))].map((match) => match[0]);

describe("Gazette theme", () => {
  checkThemeOnGoldenSites("gazette");

  it("carries exact copies of the shared photo rules and full-screen view", () => {
    expect(gazettePhotosCss).toBe(sharedPhotosCss);
    expect(gazettePhotoViewer).toBe(sharedPhotoViewer);
    expect(gazetteStyle).toContain("@keyframes shot-sheen");
    expect(BUNDLED_THEMES.gazette.scripts).toEqual(["scripts/photo-viewer.js"]);
  });

  it("bundles every font family theme.json names, with the width axis for the condensed headings", () => {
    for (const family of [...gazetteManifest.fonts.heading, ...gazetteManifest.fonts.body]) expect(gazetteStyle).toContain(`font-family: "${family}"`);
    expect(gazetteStyle).toMatch(/font-family: "Archivo"; font-style: normal; font-weight: 100 900; font-stretch: 62% 125%;[^}]*archivo-latin-wdth-normal\.woff2/);
    expect(Object.keys(BUNDLED_THEMES.gazette.assets).filter((path) => path.startsWith("fonts/")).sort()).toEqual(["fonts/archivo-latin-wdth-normal.woff2", "fonts/newsreader-latin-opsz-italic.woff2", "fonts/newsreader-latin-opsz-normal.woff2"]);
  });

  it("opens the home page with the site name as its one heading, then the front page, the strip and the projects", async () => {
    const main = mainOf(await pageOf(buildInput(), "/"));
    expect(main.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(main).toContain('<h1 class="masthead-name"><a href="/">Your Site</a></h1><p class="masthead-tagline">Notes and projects</p>');
    // The phone's ruled section bar links every section the home page shows.
    expect(main).toMatch(/<nav class="section-bar" aria-label="Sections"><ul><li><a href="\/journal">Journal<\/a><\/li><li><a href="\/notes">Notes<\/a><\/li><li><a href="\/work">Work<\/a><\/li><\/ul><\/nav>/);
    const [front, strip] = sectionsOf(main, "home-latest");
    expect(main.indexOf(front!)).toBeLessThan(main.indexOf(strip!));
    expect(main.indexOf(strip!)).toBeLessThan(main.indexOf('<section class="home-projects"'));
    // The front block holds the newest posts in order: the first is the lead, CSS places the rest.
    const titles = [...front!.matchAll(/<span class="story-title">([^<]*)<\/span>/g)].map((match) => match[1]);
    expect(titles.slice(0, 3)).toEqual(["Journal post 1", "Journal post 2", "Journal post 3"]);
    expect(front).toContain('<h3 class="also-title">Also this week</h3>');
    expect(front).toContain('<span class="story-label">Travel</span>');
    // Only the lead's photo loads at once; the others wait until they scroll into view.
    expect(front!.match(/fetchpriority="high"/g)).toHaveLength(1);
    expect(strip).toContain("A short note");
  });

  it("cuts the top-right corner off every photo frame in the page", () => {
    expect(gazetteStyle).toContain("main .shot { clip-path: polygon(0 0, calc(100% - var(--cut)) 0, 100% var(--cut), 100% 100%, 0 100%); }");
  });

  it("draws a post with its facts row, the contents rail and more from its section beside the text", async () => {
    const main = mainOf(await pageOf(buildInput(), "/post-1"));
    expect(main).toContain('<p class="kicker">Travel</p><h1 class="entry-title">Journal post 1</h1></div><p class="entry-deck">Deck 1.</p>');
    expect(main).toMatch(/<dl class="facts"><div><dt>Written by<\/dt><dd>Owner<\/dd><\/div><div><dt>Published<\/dt><dd><time datetime="[^"]+">[^<]+<\/time><\/dd><\/div><div><dt>Reading time<\/dt><dd>1 minute<\/dd><\/div><div><dt>Filed under<\/dt><dd><a href="\/tag\/walking">walking<\/a><\/dd><\/div><\/dl>/);
    expect(main).toContain('<div class="rail rail-contents"><nav class="contents"');
    // The rail is titled with the menu link of the post's own section, and falls back to plain words.
    expect(main).toContain('<span class="rail-title-plain">Recent posts</span><span class="rail-title-section">More from Journal</span>');
    expect(main).toContain('<nav class="post-nav" aria-label="Older and newer posts"><a class="post-nav-older" href="/post-2">');
  });

  it("names the post's section above its title when it has no category", async () => {
    const main = mainOf(await pageOf(buildInput(), "/post-3"));
    expect(main).toContain('<p class="kicker"><a href="/journal">Journal</a></p><h1 class="entry-title">Journal post 3</h1>');
  });

  it("draws a section list in the layout the section picks: ruled grid, ruled rows or dated lines", async () => {
    const withLayout = (layout: string) => {
      const input = buildInput();
      input.settings.reading.sections = input.settings.reading.sections.map((item) => (item.path === "/journal" ? { ...item, layout } : item));
      return input;
    };
    expect(mainOf(await pageOf(withLayout("grid"), "/journal"))).toContain('<ol class="stories stories-grid">');
    expect(mainOf(await pageOf(withLayout("rows"), "/journal"))).toContain('<ol class="stories stories-rows">');
    const lines = mainOf(await pageOf(withLayout("lines"), "/journal"));
    expect(lines).toContain('<ol class="lines">');
    expect(lines).not.toContain("<img");
  });
});

checkThemeNotes("gazette", { list: '<div class="list-page notes-page">', note: '<article class="post note-entry">', home: '<section class="home-notes"' });
