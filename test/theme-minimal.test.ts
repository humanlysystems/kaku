// Renders a small site with the Minimal theme and checks the pages it draws: every page type, one h1
// each, nothing the public CSP would block, the phone menu, and each layout and menu placement.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite, type RenderedSite } from "../src/render/site";
import { themeFormChecks } from "./theme-forms";
import { heading, paragraph, stored } from "./body";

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

function buildInput(appearance: Partial<BuildInput["settings"]["appearance"]> = {}, layout = "year-list", layoutOptions: Record<string, string | number> = {}): BuildInput {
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
          { path: "/work", name: "Projects", type: "project", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: "/work" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "minimal", ...appearance },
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

const htmlPages = (site: RenderedSite): [string, string][] => [
  ...[...site.files].filter(([, file]) => file.contentType.startsWith("text/html")).map(([path, file]): [string, string] => [path, String(file.body)]),
  ["/404", String(site.notFound.body)],
];

describe("Minimal theme", () => {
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
    expect([...site.files.values()].some((file) => file.contentType.startsWith("text/css") && String(new TextDecoder().decode(file.body as Uint8Array)).includes(".menu-phone"))).toBe(true);
  });

  it("draws the post with its short answer, reading time, tags, author and last update", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const post = pageText(site, "/first-post");
    expect(post).toContain('<p class="standfirst">The short answer.</p>');
    // docs/design.md (SEO) asks every post to name its author and last update in the text.
    expect(post).toContain("· Updated <time");
    expect(post).toContain('href="/tag/walking"');
    expect(post).toContain("min read");
  });

  it("groups the list by year and numbers its pages", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const home = pageText(site, "/");
    expect(home).toMatch(/<h3 class="year">2026<\/h3>[\s\S]*<h3 class="year">2025<\/h3>/);
    expect(home).toContain('href="https://github.com/example"');
    expect(home).toContain('href="https://example.social/@alex"');
    expect(pageText(site, "/blog")).toContain('href="/blog/page/2" aria-label="Page 2"');
  });

  it("draws cards in the chosen columns and masonry on the wide frame", async () => {
    const cards = await renderSite(buildInput({}, "cards", { columns: 2 }), async () => null);
    expect(pageText(cards, "/blog")).toContain('class="cards cards-2"');
    // Kaku adds the Appearance › Style classes after the theme's own.
    expect(pageText(cards, "/blog")).toMatch(/<body class="view-list layout-wide[ "]/);
    const masonry = await renderSite(buildInput({}, "masonry"), async () => null);
    expect(pageText(masonry, "/blog")).toContain('class="masonry"');
    const unknown = await renderSite(buildInput({}, "photo-grid"), async () => null);
    expect(pageText(unknown, "/blog")).toContain('class="year-list"');
  });

  it("makes the footer menu the main navigation when the header menu is off", async () => {
    const site = await renderSite(buildInput({ menuPlacement: "off", mode: "dark" }), async () => null);
    const home = pageText(site, "/");
    expect(home).toContain('data-menu="off"');
    expect(home).not.toContain("menu-phone");
    expect(home).toContain('<nav aria-label="Main"><ul class="footer-menu">');
  });

  it("links the older and newer posts and counts the list", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const newest = pageText(site, "/second-post");
    expect(newest).toContain('<nav class="post-nav" aria-label="More writing"><a class="post-nav-older" href="/first-post"><span class="post-nav-label">← Older</span><span class="post-nav-title">First post</span></a></nav>');
    expect(pageText(site, "/first-post")).toContain('<a class="post-nav-newer" href="/second-post"><span class="post-nav-label">Newer →</span>');
    expect(pageText(site, "/about")).not.toContain("post-nav");
    expect(pageText(site, "/blog")).toContain('<p class="list-subtitle">2 posts</p>');
    expect(pageText(site, "/blog/page/2")).toContain('<p class="list-subtitle">2 posts</p>');
    expect(pageText(site, "/tag/walking")).toContain('<h1 class="list-title">Tagged “walking” <span class="list-count">2 posts</span></h1>');
    expect(pageText(site, "/tag/notes")).toContain('<h1 class="list-title">Tagged “notes” <span class="list-count">1 post</span></h1>');
  });

  it("shows a page's cover as a small portrait above its text", async () => {
    const input = buildInput();
    input.media = { m1: { id: "m1", url: "/media/m1.jpg", alt: "The author", width: 1200, height: 1500, variants: [], mime: "image/jpeg" } };
    for (const entry of input.entries) if (entry.type === "page") entry.cover_media_id = "m1";
    expect(pageText(await renderSite(input, async () => null), "/about")).toMatch(/class="shot page-portrait"[^>]*>\s*<img [^>]*alt="The author"/);
  });

  it("sends the accent for dark mode only for an accent the theme pairs", async () => {
    const stylesFor = async (accent: string) => [...(await renderSite(buildInput({ accent }), async () => null)).files.values()].filter((file) => file.contentType.startsWith("text/css")).map((file) => (typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body))).join("");
    expect(await stylesFor("#C2410C")).toContain("--accent-on-dark:#FB923C;");
    expect(await stylesFor("#123456")).not.toContain("--accent-on-dark:");
  });
});
