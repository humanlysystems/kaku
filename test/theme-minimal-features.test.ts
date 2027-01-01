// Minimal draws the features every theme gets (docs/design/themes/README.md, "Features shown in
// Minimal"): the search button, box and page, author pages and the author box, tag counts, pinned
// posts on the home page, the contents list, loading frames around pictures, and the theme's own
// scripts. The shared photo files it carries stay copies of themes/shared/.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import { CONTENTS_SCRIPT, currentHeading } from "../src/lib/contents-script";
import { IMAGE_FRAMES_SCRIPT } from "../src/lib/image-frames-script";
import type { StoredProfile } from "../src/content/profiles";
import type { BuildInput, PublicationData } from "../src/render/input";
import { SEARCH_MARKER } from "../src/render/search";
import { renderSite, themeScriptNames } from "../src/render/site";
import { templateTheme } from "../src/theme-format/theme";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { themeFor } from "../themes/index";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import minimalPhotosCss from "../themes/minimal/assets/photos.css?raw";
import minimalStyle from "../themes/minimal/assets/style.css?raw";
import minimalPhotoViewer from "../themes/minimal/assets/scripts/photo-viewer.js?raw";
import { heading, paragraph, photo, stored } from "./body";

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

function buildInput(changes: { showBox?: boolean; search?: boolean } = {}): BuildInput {
  const section = { layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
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
        search: { ...DEFAULT_SETTINGS.reading.search, enabled: changes.search ?? true },
        home: [{ kind: "latest", section: "/blog", count: 5 }],
        sections: [{ ...section, type: "post", path: "/blog", name: "Writing" }],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: DEFAULT_SETTINGS.appearance,
    },
    menus: { header: [{ label: "Writing", url: "/blog", children: [] }], footer: [] },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/notebooks", section: "/blog", title: "A year of notebooks", tags: ["habits", "notebooks"], body_json: headings, cover_media_id: "cover", author_id: "u1", published_at: "2026-11-30T09:00:00.000Z" }),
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
const render = (input: BuildInput, loadAsset: (source: string) => Promise<Uint8Array | null> = async () => null) => renderSite(input, loadAsset);
const pageOf = async (input: BuildInput, path: string) => textOf((await render(input)).files.get(path)?.body ?? "");
/** The address of the site version's file holding exactly `text`. */
const fileWith = (site: Awaited<ReturnType<typeof render>>, text: string) => [...site.files].find(([, file]) => textOf(file.body) === text)?.[0];
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Minimal's search", () => {
  it("puts the search button and box in the header while search is on, and loads the search script", async () => {
    const page = await pageOf(buildInput(), "/");
    const header = page.slice(page.indexOf('<header class="site-header">'), page.indexOf("</header>"));
    expect(header).toContain('<a class="search-toggle" href="/search" aria-label="Search" aria-controls="site-search" data-search-toggle>');
    expect(header).toContain('<search class="search-box" id="site-search"');
    expect(page).toMatch(/<script src="\/_kaku\/site\/[0-9a-f]{20}\.js" defer><\/script>/);
    expect(await pageOf(buildInput({ search: false }), "/")).not.toContain("search-toggle");
  });

  it("draws /search with search.html: the title, Kaku's results, recent posts and every tag with its count", async () => {
    const main = mainOf(await pageOf(buildInput(), "/search"));
    expect(main).toContain(`<div class="search-head"><h1 class="list-title">Search</h1>${SEARCH_MARKER}</div>`);
    expect(main).toContain('<h2 class="label" id="search-recent">Recent writing</h2>');
    // Newest first, without the pinned post jumping the queue.
    expect(main.indexOf("/mornings")).toBeLessThan(main.indexOf("/notebooks"));
    expect(main).toContain('<a class="more-link" href="/blog">All writing →</a>');
    expect(main).toContain('<li><a href="/tag/habits">habits</a> <span class="tag-count" aria-hidden="true">2</span><span class="visually-hidden">2 posts</span></li>');
    expect(main).not.toContain("entry-title");
  });
});

