// Minimal in the template format: what it draws beyond the TypeScript Minimal (the section
// description, the cover caption and the share buttons from MinimalPostShare*.dc.html), that the
// data each template receives matches the theme reference field for field, and that the generated
// files are up to date with the theme folder.

import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type SharingSettings } from "../src/db/settings";
import { SafeHtml } from "../src/lib/html";
import { SHARE_SCRIPT } from "../src/lib/share-script";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import type { AuthorProfile, HomeBlockData, PageContext, PublishedEntry, RelatedEntries, SearchShellData, SectionInfo, ListData, ThemeManifest } from "../src/render/types";
import { authorPageData, entryPageData, homeData, listPageData, notFoundData, searchPageData, tagPageData } from "../src/theme-format/data";
import { referenceText } from "../src/theme-format/reference";
import { templateSchema, type FieldSchema, type TemplateName } from "../src/theme-format/schema";
import { formsCss } from "../themes/shared/forms-style";
import { privacyCss } from "../themes/shared/privacy";
import { themeFor } from "../themes/index";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import reference from "../themes/minimal/REFERENCE.txt?raw";
import { paragraph, stored } from "./body";
import { GOLDEN_SITES } from "./theme-golden-sites";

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

const SHARING: SharingSettings = { enabled: true, placement: "both", buttons: ["copy", "x", "email", "native"], hiddenSections: [], pages: true };

function buildInput(sharing: SharingSettings = DEFAULT_SETTINGS.reading.sharing): BuildInput {
  const section = { layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: DEFAULT_SETTINGS.general,
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sharing,
        sections: [
          { ...section, type: "post", path: "/blog", name: "Blog", description: "Travel, making & the odd essay." },
          { ...section, type: "project", path: "/work", name: "Work", description: "Things I made." },
          { ...section, type: "post", path: "/notes", name: "Notes" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: DEFAULT_SETTINGS.appearance,
    },
    menus: { header: [], footer: [] },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/slow-mornings", section: "/blog", title: "Slow mornings", cover_media_id: "m1", author_id: "u1", fields_json: JSON.stringify({ coverCaption: "The kitchen <window> at seven." }) }),
      publication({ entryId: "p2", type: "post", path: "/no-caption", section: "/blog", title: "No caption", cover_media_id: "m1" }),
      publication({ entryId: "w1", type: "project", path: "/work/tool", section: "/work", title: "Tool", fields_json: JSON.stringify({ description: "A tool." }) }),
      publication({ entryId: "pg", type: "page", path: "/about", title: "About" }),
    ],
    media: { m1: { id: "m1", url: "/media/cover.jpg", alt: "A window", width: 1600, height: 900, variants: [], mime: "image/jpeg" } },
    authors: { u1: { name: "Sam Lee", bio: "Short bio.", website: "https://example.com", social: { github: "example" }, slug: "sam-lee", showBox: false, photoMediaId: "m1" } },
    redirects: [],
  };
}

/** The address of the hashed share script, when the site version holds one. */
const shareScriptPath = (site: Awaited<ReturnType<typeof renderSite>>): string | undefined =>
  [...site.files].find(([, file]) => (typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body)) === SHARE_SCRIPT)?.[0];

const pageOf = async (input: BuildInput, path: string) => String((await renderSite(input, async () => null)).files.get(path)?.body);

describe("What Minimal draws from the newer render data", () => {
  it("puts the section description under the section title", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(String(site.files.get("/blog")?.body)).toContain('<p class="list-subtitle">Travel, making &amp; the odd essay. 2 posts.</p>');
    expect(String(site.files.get("/work")?.body)).toContain('<p class="list-subtitle">Things I made.</p>');
    expect(String(site.files.get("/notes")?.body)).toContain('<p class="list-subtitle">0 posts</p>');
  });

  it("puts the cover caption under the cover, escaped", async () => {
    const input = buildInput();
    expect(await pageOf(input, "/slow-mornings")).toContain('<figcaption class="cover-caption">The kitchen &lt;window&gt; at seven.</figcaption></figure>');
    expect(await pageOf(input, "/no-caption")).not.toContain("cover-caption");
  });

  it("draws no share buttons and loads no share script while sharing is off", async () => {
    const site = await renderSite(buildInput(), async () => null);
    expect(String(site.files.get("/slow-mornings")?.body)).not.toContain('class="share"');
    expect(shareScriptPath(site)).toBeUndefined();
  });

  it("draws share buttons under the title and below the post, each block with its own label", async () => {
    const site = await renderSite(buildInput(SHARING), async () => null);
    const post = String(site.files.get("/slow-mornings")?.body);
    const head = post.slice(post.indexOf('<header class="col entry-head">'), post.indexOf("</header>", post.indexOf('<header class="col entry-head">')));
    const foot = post.slice(post.indexOf('<footer class="col post-foot">'));
    expect(head).toContain('<div class="share" data-share><span class="share-label" id="share-label-1">Share with</span><ul class="share-list" aria-labelledby="share-label-1">');
    expect(foot).toContain('id="share-label-2"');
    // Copy link and Share… wait for the share script; the network links are plain links that work without it.
    expect(post).toContain('<li class="share-item share-item-copy" hidden><button class="share-button share-copy" type="button" data-share-copy="https://example.com/slow-mornings">');
    expect(post).toContain('<li class="share-item share-item-native" hidden>');
    expect(post).toContain(`href="https://x.com/intent/tweet?`);
    expect(post).toContain('aria-label="Share on X" rel="noopener noreferrer"');
    // Below the post, the buttons follow the author and last-update row the spec asks for.
    expect(foot.indexOf('class="byline"')).toBeLessThan(foot.indexOf('class="share"'));
    expect(foot.indexOf('class="share"')).toBeGreaterThan(-1);

    const script = shareScriptPath(site);
    expect(script).toMatch(/^\/_kaku\/site\/[0-9a-f]{20}\.js$/);
    expect(post).toContain(`<script src="${script}" defer></script>`);
    expect(String(site.files.get("/blog")?.body)).not.toContain(String(script));
  });

  it("draws one share block on a page, below the text, when the buttons go at the end", async () => {
    const page = await pageOf(buildInput({ ...SHARING, placement: "end" }), "/about");
    expect(page.match(/class="share" data-share/g)).toHaveLength(1);
    expect(page).toContain('class="col page-share"');
  });
});

