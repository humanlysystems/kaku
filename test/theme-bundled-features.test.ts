// Night, Iki, Ma and Satori draw the features every theme gets, each in its own markup: the search
// button, box and page, author pages and the author box, share buttons, the contents list, tag
// counts, pinned posts, section descriptions, cover captions and loading frames around pictures.
// Each also draws the golden sample sites with one <h1> a page, frames around content pictures and
// no font or script from another site.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, THEME_NAMES, type ThemeName } from "../src/db/settings";
import type { StoredProfile } from "../src/content/profiles";
import type { BuildInput, PublicationData } from "../src/render/input";
import { SEARCH_MARKER } from "../src/render/search";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { heading, paragraph, photo, stored } from "./body";
import { themedGoldenSites } from "./theme-golden-sites";

const THEMES: ThemeName[] = ["night", "iki", "ma", "satori"];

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

const PROFILE: StoredProfile = { name: "Sam Lee", bio: "I write about <small> tools.", website: "https://www.samlee.example/", social: { github: "samlee" }, slug: "sam-lee", showBox: true, photoMediaId: "face" };

function buildInput(theme: ThemeName, changes: { showBox?: boolean } = {}): BuildInput {
  const section = { layout: "", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const headings = stored(paragraph("Opening."), heading("Choosing the notebook"), paragraph("A."), heading("What goes on a page"), paragraph("B."), heading("The weekly review"), paragraph("C."), photo("/media/cover.jpg", "A window"));
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: DEFAULT_SETTINGS.general,
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sharing: { ...DEFAULT_SETTINGS.reading.sharing, enabled: true, placement: "both" },
        home: [{ kind: "latest", section: "/blog", count: 5 }],
        sections: [{ ...section, type: "post", path: "/blog", name: "Writing", description: "Notes on habits and tools." }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme },
    },
    menus: { header: [{ label: "Writing", url: "/blog", children: [] }], footer: [] },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/notebooks", section: "/blog", title: "A year of notebooks", tags: ["habits", "notebooks"], body_json: headings, cover_media_id: "cover", fields_json: JSON.stringify({ coverCaption: "The desk by the window" }), author_id: "u1", published_at: "2026-11-30T09:00:00.000Z" }),
      publication({ entryId: "p2", type: "post", path: "/mornings", section: "/blog", title: "Slow mornings", tags: ["habits"], author_id: "u1", published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "p3", type: "post", path: "/coast", section: "/blog", title: "The coast path", pinned: 1, published_at: "2025-10-12T09:00:00.000Z" }),
    ],
    media: {
      cover: { id: "cover", url: "/media/cover.jpg", alt: "A window", width: 1600, height: 900, variants: [], mime: "image/jpeg" },
      face: { id: "face", url: "/media/face.jpg", alt: "", width: 400, height: 400, variants: [], mime: "image/jpeg" },
    },
    authors: { u1: { ...PROFILE, showBox: changes.showBox ?? true } },
    redirects: [],
  };
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pagesOf = async (input: BuildInput): Promise<Map<string, string>> => {
  const site = await renderSite(input, async () => null);
  const pages = new Map<string, string>();
  for (const [path, file] of site.files) if (file.contentType.startsWith("text/html")) pages.set(path, textOf(file.body));
  pages.set("/404", textOf(site.notFound.body));
  return pages;
};
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

/** The <img> tags in `main` that sit neither in a loading frame nor in a small project icon. */
function unframedPictures(main: string): string[] {
  const unframed: string[] = [];
  for (const match of main.matchAll(/<img [^>]*>/g)) {
    // The frame is the picture's parent: the last opening tag before it.
    const parent = [...main.slice(Math.max(0, (match.index ?? 0) - 400), match.index).matchAll(/<[a-z]+ [^>]*>/g)].at(-1)?.[0] ?? "";
    if (!/class="[^"]*\b(shot|project-icon)\b/.test(parent)) unframed.push(match[0]);
  }
  return unframed;
}

it.each(THEME_NAMES)("%s links each footer credit in a new tab and respects the site switch", async (theme) => {
  const site = themedGoldenSites(theme).plain!();
  const appearance = site.settings.appearance;
  for (const showCredit of [true, false]) {
    site.settings.appearance = { ...appearance, showCredit, footerText: "My own footer" };
    const home = (await pagesOf(site)).get("/")!;
    expect(home).toContain("My own footer");
    const count = showCredit ? (theme === "corridor" ? 2 : 1) : 0;
    expect(home.match(/built with kaku/gi) ?? []).toHaveLength(count);
    expect(home.match(/<a href="https:\/\/getkaku\.org\/" target="_blank" rel="noopener noreferrer"><u>built with kaku<\/u><\/a>/gi) ?? []).toHaveLength(count);
  }
});

