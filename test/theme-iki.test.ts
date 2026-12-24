// Renders a small site with the Iki theme and checks the pages it draws: every page type, one h1
// each, nothing the public CSP would block, the phone menu, the layouts and their photo side option.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite, type RenderedSite } from "../src/render/site";
import { themeFormChecks } from "./theme-forms";
import { heading, paragraph, photo, quote, stored } from "./body";
import { checkThemeNotes } from "./theme-notes-checks";

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
  publicationId: `pub-${overrides.entryId}`,
  section: null,
  subtitle: "",
  body_json: stored(paragraph("A paragraph of text."), heading("A heading"), paragraph("More text.")),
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

function buildInput(appearance: Partial<BuildInput["settings"]["appearance"]> = {}, layout = "alternating", layoutOptions: Record<string, string | number> = {}): BuildInput {
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Example Site", ownerName: "Alex Example", tagline: "Notes", intro: "First paragraph.\n\nSecond paragraph.", social: { github: "example", mastodon: "@alex@example.social" } },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sections: [
          { path: "/blog", name: "Writing", type: "post", layout, layoutOptions, perPage: 1, showCovers: true, showExcerpts: true, showDates: true },
          { path: "/work", name: "Projects", type: "project", layout: "photo-grid", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: "/work" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "iki", ...appearance },
    },
    menus: {
      header: [
        { label: "Writing", url: "/blog", children: [] },
        { label: "More", url: "/about", children: [{ label: "Projects", url: "/work", children: [] }] },
      ],
      footer: [{ label: "About", url: "/about", children: [] }],
    },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/first-post", section: "/blog", title: "First post", excerpt: "The short answer.", tags: ["walking", "notes"], published_at: "2025-06-09T09:00:00.000Z" }),
      publication({ entryId: "p2", type: "post", path: "/second-post", section: "/blog", title: "Second post", tags: ["walking"], published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "pg", type: "page", path: "/about", title: "About", fields_json: JSON.stringify({ width: "wide" }) }),
      publication({ entryId: "pr", type: "project", path: "/a-project", title: "A project", fields_json: JSON.stringify({ line: "One line about it.", group: "Making now", status: "active", links: [{ label: "Source", url: "https://example.com/src" }], ownPage: true }) }),
    ],
    media: {},
    redirects: [],
  };
}

const pageText = (site: RenderedSite, path: string): string => {
  const file = site.files.get(path);
  if (!file) throw new Error(`No page at ${path}`);
  return String(file.body);
};

const TALL_MEDIA: BuildInput["media"] = { m1: { id: "m1", url: "/media/tall.jpg", alt: "A chair", width: 800, height: 1200, variants: [], mime: "image/jpeg" } };

/** The input with one entry's text replaced and a tall photo in the library. */
const withBody = (input: BuildInput, entryId: string, body: string): BuildInput => ({ ...input, media: TALL_MEDIA, entries: input.entries.map((entry) => (entry.entryId === entryId ? { ...entry, body_json: body } : entry)) });

const htmlPages = (site: RenderedSite): [string, string][] => [
  ...[...site.files].filter(([, file]) => file.contentType.startsWith("text/html")).map(([path, file]): [string, string] => [path, String(file.body)]),
  ["/404", String(site.notFound.body)],
];


const themeCss = (site: RenderedSite): string =>
  [...site.files.values()].filter((file) => file.contentType.startsWith("text/css")).map((file) => (typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body))).join("\n");

