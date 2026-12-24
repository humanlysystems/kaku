// Renders a small site with the Satori theme and checks the pages it draws: every page type, one h1
// each, nothing the public CSP would block, the phone menu, both layouts and the menu placements.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite, type RenderedSite } from "../src/render/site";
import { themeFormChecks } from "./theme-forms";
import { heading, paragraph, photo, quote, stored } from "./body";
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

function buildInput(appearance: Partial<BuildInput["settings"]["appearance"]> = {}, layout = "numbered-list"): BuildInput {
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
          { path: "/work", name: "Projects", type: "project", layout: "numbered-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: "/work" }, { kind: "page", entryId: "pg" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "satori", mode: "dark", accent: "#E2B43F", ...appearance },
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

describe("Satori theme", () => {
  describe("notes", () => {
    checkThemeNotes("satori", { list: 'class="note-cards"', noteNav: 'aria-label="Note navigation"', home: 'class="note-rows"' });
    checkPinnedPostOnSectionList("satori");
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

  it("draws the home page as an intro and numbered columns", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const home = pageText(site, "/");
    expect(home).toContain('<h1 class="hero-title" id="hero-title">Example Site</h1>');
    expect(home).toContain('<span class="marked">Second paragraph.</span>');
    expect(home).toContain('<ul class="columns"><li class="column">');
    expect(home).toMatch(/01\.<\/span><h2 class="column-heading"><a href="\/blog">Stories<\/a>[\s\S]*02\.[\s\S]*03\./);
    expect(home).toContain('href="https://github.com/example"');
    expect(home).toContain('href="https://example.social/@alex"');
  });

  it("draws the post with its details, short answer, author, update and tags", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const post = pageText(site, "/first-post");
    expect(post).toContain('&lt;- back to Stories');
    expect(post).toContain('aria-label="Post details"');
    expect(post).toContain('<p class="standfirst">The short answer.</p>');
    expect(post).toContain("<dt>By</dt><dd>Owner</dd>");
    expect(post).toContain("min read");
    expect(post.match(/>(?:Last u|U)pdated/g)).toEqual([">Last updated"]);
    expect(post).toContain('href="/tag/notes"');
    expect(post).toContain('alt="A harbour at dawn"');
    expect(pageText(site, "/second-post")).not.toContain("post-cover");
  });

  it("draws projects and pages, numbered from the header menu", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const work = pageText(site, "/work");
    expect(work).toContain('class="project-list"');
    expect(work).toContain('<a class="project-name" href="/a-project">A project</a>');
    expect(work).toContain('<span class="status">Active</span>');
    expect(work).toContain('href="https://example.com/src"');
    expect(work).not.toContain("javascript:");
    expect(pageText(site, "/blog")).toContain('<span class="number">01.</span><h1 class="list-title">Stories</h1>');
    expect(pageText(site, "/about")).toContain('<span class="number">02.</span>');
    expect(pageText(site, "/about")).toContain('class="page-layout width-wide"');
  });

  it("sets the intro's quotation beside the title, with the person after the dash", async () => {
    const input = buildInput();
    input.settings.general.intro = 'First paragraph.\n\n"Slow is <b>fine</b>." - Alex';
    const home = pageText(await renderSite(input, async () => null), "/");
    expect(home).toContain('<figure class="hero-quote"><blockquote>&quot;Slow is &lt;b&gt;fine&lt;/b&gt;.&quot;</blockquote><figcaption>- Alex</figcaption></figure>');
    expect(home.match(/class="marked"/g)?.length).toBe(1);
    expect(pageText(await renderSite(buildInput(), async () => null), "/")).not.toContain("hero-quote");
  });

  it("fills a page's home column from the footer menu and ends it at the contact page", async () => {
    const input = buildInput();
    const about = input.entries.find((entry) => entry.entryId === "pg");
    if (!about) throw new Error("The test site needs its About page");
    input.entries.push({ ...about, entryId: "ct", publicationId: "pub-ct", path: "/contact", title: "Contact" });
    input.menus.footer = [{ label: "Feed", url: "/feed.xml", children: [] }, { label: "Write to me", url: "/contact", children: [] }, { label: "Elsewhere", url: "https://example.org", children: [] }];
    const site = await renderSite(input, async () => null);
    const column = pageText(site, "/").split('<h2 class="column-heading"><a href="/about">')[1]?.split("</li></ul>")[0] ?? "";
    expect(column).toContain('<a href="/contact"><span class="t">Write to me</span>');
    expect(column).not.toMatch(/Feed|Elsewhere/);
    expect(pageText(site, "/")).toContain('<a class="column-more" href="/contact">Say hello →</a>');
    expect(pageText(site, "/contact")).toContain('<span class="number">03.</span>');
  });

  it("calls a section of photo-only posts a gallery", async () => {
    const input = buildInput();
    expect(pageText(await renderSite(input, async () => null), "/")).toContain(">Read all →</a>");
    for (const entry of input.entries) if (entry.type === "post") entry.body_json = stored(photo("/media/m1.jpg", "A harbour"));
    expect(pageText(await renderSite(input, async () => null), "/")).toContain('<a class="column-more" href="/blog">View gallery →</a>');
  });

  it("leaves out a status it does not know and links the 404 page to the menu", async () => {
    const input = buildInput();
    for (const entry of input.entries) if (entry.type === "project") entry.fields_json = JSON.stringify({ status: "someday", ownPage: true });
    const site = await renderSite(input, async () => null);
    expect(pageText(site, "/work")).not.toMatch(/someday|class="status"/);
    expect(String(site.notFound.body)).toContain('<ul class="not-found-links"><li><a href="/blog">Stories →</a></li><li><a href="/about">More →</a></li></ul>');
  });

  it("uses the chosen layout and falls back to the numbered list", async () => {
    expect(pageText(await renderSite(buildInput(), async () => null), "/blog")).toContain('<ol class="row-list">');
    expect(pageText(await renderSite(buildInput({}, "plain-list"), async () => null), "/blog")).toContain('<ul class="row-list">');
    expect(pageText(await renderSite(buildInput({}, "photo-cards"), async () => null), "/blog")).toContain('<ol class="row-list">');
  });

  it("sets labels and headings lowercase in CSS without changing the stored text", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(pageText(site, "/blog")).toContain(">Stories</h1>");
    expect(stylesheets(site).some((css) => /h1,h2,h3[^{]*\{text-transform:lowercase\}/.test(css))).toBe(true);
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
    expect(newest).toContain('<nav class="post-nav" aria-label="Post navigation"><a class="post-nav-older" href="/first-post"><span class="post-nav-label">&lt;- previous</span>First post</a></nav>');
    expect(pageText(site, "/first-post")).toContain('<a class="post-nav-newer" href="/second-post"><span class="post-nav-label">next -&gt;</span>Second post</a>');
    expect(pageText(site, "/blog")).toContain('<p class="list-lead">2 entries, newest first</p>');
    expect(pageText(site, "/blog")).toContain('<nav class="pagination pagination-count-first" aria-label="Pages"><span class="pagination-count">page 1 / 2</span><span class="pagination-links"><a rel="next" href="/blog/page/2">older -&gt;</a></span></nav>');
    expect(pageText(site, "/work")).toContain('<p class="list-lead">1 project</p>');
    expect(pageText(site, "/tag/walking")).toContain('<p class="list-lead">2 posts</p>');
    expect(stylesheets(site).some((css) => /\.post-nav,[^{]*\{text-transform:lowercase\}/.test(css))).toBe(true);
  });
});