describe("A template theme without search.html or author.html", () => {
  /** Draws with Minimal's files minus search.html and author.html, the way an uploaded theme may come. */
  async function withoutSearchAndAuthor<T>(run: () => Promise<T>): Promise<T> {
    const { search: _search, author: _author, ...templates } = BUNDLED_THEMES.minimal.templates;
    const minimal = await themeFor("minimal");
    const bundled = { ...minimal };
    delete minimal.author;
    Object.assign(minimal, templateTheme({ ...BUNDLED_THEMES.minimal, templates }));
    try {
      return await run();
    } finally {
      Object.assign(minimal, bundled);
    }
  }

  it("draws /search with list.html, with Kaku's results where the list's pages go, not with page.html", async () => {
    const main = await withoutSearchAndAuthor(async () => mainOf(await pageOf(buildInput(), "/search")));
    expect(main).toContain('<div class="list-head"><h1 class="list-title">Search</h1>');
    expect(main).toMatch(new RegExp(`<div class="year-list"></div>\\s*${SEARCH_MARKER}\\s*</div>`));
    expect(main).not.toContain("entry-title");
  });

  it("draws an author page with list.html, titled with the author's name", async () => {
    const main = await withoutSearchAndAuthor(async () => mainOf(await pageOf(buildInput(), "/author/sam-lee")));
    expect(main).toContain('<div class="list-head"><h1 class="list-title">Sam Lee</h1><p class="list-subtitle">I write about &lt;small&gt; tools. 2 posts.</p></div>');
    expect(main).toContain('<a href="/mornings">Slow mornings</a>');
  });
});

describe("Minimal's author pages and author box", () => {
  it("draws the author page with author.html: photo, bio, links and the post count", async () => {
    const main = mainOf(await pageOf(buildInput(), "/author/sam-lee"));
    expect(main).toContain('<span class="shot author-photo"><img src="/media/face.jpg" alt="Sam Lee" width="400" height="400" fetchpriority="high" decoding="async"></span>');
    expect(main).toContain('<h1 class="list-title">Sam Lee</h1><p class="author-bio">I write about &lt;small&gt; tools.</p>');
    expect(main).toContain('<ul class="author-links" aria-label="Sam Lee elsewhere"><li><a href="https://www.samlee.example/" rel="me noopener">samlee.example</a></li><li><a href="https://github.com/samlee" rel="me noopener">GitHub</a></li></ul>');
    expect(main).toContain('<h2 class="list-subtitle" id="author-posts-title">2 posts</h2>');
  });

  it("links the byline to the author page and draws the author box when the author shows it", async () => {
    const post = await pageOf(buildInput(), "/mornings");
    expect(post).toContain('<p class="post-meta">By <a class="post-author" href="/author/sam-lee">Sam Lee</a> · <time');
    // The spec asks every post to name its author and last update in the text, so the row stays.
    expect(post).toContain('<p class="byline">By <a href="/author/sam-lee">Sam Lee</a> · Updated <time');
    expect(post).toContain('<aside class="author-box" aria-label="About the author"><span class="shot author-box-photo">');
    // The box sits after the tags and before the older and newer links, as in MinimalPostAuthorBox.
    expect(post.indexOf('class="tags"')).toBeLessThan(post.indexOf('class="author-box"'));
    expect(post.indexOf('class="author-box"')).toBeLessThan(post.indexOf('class="post-nav"'));
  });

  it("leaves the box and the name above the title out when the author turns the box off", async () => {
    const post = await pageOf(buildInput({ showBox: false }), "/mornings");
    expect(post).not.toContain("author-box");
    expect(post).not.toContain("post-author");
    expect(post).toContain('<p class="byline">By <a href="/author/sam-lee">Sam Lee</a> · Updated');
  });
});