describe("Iki theme", () => {
  themeFormChecks(() => buildInput());

  it("renders every page type within the public CSP with one h1 each", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const pages = htmlPages(site);
    for (const path of ["/", "/first-post", "/about", "/a-project", "/blog", "/blog/page/2", "/work", "/tag/walking", "/404"]) expect(pages.map(([page]) => page)).toContain(path);
    for (const [path, body] of pages) {
      expect(body.match(/<h1[\s>]/g)?.length, `${path} h1 count`).toBe(1);
      expect(body, `${path} style attribute`).not.toMatch(/\sstyle=/);
      expect(body, `${path} style element`).not.toMatch(/<style[\s>]/);
      expect(body.match(/<script(?![^>]*(?:type="application\/ld\+json"|src="(?:https:\/\/challenges\.cloudflare\.com\/turnstile\/|\/_kaku\/site\/)))/g), `${path} script`).toBeNull();
      expect(body, `${path} skip link`).toContain('href="#main"');
    }
    expect(pageText(site, "/")).toContain('<details class="menu-phone">');
    expect(themeCss(site)).toContain(".menu-phone");
  });

  it("draws the post with its short answer, author, update, reading time and tags", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const post = pageText(site, "/first-post");
    expect(post).toContain('<p class="standfirst">The short answer.</p>');
    expect(post).toContain("By Owner");
    expect(post).toContain("Updated <time");
    expect(post).toContain("min read");
    expect(post).toContain('href="/tag/walking"');
  });

  it("links the social profiles and reads the project's one line", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(pageText(site, "/")).toContain('href="https://github.com/example"');
    expect(pageText(site, "/a-project")).toContain("One line about it.");
  });

  it("makes the footer menu the main navigation when the header menu is off", async () => {
    const site = await renderSite(buildInput({ menuPlacement: "off" }), async () => null);
    const home = pageText(site, "/");
    expect(home).toContain('data-menu="off"');
    expect(home).not.toContain("menu-phone");
    expect(home).toMatch(/<nav[^>]*aria-label="Main"><ul><li><a href="\/about"/);
  });

  it("puts the newest post up front as the home page's heading", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(pageText(site, "/")).toMatch(/<h1 class="lead-title"><a class="t" href="\/second-post">Second post<\/a><\/h1>/);
  });

  it("alternates the photo side, or keeps it on one side, and falls back to the first layout", async () => {
    const withCover = (input: BuildInput): BuildInput => ({
      ...input,
      media: { m1: { id: "m1", url: "/media/one.jpg", alt: "A photo", width: 1200, height: 800, variants: [], mime: "image/jpeg" } },
      entries: input.entries.map((entry) => (entry.type === "post" ? { ...entry, cover_media_id: "m1" } : entry)),
    });
    const sideOf = async (options: Record<string, string>, path: string) => pageText(await renderSite(withCover(buildInput({}, "alternating", options)), async () => null), path);
    // The list names the side; CSS sets every second row on the right when sides alternate.
    expect(await sideOf({}, "/blog")).toContain('<ul class="rows rows-alternate"><li class="row has-photo">');
    expect(await sideOf({ imageSide: "right" }, "/blog")).toContain('<ul class="rows rows-right"><li class="row has-photo">');
    expect(await sideOf({ imageSide: "left" }, "/blog/page/2")).toContain('<ul class="rows rows-left"><li class="row has-photo">');
    expect(pageText(await renderSite(buildInput({}, "photo-grid"), async () => null), "/blog")).toContain('class="cards cards-3"');
    expect(pageText(await renderSite(buildInput({}, "year-list"), async () => null), "/blog")).toContain('class="rows rows-alternate"');
  });

  it("serves only the fonts it uses", async () => {
    const site = await renderSite(buildInput(), async (source) => (source.endsWith(".woff2") ? new Uint8Array([1, 2, 3]) : null));
    const css = themeCss(site);
    expect(css).not.toContain("asset(");
    expect(css).not.toContain("local(none)");
  });

  it("shows the latest stories under a post and counts a tag archive", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const post = pageText(site, "/first-post");
    expect(post).toMatch(/<section class="more-stories" aria-labelledby="more-stories">\s*<h2 class="block-title" id="more-stories">Latest stories<\/h2>\s*<ul class="cards cards-3">/);
    expect(post.slice(post.indexOf("more-stories"))).toContain('href="/second-post"');
    expect(post.slice(post.indexOf("more-stories"))).not.toContain('href="/first-post"');
    expect(pageText(site, "/about")).not.toContain("more-stories");
    expect(pageText(site, "/tag/walking")).toContain('<p class="list-note">2 posts</p>');
    expect(pageText(site, "/tag/notes")).toContain('<p class="list-note">1 post</p>');
  });

  it("sets the one post after the introduction beside it, and draws that block once", async () => {
    const input = buildInput();
    const essays = { path: "/essays", name: "Essays", type: "post" as const, layout: "alternating", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
    const reading = { ...input.settings.reading, sections: [...input.settings.reading.sections, essays], home: [{ kind: "latest" as const, section: "/blog", count: 5 }, { kind: "intro" as const }, { kind: "latest" as const, section: "/essays", count: 1 }] };
    const essay = publication({ entryId: "e1", type: "post", path: "/an-essay", section: "/essays", title: "An essay" });
    const home = pageText(await renderSite({ ...input, settings: { ...input.settings, reading }, entries: [...input.entries, essay] }, async () => null), "/");
    expect(home).toMatch(/<section class="home-intro has-story"[^>]*><p>[\s\S]*?<a class="intro-story no-photo" href="\/an-essay">/);
    expect(home.match(/href="\/an-essay"/g)?.length).toBe(1);
  });

  it("words and orders the section pager and the tag pager as in the mocks", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const pager = (path: string) => /<nav class="pagination[\s\S]*?<\/nav>/.exec(pageText(site, path))?.[0] ?? "";
    expect(pager("/blog")).toContain("pagination-count-first");
    expect(pager("/blog")).toContain("Older stories");
    expect(pager("/blog").indexOf("Page 1 of 2")).toBeLessThan(pager("/blog").indexOf("Older stories"));
    expect(pager("/blog/page/2")).toContain("Newer stories");
  });

  it("shows short dates in lists and the full date on the post", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(pageText(site, "/blog")).toContain(">18 Dec 2026</time>");
    expect(pageText(site, "/second-post")).toContain(">18 December 2026</time>");
  });

  it("labels post sections and project statuses, and offers the first menu links on the not found page", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(pageText(site, "/blog")).toContain(">Section<");
    expect(pageText(site, "/work")).not.toContain(">Section<");
    expect(pageText(site, "/work")).toContain(">Active<");
    const main = String(site.notFound.body).split('id="main"')[1] ?? "";
    expect(main.indexOf('href="/blog"')).toBeGreaterThan(-1);
    expect(main.indexOf('href="/about"')).toBeGreaterThan(main.indexOf('href="/blog"'));
  });

  it("sets a tall photo beside the quote before it in a post", async () => {
    const site = await renderSite(withBody(buildInput(), "p1", stored(paragraph("Text."), quote("One good piece."), photo("/media/tall.jpg", "A chair"))), async () => null);
    expect(pageText(site, "/first-post")).toMatch(/<div class="beside"><blockquote>[\s\S]*?<\/blockquote><(p|figure) class="photo-block photo-tall">/);
  });
});

checkThemeNotes("iki", { list: '<div class="listing notes-page">', note: '<article class="post-article note-entry">', home: '<section class="block home-notes"' });