describe.each(THEMES)("%s", (theme) => {
  it("draws the golden sample sites with one h1 a page, framed pictures and no outside fonts or scripts", async () => {
    for (const build of Object.values(themedGoldenSites(theme))) {
      for (const [path, page] of await pagesOf(build())) {
        expect(page.match(/<h1[\s>]/g)?.length, `${theme} ${path}`).toBe(1);
        expect(unframedPictures(mainOf(page)), `${theme} ${path}`).toEqual([]);
        expect(page).not.toMatch(/fonts\.(googleapis|gstatic)\.com|@import/);
        // Kaku's own files and the bot check of its forms are the only scripts a page loads.
        for (const [, src] of page.matchAll(/<script src="([^"]+)"/g)) expect(src, `${theme} ${path}`).toMatch(/^(\/_kaku\/site\/[0-9a-f]{20}\.js|https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js)$/);
      }
    }
  });

  it("puts the search button in the header and draws /search with its own template", async () => {
    const pages = await pagesOf(buildInput(theme));
    const home = pages.get("/")!;
    expect(home.slice(0, home.indexOf("<main"))).toContain('<a class="search-toggle" href="/search"');
    const search = mainOf(pages.get("/search")!);
    expect(search).toMatch(/class="[^"]*\bsearch-page\b/);
    expect(search).toMatch(new RegExp(`<h1 class="[a-z-]+">Search</h1>${SEARCH_MARKER}`));
    expect(search).toContain('id="search-recent">Recent writing</h2>');
    expect(search).toContain('<li><a href="/tag/habits">habits</a> <span class="tag-count" aria-hidden="true">2</span><span class="visually-hidden">2 posts</span></li>');
  });

  it("draws the author page and links the byline to it, with the author box when the author shows it", async () => {
    const pages = await pagesOf(buildInput(theme));
    const author = mainOf(pages.get("/author/sam-lee")!);
    expect(author).toContain('<span class="shot author-photo"><img src="/media/face.jpg" alt="Sam Lee"');
    expect(author).toMatch(/<h1 class="[a-z-]+">Sam Lee<\/h1><p class="author-bio">I write about &lt;small&gt; tools\.<\/p>/);
    expect(author).toContain('<li><a href="https://github.com/samlee" rel="me noopener">GitHub</a></li>');
    expect(author).toContain("/mornings");
    const post = pages.get("/mornings")!;
    expect(post).toContain('<a class="post-author" href="/author/sam-lee">Sam Lee</a>');
    expect(post).toContain('<aside class="author-box" aria-label="About the author"><span class="shot author-box-photo">');
    expect((await pagesOf(buildInput(theme, { showBox: false }))).get("/mornings")).not.toContain("author-box");
  });

  it("draws share buttons under the title and at the end, the contents list and the cover caption", async () => {
    const post = mainOf((await pagesOf(buildInput(theme))).get("/notebooks")!);
    expect(post.match(/<div class="share" data-share>/g)).toHaveLength(2);
    expect(post).toContain('<nav class="contents" aria-labelledby="contents-title">');
    expect(post).toContain('<ol class="contents-list"><li><a href="#choosing-the-notebook">Choosing the notebook</a></li>');
    // Night sets the caption of its full-width hero under the hero, the others in the cover's figure.
    expect(post).toMatch(/<(figcaption|p) class="cover-caption[^"]*">The desk by the window<\/(figcaption|p)>/);
  });

  it("shows the section's description, every tag with its count and the pinned mark", async () => {
    const pages = await pagesOf(buildInput(theme));
    expect(mainOf(pages.get("/blog")!)).toContain(">Notes on habits and tools.</p>");
    expect(mainOf(pages.get("/tag/habits")!)).toContain('<ul class="tag-count-list"><li><a href="/tag/habits" aria-current="page">habits</a>');
    const home = mainOf(pages.get("/")!);
    // The one pinned mark belongs to the pinned post: no link to another post stands between them.
    expect(home.match(/class="pinned-badge"/g)).toHaveLength(1);
    const [from, to] = [home.indexOf("pinned-badge"), home.indexOf("The coast path")].sort((x, y) => x - y);
    expect(home.slice(from, to)).not.toMatch(/href="\/(mornings|notebooks)"/);
  });

  it("carries the shared photo rules and the full-screen viewer", () => {
    expect(BUNDLED_THEMES[theme].scripts).toEqual(["scripts/photo-viewer.js"]);
    expect(BUNDLED_THEMES[theme].css).toContain(".gallery-grid .shot");
    expect(BUNDLED_THEMES[theme].css).toContain(".search-toggle{");
  });
});

describe("the contents list", () => {
  const linksOf = (page: string) => [...page.matchAll(/<ol class="contents-list">(.*?)<\/ol>/gs)].map(([, list]) => [...list!.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id));

  it.each(Object.keys(BUNDLED_THEMES) as ThemeName[])("is one working list of the headings in %s, and is gone when turned off or below three", async (theme) => {
    const input = buildInput(theme);
    const post = input.entries[0]!;
    const twice = stored(heading("Notes"), paragraph("A."), heading("Notes"), paragraph("B."), heading("The end"), paragraph("C."));
    input.entries.push(
      { ...post, entryId: "twice", publicationId: "pub-twice", path: "/twice", body_json: twice },
      { ...post, entryId: "off", publicationId: "pub-off", path: "/off", fields_json: JSON.stringify({ contents: false }) },
      { ...post, entryId: "short", publicationId: "pub-short", path: "/short", body_json: stored(heading("One"), paragraph("A."), heading("Two"), paragraph("B.")) },
    );
    const pages = await pagesOf(input);
    for (const path of ["/notebooks", "/twice"]) {
      const page = pages.get(path)!;
      const [links = [], ...more] = linksOf(page);
      expect([links.length, new Set(links).size, more], path).toEqual([3, 3, []]);
      for (const id of links) expect(page.split(`id="${id}"`), `${path}#${id}`).toHaveLength(2);
    }
    for (const path of ["/off", "/short"]) expect(linksOf(pages.get(path)!), path).toEqual([]);
  });
});