describe("Minimal's counts and pinned posts", () => {
  it("puts the tag's count in its title and lists every tag with its count, the current one marked", async () => {
    const main = mainOf(await pageOf(buildInput(), "/tag/habits"));
    expect(main).toContain('<h1 class="list-title">Tagged “habits” <span class="list-count">2 posts</span></h1></div>');
    expect(main).toContain('<h2 class="label" id="all-tags">All tags</h2><ul class="tag-count-list"><li><a href="/tag/habits" aria-current="page">habits</a>');
    expect(main).toContain('<li><a href="/tag/notebooks">notebooks</a> <span class="tag-count" aria-hidden="true">1</span><span class="visually-hidden">1 post</span></li>');
  });

  it("lists pinned posts first on the home page under a hidden heading, and leaves them out of the years", async () => {
    const main = mainOf(await pageOf(buildInput(), "/"));
    expect(main).toContain('<h3 class="visually-hidden">Pinned</h3>');
    expect(main).toContain('<span class="pinned-title"><a href="/coast">The coast path</a><time datetime="2025-10-12T09:00:00.000Z">');
    expect(main).not.toContain('<h3 class="year">2025</h3>');
    expect(main.indexOf("Pinned</h3>")).toBeLessThan(main.indexOf('<h3 class="year">2026</h3>'));
  });

  it("draws a section list by year the same way: the pinned group first, then the years without it", async () => {
    const main = mainOf(await pageOf(buildInput(), "/blog"));
    expect(main).toContain('<div class="year-list"><div class="year-group"><h2 class="visually-hidden">Pinned</h2><ol class="dated-list"><li class="dated-row pinned-row"><span class="pinned-cell"><span class="pinned-badge">');
    expect(main).toContain('<span class="pinned-title"><a href="/coast">The coast path</a><time datetime="2025-10-12T09:00:00.000Z">');
    expect(main).not.toContain('<h2 class="year">2025</h2>');
    expect(main.indexOf("Pinned</h2>")).toBeLessThan(main.indexOf('<h2 class="year">2026</h2>'));
    expect(main.match(/href="\/coast"/g)).toHaveLength(1);
  });

  it("draws a photo post as a photo row on tag pages, author pages and in the pinned group, as the lists by year do", async () => {
    const input = buildInput();
    const photoPost = publication({ entryId: "p4", type: "post", path: "/harbour", section: "/blog", title: "Harbour", tags: ["habits"], author_id: "u1", pinned: 1, body_json: stored(photo("/media/cover.jpg", "A window")), fields_json: JSON.stringify({ format: "photo" }), published_at: "2026-12-20T09:00:00.000Z" });
    input.entries = [...input.entries, photoPost];
    const site = await render(input);
    const row = '<a class="photo-row" href="/harbour" aria-label="Harbour, photo post, 1 photo">';
    for (const path of ["/tag/habits", "/author/sam-lee", "/blog", "/"]) {
      const main = mainOf(textOf(site.files.get(path)!.body));
      expect(main, path).toContain(row);
      expect(main, path).not.toContain('<a href="/harbour">Harbour</a>');
    }
    expect(mainOf(textOf(site.files.get("/")!.body))).toContain(`<span class="pinned-title">${row}`);
  });

  it("keeps pinned posts first with the Pinned badge in the cards and masonry layouts", async () => {
    for (const layout of ["cards", "masonry"]) {
      const input = buildInput();
      input.settings.reading.sections = input.settings.reading.sections.map((section) => ({ ...section, layout }));
      const main = mainOf(await pageOf(input, "/blog"));
      const firstItem = main.slice(main.indexOf("<li>"), main.indexOf("</li>"));
      expect(firstItem).toContain('href="/coast"');
      expect(firstItem).toContain('<span class="pinned-badge"><svg aria-hidden="true"');
      expect(main.match(/class="pinned-badge"/g)).toHaveLength(1);
      expect(main).not.toContain("Pinned</h2>");
    }
  });
});

describe("Minimal's contents list", () => {
  it("draws the list beside the text of a post with enough headings and loads the contents script", async () => {
    const site = await render(buildInput());
    const post = textOf(site.files.get("/notebooks")!.body);
    expect(post).toContain('<div class="col post-body"><nav class="contents" aria-labelledby="contents-title"><details class="contents-box" open><summary class="contents-summary"><h2 class="contents-title" id="contents-title">Contents</h2><span class="contents-count">3 sections');
    expect(post).toContain('<ol class="contents-list"><li><a href="#choosing-the-notebook">Choosing the notebook</a></li>');
    expect(post).toContain(`<script src="${fileWith(site, CONTENTS_SCRIPT)}" defer></script>`);
    const plain = textOf(site.files.get("/mornings")!.body);
    expect(plain).not.toContain('class="contents"');
    expect(plain).not.toContain(String(fileWith(site, CONTENTS_SCRIPT)));
  });

  it("marks the last heading the reader has scrolled past", () => {
    expect(currentHeading([400, 900], 120)).toBe(-1);
    expect(currentHeading([100, 900], 120)).toBe(0);
    expect(currentHeading([-800, -300, 80], 120)).toBe(2);
  });
});