describe("Template data against the theme reference", () => {
  afterEach(() => vi.restoreAllMocks());

  /** Lists every place where data has a field the schema does not, or lacks a field it requires. */
  function mismatches(value: unknown, field: FieldSchema, path: string, found: string[]): void {
    const empty = value === null || value === undefined || value === "";
    if (empty) {
      if (!field.optional && field.type !== "text" && field.type !== "url" && field.type !== "html") found.push(`${path} is empty`);
      return;
    }
    if (field.type === "list") {
      if (!Array.isArray(value)) found.push(`${path} is not a list`);
      else value.forEach((item, index) => mismatches(item, field.item, `${path}.${index}`, found));
      return;
    }
    if (field.type === "object") {
      if (typeof value !== "object" || Array.isArray(value)) return void found.push(`${path} is not a group`);
      for (const key of Object.keys(value)) if (!(key in field.fields)) found.push(`${path}.${key} is not in the reference`);
      for (const [key, child] of Object.entries(field.fields)) mismatches((value as Record<string, unknown>)[key], child, `${path}.${key}`, found);
      return;
    }
    const kind = field.type === "html" ? value instanceof SafeHtml : field.type === "number" ? typeof value === "number" : field.type === "boolean" ? typeof value === "boolean" : typeof value === "string";
    if (!kind) found.push(`${path} is not ${field.type}`);
  }

  const check = (name: TemplateName, manifest: ThemeManifest, data: unknown): string[] => {
    const found: string[] = [];
    mismatches(data, templateSchema(name, manifest), name, found);
    return found;
  };

  it("hands every page of the sample sites exactly the fields the reference lists", async () => {
    const theme = await themeFor("minimal");
    const { manifest } = theme;
    const calls = { home: vi.spyOn(theme, "home"), entry: vi.spyOn(theme, "entry"), section: vi.spyOn(theme, "section"), tag: vi.spyOn(theme, "tag"), notFound: vi.spyOn(theme, "notFound"), author: vi.spyOn(theme, "author"), search: vi.spyOn(theme, "search") };
    for (const build of [...Object.values(GOLDEN_SITES), () => buildInput(SHARING)]) await renderSite(build(), async () => null);

    const found: string[] = [];
    for (const [context, blocks] of calls.home.mock.calls as [PageContext, HomeBlockData[]][]) found.push(...check("home", manifest, homeData(context, manifest, blocks)));
    for (const [context, entry, related] of calls.entry.mock.calls as [PageContext, PublishedEntry, RelatedEntries][]) found.push(...check("post", manifest, entryPageData(context, manifest, entry, related)));
    for (const [context, section, list] of calls.section.mock.calls as [PageContext, SectionInfo, ListData][]) found.push(...check("list", manifest, listPageData(context, manifest, section, list)));
    for (const [context, term, list] of calls.tag.mock.calls as [PageContext, Parameters<typeof tagPageData>[2], ListData][]) found.push(...check("tag", manifest, tagPageData(context, manifest, term, list)));
    for (const [context] of calls.notFound.mock.calls as [PageContext][]) found.push(...check("not-found", manifest, notFoundData(context, manifest)));
    for (const [context, author, list] of calls.author.mock.calls as [PageContext, AuthorProfile, ListData][]) found.push(...check("author", manifest, authorPageData(context, manifest, author, list)));
    for (const [context, page] of calls.search.mock.calls as [PageContext, SearchShellData][]) found.push(...check("search", manifest, searchPageData(context, manifest, page)));
    expect(calls.entry.mock.calls.length).toBeGreaterThan(10);
    expect(calls.author.mock.calls.length).toBeGreaterThan(0);
    expect(calls.search.mock.calls.length).toBeGreaterThan(0);
    expect([...new Set(found)].join("\n")).toBe("");
  });
});

describe("Generated files", () => {
  it("keeps REFERENCE.txt in step with the theme schema", () => {
    expect(reference).toBe(referenceText(BUNDLED_THEMES.minimal.manifest));
  });

  it("keeps the shared form and privacy styles inside Minimal's own stylesheet", () => {
    // A theme folder is self-contained, so Minimal carries a copy of the shared rules; this catches drift.
    expect(BUNDLED_THEMES.minimal.css).toContain(formsCss.trim());
    expect(BUNDLED_THEMES.minimal.css).toContain(privacyCss.trim());
  });
});
