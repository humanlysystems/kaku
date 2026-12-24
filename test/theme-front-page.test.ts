// The Front Page theme (themes/front-page/) on the golden sample sites, plus what is particular to its design.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import frontPagePhotosCss from "../themes/front-page/assets/photos.css?raw";
import frontPagePhotoViewer from "../themes/front-page/assets/scripts/photo-viewer.js?raw";
import { paragraph, stored } from "./body";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkThemeNotes } from "./theme-notes-checks";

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

/** Five posts in a Front page section, two notes on the notes band and one project. */
function buildInput(): BuildInput {
  const section = { layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const post = (number: number, overrides: Partial<PublicationData> = {}) =>
    publication({ entryId: `p${number}`, type: "post", path: `/post-${number}`, section: "/blog", title: `Post ${number}`, excerpt: `Excerpt ${number}.`, tags: ["habits"], cover_media_id: "tall", author_id: "u1", published_at: `2026-0${10 - number}-01T09:00:00.000Z`, ...overrides });
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Your Site", tagline: "Notes and projects" },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        home: [{ kind: "latest", section: "/blog", count: 5 }, { kind: "latest", section: "/notes", count: 5 }, { kind: "projects", section: "/work" }],
        sections: [
          { ...section, type: "post", path: "/blog", name: "Journal", layout: "front", description: "Essays, newest first." },
          { ...section, type: "post", path: "/notes", name: "Notes", layout: "notes", description: "" },
          { ...section, type: "project", path: "/work", name: "Work", layout: "front", description: "" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "front-page", mode: "light", accent: "#7A2233", headingFont: "Gloock", bodyFont: "Instrument Sans" },
    },
    menus: { header: [{ label: "Journal", url: "/blog", children: [] }, { label: "Notes", url: "/notes", children: [] }], footer: [] },
    entries: [
      post(1, { fields_json: JSON.stringify({ coverCaption: "The window at seven." }) }),
      post(2),
      post(3),
      post(4),
      post(5, { pinned: 1, published_at: "2025-01-01T09:00:00.000Z" }),
      publication({ entryId: "n1", type: "post", path: "/note-1", section: "/notes", title: "Heron on the canal", published_at: "2026-12-20T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Field Chair", cover_media_id: "tall", fields_json: JSON.stringify({ line: "Oak and wool.", status: "active", ownPage: true }) }),
    ],
    media: {
      tall: { id: "tall", url: "/media/tall.jpg", alt: "A tall photo", width: 800, height: 1000, variants: [], mime: "image/jpeg" },
      face: { id: "face", url: "/media/face.jpg", alt: "", width: 400, height: 400, variants: [], mime: "image/jpeg" },
    },
    authors: { u1: { name: "Robin Ash", bio: "", website: "", social: {}, slug: "robin-ash", showBox: false, photoMediaId: "face" } },
    redirects: [],
  };
}

/** The theme's stylesheets as the build joins them. */
const frontPageCss = BUNDLED_THEMES["front-page"].css;
const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (path: string) => textOf((await renderSite(buildInput(), async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Front Page theme", () => {
  checkThemeOnGoldenSites("front-page");

  it("carries exact copies of the shared photo stylesheet and full-screen view script", () => {
    expect(frontPagePhotosCss).toBe(sharedPhotosCss);
    expect(frontPagePhotoViewer).toBe(sharedPhotoViewer);
    expect(frontPageCss).toContain(sharedPhotosCss.trim());
    expect(BUNDLED_THEMES["front-page"].scripts).toEqual(["scripts/photo-viewer.js"]);
  });

  it("draws the first posts block as the lead, the next two and a list under the section's heading", async () => {
    const main = mainOf(await pageOf("/"));
    const top = main.slice(main.indexOf('<ol class="top-stories">'), main.indexOf("</ol>"));
    // Pinned first, then newest first; the lead's photo loads first and the rest lazily.
    expect(top.indexOf("/post-5")).toBeLessThan(top.indexOf("/post-1"));
    expect(top.indexOf("/post-1")).toBeLessThan(top.indexOf("/post-2"));
    expect(top.match(/fetchpriority="high"/g)).toHaveLength(1);
    expect(top).toContain('<span class="pin">Pinned</span><span class="kicker"><span class="kicker-section">Journal, </span>habits</span><h2 class="top-title">Post 5</h2>');
    // The list under the heading holds every entry; CSS shows the fourth onwards on the first block.
    const list = main.slice(main.indexOf('<section class="home-block front-more'), main.indexOf('<section class="home-block notes-band'));
    expect(list).toContain('<h2 class="block-title" id="home-block-1">Journal</h2><p class="block-desc">Essays, newest first.</p>');
    expect(list.match(/<li class="row has-cover">/g)).toHaveLength(5);
    expect(list).toContain('<a class="button-link" href="/blog">All journal posts</a>');
    expect(main.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("picks out the lead and the next two with CSS, and lets a later Front page block list everything", () => {
    expect(frontPageCss).toContain(".top-story:nth-child(n + 4) { display: none; }");
    expect(frontPageCss).toContain(".front-block:not(.front-block ~ .front-block) .rows > .row:nth-child(-n + 3) { display: none; }");
    expect(frontPageCss).toContain(".front-block ~ .front-block .front-top { display: none; }");
    expect(frontPageCss).toContain("margin: -190px 0 0 88px;");
  });

  it("draws a Notes band section as titles and dates only, and projects with their line", async () => {
    const main = mainOf(await pageOf("/"));
    const band = main.slice(main.indexOf('<section class="home-block notes-band'), main.indexOf('<section class="home-block work-block'));
    expect(band).toContain('<li class="note"><a class="note-link" href="/note-1"><time class="note-date" datetime="2026-12-20T09:00:00.000Z">20 Dec</time><span class="note-title">Heron on the canal</span></a></li>');
    expect(band).not.toContain("<img");
    expect(main).toContain('<span class="work-title">Field Chair</span><span class="work-line">Oak and wool.</span>');
  });

  it("opens a post with the tall cover and its caption beside the title, deck and byline", async () => {
    const main = mainOf(await pageOf("/post-1"));
    expect(main).toContain('<header class="post-head wrap has-cover">');
    expect(main).toContain('<figcaption class="cover-caption"><span class="caption-dash" aria-hidden="true"></span><span>The window at seven.</span></figcaption>');
    expect(main).toContain('<p class="kicker post-kicker"><a href="/tag/habits">habits</a></p><h1 class="post-title">Post 1</h1><p class="deck">Excerpt 1.</p>');
    expect(main).toContain('<a class="byline-name" href="/author/robin-ash">Robin Ash</a>');
    expect(main).toContain('<span class="shot byline-photo">');
    expect(main.indexOf('class="post-cover"')).toBeLessThan(main.indexOf('class="post-intro"'));
  });

  it("ends a post with the Read next band of the section's other posts", async () => {
    const main = mainOf(await pageOf("/post-1"));
    expect(main).toContain('<h2 class="read-next-title" id="read-next-title">Read next</h2>');
    expect(main.slice(main.indexOf('class="read-next"')).match(/<li class="row/g)).toHaveLength(3);
  });
});

checkThemeNotes("front-page", { list: '<div class="list-page notes-page wrap">', note: '<article class="note-entry col">', home: '<section class="home-block notes-band home-notes"' });