describe("Minimal's pictures and scripts", () => {
  it("puts covers and photos in the text in loading frames and runs the image-frames script in <head>", async () => {
    const site = await render(buildInput());
    const post = textOf(site.files.get("/notebooks")!.body);
    expect(post).toContain('<figure class="cover cover-full"><span class="shot"><img src="/media/cover.jpg"');
    expect(post).toContain('<p class="photo-block"><span class="shot"><img src="/media/cover.jpg"');
    const frames = fileWith(site, IMAGE_FRAMES_SCRIPT);
    expect(post.slice(0, post.indexOf("</head>"))).toContain(`<script src="${frames}"></script>`);
    expect(textOf(site.files.get("/blog")!.body)).not.toContain(String(frames));
  });

  it("copies the theme's scripts into the site version and loads them on every page with defer", async () => {
    const viewer = new TextEncoder().encode(minimalPhotoViewer);
    const site = await render(buildInput(), async (source) => (source === "/_kaku/themes/minimal/scripts/photo-viewer.js" ? viewer : null));
    const script = fileWith(site, minimalPhotoViewer);
    expect(script).toMatch(/^\/_kaku\/site\/[0-9a-f]{20}\.js$/);
    for (const path of ["/", "/mornings", "/blog", "/search"]) expect(textOf(site.files.get(path)!.body)).toContain(`<script src="${script}" defer></script>`);
    expect(textOf(site.notFound.body)).toContain(`<script src="${script}" defer></script>`);
  });

  it("keeps an uploaded theme's scripts off until the owner turns them on", () => {
    expect(themeScriptNames({ scripts: ["scripts/a.js"] }, false)).toEqual(["scripts/a.js"]);
    expect(themeScriptNames({ scripts: ["scripts/a.js"], uploaded: true }, false)).toEqual([]);
    expect(themeScriptNames({ scripts: ["scripts/a.js"], uploaded: true }, true)).toEqual(["scripts/a.js"]);
  });

  it("serves Minimal's files from /_kaku/themes/minimal/ and lists the photo viewer as its script", () => {
    expect(BUNDLED_THEMES.minimal.scripts).toEqual(["scripts/photo-viewer.js"]);
    expect(BUNDLED_THEMES.minimal.assets["scripts/photo-viewer.js"]?.source).toBe("/_kaku/themes/minimal/scripts/photo-viewer.js");
    expect(BUNDLED_THEMES.minimal.assets["fonts/ibm-plex-sans-latin-400-normal.woff2"]?.source).toBe("/_kaku/themes/minimal/fonts/ibm-plex-sans-latin-400-normal.woff2");
  });

  it("keeps Minimal's copies of the shared photo files in step with themes/shared", () => {
    // A theme folder is self-contained, so Minimal carries copies; this catches drift.
    expect(minimalPhotosCss).toBe(sharedPhotosCss);
    expect(minimalPhotoViewer).toBe(sharedPhotoViewer);
    expect(sharedPhotosCss).toContain(".kaku-viewer-frame");
    expect(BUNDLED_THEMES.minimal.css).toContain(sharedPhotosCss.trim());
  });

  it("lets photo-post photos keep their own shape, a portrait one centred at 560px (MinimalPhotoPost)", () => {
    expect(minimalStyle).toContain(".photo-post-photos .gallery .gallery-item .shot { flex: none; aspect-ratio: auto; }");
    expect(minimalStyle).toContain(".photo-post-photos .gallery .gallery-item .shot img { height: auto; object-fit: fill; }");
    expect(minimalStyle).toContain(".photo-post-photos .photo-tall { width: min(100%, 560px); margin-inline: auto; }");
  });

  it("keeps the author page's date column on a phone while other long lists stack (MinimalAuthorPhone)", () => {
    const phone = minimalStyle.slice(minimalStyle.indexOf("@media (max-width: 560px)"));
    expect(phone).toContain(".dated-list-long .dated-row { grid-template-columns: minmax(0, 1fr); gap: 0; }");
    expect(phone).toContain(".author-posts .dated-list-long .dated-row { grid-template-columns: 100px minmax(0, 1fr); gap: 16px; }");
  });
});
