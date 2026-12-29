// What the site draws for notes, photo posts and project details, in Minimal (NotesList, NotePage,
// MinimalHomeNotes, MinimalPhotoPost and MinimalProjectPortfolio mockups): the notes list and page,
// the Copy button's script, feeds, tag pages, search and the home page's Notes block.

import { describe, expect, it } from "vitest";
import { SEARCH_LIMITS } from "../src/config";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import { COPY_SCRIPT } from "../src/lib/copy-script";
import { plainExcerpt } from "../src/lib/excerpt";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { type BodyNode, paragraph, photo, stored, words } from "./body";

const MEDIA_URL = "/media/harbour.jpg";
const SECTION = { layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };

const code = (text: string): BodyNode => ({ type: "code_block", content: [words(text)] });
const sourcedQuote = (text: string, source: string): BodyNode => ({ type: "blockquote", attrs: { source }, content: [paragraph(text)] });
const gallery = { layout: "grid", images: [{ src: MEDIA_URL, alt: "The harbour", caption: "Morning" }] };

const entry = (overrides: Partial<BuildInput["entries"][number]> & Pick<BuildInput["entries"][number], "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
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

function buildInput(entries: BuildInput["entries"]): BuildInput {
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: DEFAULT_SETTINGS.general,
      reading: {
        ...DEFAULT_SETTINGS.reading,
        home: [{ kind: "notes", count: 3 }],
        sections: [
          { ...SECTION, type: "post", path: "/blog", name: "Blog" },
          { ...SECTION, type: "project", path: "/work", name: "Work" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: DEFAULT_SETTINGS.appearance,
    },
    menus: { header: [], footer: [] },
    entries,
    media: { m1: { id: "m1", url: MEDIA_URL, alt: "The harbour", width: 1600, height: 1000, variants: [], mime: "image/jpeg" } },
    redirects: [],
  };
}

const ENTRIES: BuildInput["entries"] = [
  entry({ entryId: "n1", type: "note", path: "/notes/abc123", title: "", body_json: stored(paragraph("Rename every file."), code("mv a b")), tags: ["shell"], published_at: "2026-03-05T09:00:00.000Z" }),
  entry({ entryId: "n2", type: "note", path: "/notes/def456", title: "", body_json: stored(sourcedQuote("The map is not the walk.", "A trail guide")), pinned: 1, published_at: "2026-03-01T09:00:00.000Z" }),
  entry({ entryId: "p1", type: "post", path: "/harbour", section: "/blog", title: "Harbour in fog", excerpt: "Six photos of the harbour.", body_json: stored(photo(MEDIA_URL, "The harbour")), fields_json: JSON.stringify({ format: "photo" }), published_at: "2026-02-20T09:00:00.000Z" }),
  entry({
    entryId: "w1",
    type: "project",
    path: "/field-chair",
    section: "/work",
    title: "Field Chair",
    tags: ["shell"],
    fields_json: JSON.stringify({ line: "A low oak chair", ownPage: true, year: "2026", kind: "Furniture", client: "A library", role: "Design and making", gallery }),
  }),
];

const render = () => renderSite(buildInput(ENTRIES), async () => null);
const page = (site: Awaited<ReturnType<typeof render>>, path: string): string => String(site.files.get(path)?.body ?? "");

describe("A menu link to a page whose address changed", () => {
  it("opens the page's address of today, at any depth, and marks it as current there", async () => {
    const input = buildInput(ENTRIES);
    const moved = { label: "Chair", url: "/old-chair", children: [] };
    input.menus = { header: [moved, { label: "More", url: "/harbour", children: [moved] }], footer: [] };
    input.redirects = [{ from: "/old-chair", entryId: "w1" }, { from: "/harbour", entryId: "w1" }, { from: "/gone", entryId: "unpublished" }];
    const html = page(await renderSite(input, async () => null), "/field-chair");
    expect(html).not.toContain('href="/old-chair"');
    expect(html).toMatch(/href="\/field-chair"[^>]*aria-current="page"/);
    // A page of today keeps its own address, whatever once redirected from it.
    expect(html).toContain('href="/harbour"');
  });
});

describe("Notes on the site", () => {
  it("draws the notes list with the pinned note first, and each note at its short address", async () => {
    const site = await render();
    const list = page(site, "/notes");
    expect(list).toContain('<ol class="note-cards" aria-label="Notes, newest first">');
    expect(list.indexOf("The map is not the walk.")).toBeGreaterThan(-1);
    expect(list.indexOf("The map is not the walk.")).toBeLessThan(list.indexOf("Rename every file."));
    expect(list).toContain("Pinned</span>");
    expect(page(site, "/notes/abc123")).toContain("Rename every file.");
  });

  it("draws a quote with its source and a code snippet with a Copy button its script reveals", async () => {
    const site = await render();
    expect(page(site, "/notes/def456")).toMatch(/<figure class="quote"><blockquote>\s*<p>The map is not the walk\.<\/p>\s*<\/blockquote>\s*<figcaption>A trail guide<\/figcaption><\/figure>/);
    const note = page(site, "/notes/abc123");
    expect(note).toContain('<div class="snip"><pre><code>mv a b\n</code></pre><button type="button" class="copy" data-copy aria-label="Copy code" hidden>Copy</button></div>');
    const script = [...site.files].find(([, file]) => (typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body)) === COPY_SCRIPT)?.[0];
    expect(script).toMatch(/^\/_kaku\/site\/[0-9a-f]{20}\.js$/);
    expect(note).toContain(`<script src="${script}" defer></script>`);
    expect(page(site, "/notes/def456")).not.toContain(String(script));
    expect(page(site, "/blog")).not.toContain(String(script));
  });

  it("puts notes in the feeds, tag pages, search index, sitemap and llms.txt", async () => {
    const site = await render();
    expect(page(site, "/feed.xml")).toContain("https://example.com/notes/abc123");
    expect(page(site, "/notes/feed.xml")).toContain("https://example.com/notes/def456");
    const tag = page(site, "/tag/shell");
    expect(tag).toContain("/notes/abc123");
    expect(tag).toContain("Field Chair");
    expect(page(site, "/search-index.json")).toContain("/notes/abc123");
    expect(page(site, "/sitemap.xml")).toContain("https://example.com/notes/abc123</loc>");
    expect(page(site, "/llms.txt")).toContain("Notes:\n\nRename every file. mv a b\nhttps://example.com/notes/abc123");
  });

  it("leads the home page's Notes block with the pinned note", async () => {
    const home = page(await render(), "/");
    const block = home.slice(home.indexOf("home-notes"));
    expect(block).toContain("All notes");
    expect(block.indexOf("The map is not the walk.")).toBeLessThan(block.indexOf("Rename every file."));
  });

  it("describes a note in its link previews with its own words, cut at a word like a missing excerpt", async () => {
    const long = `${"Walk the  long\nway home. ".repeat(30)}End.`;
    const notes = [entry({ entryId: "n3", type: "note", path: "/notes/ghi789", title: "", body_json: stored(paragraph(long)) })];
    const note = page(await renderSite(buildInput(notes), async () => null), "/notes/ghi789");
    const expected = plainExcerpt(long, SEARCH_LIMITS.excerptChars);
    expect(expected).toMatch(/^Walk the long way home\. .*home\.…$/);
    expect(expected.length).toBeLessThanOrEqual(SEARCH_LIMITS.excerptChars + 1);
    // Twitter cards read og:description when there is no twitter:description.
    for (const tag of ['<meta name="description"', '<meta property="og:description"']) expect(note).toContain(`${tag} content="${expected}">`);
    expect(page(await render(), "/notes/abc123")).toContain('<meta property="og:description" content="Rename every file. mv a b">');
  });

  it("draws no notes list and no notes feed when the site has no notes", async () => {
    const site = await renderSite(buildInput(ENTRIES.filter((item) => item.type !== "note")), async () => null);
    expect(site.files.has("/notes")).toBe(false);
    expect(site.files.has("/notes/feed.xml")).toBe(false);
  });
});

describe("Photo posts and project details", () => {
  it("shows a photo post's photo in lists instead of an excerpt, and keeps the excerpt for link previews", async () => {
    const site = await render();
    const list = page(site, "/blog");
    expect(list).toContain("Harbour in fog, photo post, 1 photo");
    expect(list).not.toContain("Six photos of the harbour.");
    expect(page(site, "/harbour")).toContain('<meta property="og:description" content="Six photos of the harbour.">');
  });

  it("shows a project's year, kind, client, role, photos and tags on its own page", async () => {
    const project = page(await render(), "/field-chair");
    for (const text of ["2026", "Furniture", "A library", "Design and making", 'href="/tag/shell"']) expect(project).toContain(text);
    expect(project).toContain('<section class="project-photos" aria-label="Photos, 1"><div class="gallery gallery-grid" data-count="1">');
  });

  it("heads a project page with a link back to its list and ends it with its first link as a button, as MinimalProjectPortfolio does", async () => {
    const links = [{ label: "Order one", url: "https://shop.example/chair" }, { label: "Drawings", url: "https://example.com/drawings" }];
    const fields = JSON.parse(ENTRIES[3]!.fields_json) as Record<string, unknown>;
    const entries = [...ENTRIES.slice(0, 3), { ...ENTRIES[3]!, fields_json: JSON.stringify({ ...fields, links, status: "archived" }) }];
    const project = page(await renderSite(buildInput(entries), async () => null), "/field-chair");
    expect(project).toContain('<header class="col entry-head"><p class="post-meta"><a class="entry-crumb" href="/work">Work</a></p><h1 class="entry-title">Field Chair</h1><p class="standfirst">A low oak chair</p><dl class="project-details"');
    expect(project).toContain('<footer class="col post-foot"><p class="project-actions"><a class="project-button" href="https://shop.example/chair" rel="noopener">Order one</a><a class="project-link" href="https://example.com/drawings" rel="noopener">Drawings</a></p><ul class="tags" aria-label="Tags">');
    // The spec's order: facts, gallery, text, links, tags.
    const order = ['class="project-details"', 'class="project-photos"', 'class="col prose"', 'class="project-actions"', 'class="tags"'].map((marker) => project.indexOf(marker));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(project).not.toContain("Archived");
  });

  it("marks a portrait gallery photo so a photo post can draw it centred and narrower", async () => {
    const media = { ...buildInput(ENTRIES).media, tall: { id: "tall", url: "/media/tall.jpg", alt: "A door", width: 800, height: 1000, variants: [], mime: "image/jpeg" } };
    const body = stored({ type: "gallery", attrs: { layout: "grid", images: [{ src: MEDIA_URL, alt: "The harbour", caption: "" }, { src: "/media/tall.jpg", alt: "A door", caption: "" }] } });
    const input = { ...buildInput([entry({ entryId: "p2", type: "post", path: "/doors", section: "/blog", title: "Doors", body_json: body, fields_json: JSON.stringify({ format: "photo" }) })]), media };
    const post = page(await renderSite(input, async () => null), "/doors");
    expect(post).toContain('<section class="photo-post-photos" aria-label="Photos, 2"><div class="gallery gallery-grid" data-count="2">');
    expect(post).toContain('<figure class="gallery-item"><span class="shot"><img src="/media/harbour.jpg"');
    expect(post).toContain('<figure class="gallery-item photo-tall"><span class="shot"><img src="/media/tall.jpg"');
  });
});
