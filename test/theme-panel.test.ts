// The Panel theme (themes/panel/) on the golden sample sites, plus what is particular to its design:
// the hero line with the intro in a speech bubble, posts as a comic page of panels with letter tiles
// for posts without a photo, the work band, the splash cover with its caption box, and the shared
// photo files kept as copies.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import panelPhotosCss from "../themes/panel/assets/photos.css?raw";
import panelPhotoViewer from "../themes/panel/assets/scripts/photo-viewer.js?raw";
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
  author_id: "u1",
  published_at: "2026-03-01T09:00:00.000Z",
  updated_at: "2026-03-02T09:00:00.000Z",
  ...overrides,
});

/** A small site in Panel: two post sections (the second as a list by year), projects and a gallery post. */
function buildInput(): BuildInput {
  const section = { layout: "", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const gallery = { type: "gallery", attrs: { layout: "grid", images: [{ src: "/media/cover.jpg", alt: "One", caption: "Kettle on" }, { src: "/media/cover.jpg", alt: "Two", caption: "" }] } };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Your Site", tagline: "Drawn and written down", intro: "First paragraph.\n\nSecond paragraph." },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sections: [
          { ...section, type: "post", path: "/journal", name: "Journal" },
          { ...section, type: "post", path: "/notes", name: "Notes", layout: "year-list" },
          { ...section, type: "project", path: "/work", name: "Work", description: "Things I made." },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/journal", count: 8 }, { kind: "latest", section: "/notes", count: 4 }, { kind: "projects", section: "/work" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "panel", accent: "#FF6B4A", headingFont: "Rammetto One", bodyFont: "Archivo" },
    } as BuildInput["settings"],
    menus: { header: [{ label: "Journal", url: "/journal", children: [] }], footer: [] },
    entries: [
      publication({ entryId: "j1", type: "post", path: "/north", section: "/journal", title: "Ten days north", excerpt: "One lens.", cover_media_id: "cover", published_at: "2026-12-18T09:00:00.000Z", fields_json: JSON.stringify({ coverCaption: "The window at seven." }), body_json: stored(paragraph("Text."), quote("The hour is not empty."), gallery as never) }),
      publication({ entryId: "j2", type: "post", path: "/notebooks", section: "/journal", title: "a year of notebooks", published_at: "2026-11-30T09:00:00.000Z" }),
      publication({ entryId: "j3", type: "post", path: "/lamp", section: "/journal", title: "Building a lamp", pinned: 1, published_at: "2026-10-01T09:00:00.000Z" }),
      publication({ entryId: "n1", type: "post", path: "/fog", section: "/notes", title: "Fog", published_at: "2026-11-02T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Field Chair", fields_json: JSON.stringify({ line: "Oak and wool.", status: "active", ownPage: true }) }),
    ],
    media: { cover: { id: "cover", url: "/media/cover.jpg", alt: "A window", width: 1600, height: 900, variants: [], mime: "image/jpeg" } },
    authors: { u1: { name: "Sam Lee", bio: "", website: "", social: {}, slug: "sam-lee", showBox: false, photoMediaId: null } },
    redirects: [],
  };
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const mainOf = async (path: string) => {
  const page = textOf((await renderSite(buildInput(), async () => null)).files.get(path)?.body ?? "");
  return page.slice(page.indexOf("<main"), page.indexOf("</main>"));
};

describe("Panel theme", () => {
  describe("notes", () => {
    checkThemeNotes("panel", { list: 'class="note-panels"', noteNav: 'aria-label="More notes"', home: 'class="home-block home-notes"' });
    checkPinnedPostOnSectionList("panel");
  });

  checkThemeOnGoldenSites("panel");

  it("keeps photos.css and photo-viewer.js as exact copies of the shared files", () => {
    expect(panelPhotosCss).toBe(sharedPhotosCss);
    expect(panelPhotoViewer).toBe(sharedPhotoViewer);
  });

  it("opens the home page with the tagline as the hero line and the intro in a speech bubble", async () => {
    const main = await mainOf("/");
    expect(main).toContain('<section class="hero" aria-label="Introduction"><h1 class="hero-line">Drawn and written down</h1><div class="bubble hero-bubble"><p>First paragraph.</p><p>Second paragraph.</p></div></section>');
  });

  it("lays a posts section out as a comic page: panels with caption boxes, letter tiles without a photo, a pinned box", async () => {
    const main = await mainOf("/");
    expect(main).toContain('<ul class="panels comic">');
    expect(main).toContain('<span class="shot panel-shot"><img src="/media/cover.jpg" alt="A window" width="1600" height="900" loading="lazy" decoding="async"></span><span class="caption-boxes"><span class="caption-box">Journal</span></span>');
    // The tile takes the title's first letter as written; the stylesheet sets it in capitals.
    expect(main).toContain('<span class="panel-tile" aria-hidden="true"><span class="letter">a</span></span>');
    expect(main).toContain('<span class="caption-box">Journal</span><span class="caption-box caption-box-pinned">Pinned</span>');
    expect(main).toContain('<a class="turn-page" href="/journal">Turn the page<span class="visually-hidden">: all journal</span></a>');
  });

  it("draws a section set to the year list as rows, not panels", async () => {
    const main = await mainOf("/");
    const notes = main.slice(main.indexOf(">Notes</h2>"), main.indexOf('class="work-band"'));
    expect(notes).toContain('<div class="year-list">');
    expect(notes).not.toContain("panels");
  });

  it("draws the projects block as the work band with its description and an All projects link", async () => {
    const main = await mainOf("/");
    expect(main).toContain('<h2 class="work-title" id="home-block-4">Work</h2><p class="work-description">Things I made.</p></div><a class="work-all" href="/work">All projects</a>');
    expect(main).toContain('<span class="panel-title">Field Chair</span><span class="panel-line">Oak and wool.</span>');
  });

  it("draws a post with the splash cover and its caption box, the quote as a bubble and previous and next as panels", async () => {
    const main = await mainOf("/north");
    expect(main).toContain('<figure class="cover cover-full"><span class="shot"><img src="/media/cover.jpg"');
    expect(main).toContain('<figcaption class="cover-caption">The window at seven.</figcaption></figure>');
    expect(main).toContain("<blockquote>");
    expect(main).toContain('<figure class="gallery-item"><span class="shot"><img src="/media/cover.jpg" alt="One"');
    expect(main).toContain('By <a class="post-author" href="/author/sam-lee">Sam Lee</a>');
    expect(main).toContain('<span class="panel-tile nav-tile" aria-hidden="true"><span class="letter">a</span></span><span class="post-nav-text"><span class="post-nav-label">Previous</span>');
  });
});
