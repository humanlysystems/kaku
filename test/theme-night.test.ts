// Renders a small site with the Night theme and checks the pages it draws: every page type, one h1
// each, nothing the public CSP would block, the phone menu, both layouts and the menu placements.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite, type RenderedSite } from "../src/render/site";
import { themeFormChecks } from "./theme-forms";
import { heading, paragraph, quote, stored } from "./body";
import { checkPinnedPostOnSectionList, checkThemeNotes } from "./theme-notes-sample";

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
  publicationId: `pub-${overrides.entryId}`,
  section: null,
  subtitle: "",
  body_json: stored(paragraph("A paragraph of text."), heading("A heading"), quote("A quoted line."), paragraph("More text.")),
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

function buildInput(appearance: Partial<BuildInput["settings"]["appearance"]> = {}, layout = "photo-cards"): BuildInput {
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
          { path: "/blog", name: "Stories", type: "post", layout, layoutOptions: {}, perPage: 1, showCovers: true, showExcerpts: true, showDates: true },
          { path: "/work", name: "Projects", type: "project", layout: "photo-cards", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
        ],
        home: [{ kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: "/work" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "night", mode: "dark", accent: "#F97362", ...appearance },
    },
    menus: {
      header: [
        { label: "Stories", url: "/blog", children: [] },
        { label: "More", url: "/about", children: [{ label: "Projects", url: "/work", children: [] }] },
      ],
      footer: [{ label: "About", url: "/about", children: [] }],
    },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/first-post", section: "/blog", title: "First post", excerpt: "The short answer.", cover_media_id: "m1", tags: ["walking", "notes"], published_at: "2025-06-09T09:00:00.000Z" }),
      publication({ entryId: "p2", type: "post", path: "/second-post", section: "/blog", title: "Second post", tags: ["walking"], published_at: "2026-12-18T09:00:00.000Z", fields_json: JSON.stringify({ cover: "none" }) }),
      publication({ entryId: "pg", type: "page", path: "/about", title: "About", excerpt: "Who writes here.", fields_json: JSON.stringify({ width: "wide" }) }),
      publication({ entryId: "pr", type: "project", path: "/a-project", title: "A project", fields_json: JSON.stringify({ line: "One line about it.", status: "active", links: [{ label: "Source", url: "https://example.com/src" }, { label: "Bad", url: "javascript:alert(1)" }], ownPage: true }) }),
    ],
    media: { m1: { id: "m1", url: "/media/m1.jpg", alt: "A harbour at dawn", width: 1600, height: 1067, variants: [800], mime: "image/jpeg" } },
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

const stylesheets = (site: RenderedSite): string[] =>
  [...site.files.values()].filter((file) => file.contentType.startsWith("text/css")).map((file) => (typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body)));

describe("Night theme", () => {
  describe("notes", () => {
    checkThemeNotes("night", { list: 'class="note-cards"', noteNav: 'aria-label="More notes"', home: 'class="recent home-notes"' });
    checkPinnedPostOnSectionList("night");
  });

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
      expect(body, `${path} main landmark`).toContain('<main id="main"');
    }
    expect(pageText(site, "/")).toContain('<details class="phone-menu">');
    expect(stylesheets(site).some((css) => css.includes(".phone-menu") && css.includes('[data-menu="left"]'))).toBe(true);
  });

  it("draws the home page as photo cards, recent stories and an aside", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const home = pageText(site, "/");
    expect(home).toContain('<h1 class="label-heading" id="lead-heading">Latest</h1>');
    expect(home).toContain('alt="A harbour at dawn"');
    expect(home).toContain('class="overlay-card text-card"');
    expect(home).toContain('href="/tag/walking"');
    expect(home).toContain("One line about it.");
    expect(home).toContain('href="https://github.com/example"');
    expect(home).toContain('href="https://example.social/@alex"');
  });

  it("draws the post with its cover, short answer, author, update and tags", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const post = pageText(site, "/first-post");
    expect(post).toContain('class="post-hero"');
    expect(post).toContain('<p class="standfirst">The short answer.</p>');
    expect(post).toContain("By Owner · ");
    expect(post).toContain("min read");
    expect(post).toContain("Last updated");
    expect(post).toContain('href="/tag/notes"');
    expect(pageText(site, "/second-post")).not.toContain("post-hero");
  });

  it("draws projects and pages", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const work = pageText(site, "/work");
    expect(work).toContain('class="project-grid"');
    expect(work).toContain('<a class="project-name" href="/a-project">A project</a>');
    expect(work).toContain(">Active<");
    expect(work).toContain('href="https://example.com/src"');
    expect(work).not.toContain("javascript:");
    expect(pageText(site, "/about")).toContain('class="page-layout width-wide"');
  });

  it("uses the chosen layout and falls back to photo cards", async () => {
    expect(pageText(await renderSite(buildInput(), async () => null), "/blog")).toContain('class="card-grid"');
    expect(pageText(await renderSite(buildInput({}, "thumb-list"), async () => null), "/blog")).toContain('class="thumb-list"');
    expect(pageText(await renderSite(buildInput({}, "year-list"), async () => null), "/blog")).toContain('class="card-grid"');
  });

  it("makes the footer menu the main navigation when the header menu is off", async () => {
    const site = await renderSite(buildInput({ menuPlacement: "off" }), async () => null);
    const home = pageText(site, "/");
    expect(home).toContain('data-menu="off"');
    expect(home).not.toContain("phone-menu");
    expect(home).toContain('<nav aria-label="Main"><ul>');
  });

  it("links the previous and next posts and counts the list", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const newest = pageText(site, "/second-post");
    expect(newest).toContain('<nav class="post-nav" aria-label="More stories"><a class="post-nav-older" href="/first-post"><span class="post-nav-label">← Previous</span><strong>First post</strong></a></nav>');
    expect(pageText(site, "/first-post")).toContain('<a class="post-nav-newer" href="/second-post"><span class="post-nav-label">Next →</span><strong>Second post</strong></a>');
    expect(pageText(site, "/a-project")).not.toContain("post-nav");
    expect(pageText(site, "/blog")).toContain('<p class="list-count">2 stories</p>');
    expect(pageText(site, "/blog")).toContain('<nav class="pagination pagination-count-first" aria-label="Pages"><span class="pagination-count">Page 1 of 2</span><span class="pagination-links"><a rel="next" href="/blog/page/2">Older stories →</a></span></nav>');
    expect(pageText(site, "/work")).toContain('<p class="page-lead">1 project</p>');
    expect(pageText(site, "/tag/walking")).toContain('<p class="page-lead">2 posts</p>');
  });

  it("ends the phone menu with the footer menu and the social links", async () => {
    const panel = pageText(await renderSite(buildInput(), async () => null), "/").split('<div class="phone-extras">')[1]?.split("</nav>")[0] ?? "";
    expect(panel).toContain('href="/about"');
    expect(panel).toContain('href="https://github.com/example"');
  });
});
