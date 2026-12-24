// Renders a small site with the Ma theme and checks the pages it draws: every page type, one h1 each,
// nothing the public CSP would block, the phone menu, the layouts and the CSS-only fade-in.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite, type RenderedSite } from "../src/render/site";
import { themeFormChecks } from "./theme-forms";
import { heading, paragraph, photo, stored } from "./body";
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

function buildInput(appearance: Partial<BuildInput["settings"]["appearance"]> = {}, layout = "offset-grid", layoutOptions: Record<string, string | number> = {}): BuildInput {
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
          { path: "/work", name: "Projects", type: "project", layout: "offset-grid", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: "/work" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "ma", ...appearance },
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

describe("Ma theme", () => {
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

  it("opens the home page with the intro and the numbered projects", async () => {
    const site = await renderSite(buildInput(), async () => null);
    const home = pageText(site, "/");
    expect(home).toContain('<h1 class="intro-title">Notes</h1>');
    expect(home).toContain('<ol class="features">');
    expect(home).toContain("01 \u2014 Making now");
  });

  it("draws each layout and falls back to the offset grid", async () => {
    const layoutOf = async (layout: string) => pageText(await renderSite(buildInput({}, layout), async () => null), "/blog");
    expect(await layoutOf("offset-grid")).toContain('class="offset-grid"');
    expect(await layoutOf("alternating")).toContain('class="features"');
    expect(await layoutOf("journal-list")).toContain('class="journal"');
    expect(await layoutOf("year-list")).toContain('class="offset-grid"');
  });

  it("fades photos in with a scroll timeline only when motion is allowed", async () => {
    const css = themeCss(await renderSite(buildInput(), async () => null));
    expect(css).toMatch(/@media \(prefers-reduced-motion:no-preference\)\{\s*@supports \(animation-timeline:view\(\)\)\{[^}]*animation-timeline:view\(\)/);
    expect(css.indexOf("animation-timeline")).toBeGreaterThan(css.indexOf("prefers-reduced-motion:no-preference"));
  });

  it("links the neighbouring projects in order and counts a tag archive", async () => {
    const input = buildInput();
    const second = publication({ entryId: "pr2", type: "project", path: "/b-project", title: "B project", menu_order: 1, fields_json: JSON.stringify({ ownPage: true }) });
    const site = await renderSite({ ...input, entries: [...input.entries, second] }, async () => null);
    expect(pageText(site, "/a-project")).toContain('<nav class="project-nav" aria-label="Projects"><a class="project-nav-after" href="/b-project">B project<span aria-hidden="true"> →</span></a></nav>');
    expect(pageText(site, "/b-project")).toContain('<a class="project-nav-before" href="/a-project"><span aria-hidden="true">← </span>A project</a>');
    // A project with no neighbours keeps the link back to its list.
    const alone = pageText(await renderSite(input, async () => null), "/a-project");
    expect(alone).toContain('<nav class="entry-nav" aria-label="Projects"><a class="entry-nav-all" href="/work">All projects</a></nav>');
    expect(pageText(site, "/tag/walking")).toContain('<p class="list-note">2 posts</p>');
    expect(pageText(site, "/tag/notes")).toContain('<p class="list-note">1 post</p>');
  });

  it("ends a post with the earlier post and the way back to its list", async () => {
    const post = pageText(await renderSite(buildInput(), async () => null), "/second-post");
    expect(post).toContain('<nav class="entry-nav" aria-label="Writing"><a class="entry-nav-earlier" href="/first-post">First post</a><a class="entry-nav-all" href="/blog">All writing</a></nav>');
  });

  it("numbers a project by its place in the list and names its status", async () => {
    const project = pageText(await renderSite(buildInput(), async () => null), "/a-project");
    expect(project).toContain("01 \u2014 Making now · 2026");
    expect(project).toContain("<dt>Status</dt><dd>Active</dd>");
  });

  it("puts the page count before the links in a section and shows short dates in the journal", async () => {
    const list = pageText(await renderSite(buildInput({}, "journal-list"), async () => null), "/blog");
    const pager = /<nav class="pagination[\s\S]*?<\/nav>/.exec(list)?.[0] ?? "";
    expect(pager).toContain("pagination-count-first");
    expect(pager.indexOf("Page 1 of 2")).toBeLessThan(pager.indexOf("Older"));
    expect(list).toContain(">18 Dec 2026</time>");
  });

  it("sets a tall photo beside the paragraph before it in a project, not in a post", async () => {
    const body = stored(paragraph("A chair for a small room."), photo("/media/tall.jpg", "A chair"));
    const input = buildInput();
    expect(pageText(await renderSite(withBody(input, "pr", body), async () => null), "/a-project")).toMatch(/<div class="beside"><p>A chair for a small room\.<\/p><(p|figure) class="photo-block photo-tall">/);
    expect(pageText(await renderSite(withBody(input, "p1", body), async () => null), "/first-post")).not.toContain('class="beside"');
  });
});

checkThemeNotes("ma", { list: '<div class="listing notes-page">', note: '<article class="post-article note-entry">', home: '<section class="block home-notes"' });
