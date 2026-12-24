// Sample sites for the Minimal golden test: between them they reach every page kind, every layout,
// both menu placements Minimal draws differently, the forms, the support button, the privacy policy,
// the cookie notice and the date formats. test/golden/minimal-*.json holds what the TypeScript
// Minimal drew for each one before it moved to the template format; test/theme-golden.test.ts
// checks that the templates draw the same.

import { DEFAULT_SETTINGS, type ThemeName } from "../src/db/settings";
import type { BuildInput, PublicationData, StoredComment } from "../src/render/input";
import { heading, paragraph, photo, quote, stored } from "./body";

type Publication = BuildInput["entries"][number];

const publication = (overrides: Partial<PublicationData> & Pick<PublicationData, "entryId" | "type" | "path" | "title">): Publication => ({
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
  author: "",
  published_at: "2026-03-01T09:00:00.000Z",
  updated_at: "2026-03-02T09:00:00.000Z",
  ...overrides,
});

const comment = (id: string, entryId: string, overrides: Partial<StoredComment> = {}): StoredComment => ({ id, entryId, parentId: null, name: `Visitor ${id}`, body: `Comment ${id} text.`, byUser: false, createdAt: "2026-12-19T10:00:00.000Z", deleted: false, ...overrides });

const MEDIA: BuildInput["media"] = {
  wide: { id: "wide", url: "/media/wide.jpg", alt: "A wide photo", width: 1600, height: 900, variants: [800, 1600], mime: "image/jpeg" },
  tall: { id: "tall", url: "/media/tall.jpg", alt: "A tall photo", width: 900, height: 1400, variants: [], mime: "image/jpeg" },
  sizeless: { id: "sizeless", url: "/media/sizeless.png", alt: "", width: null, height: null, variants: [], mime: "image/png" },
  icon: { id: "icon", url: "/media/icon.png", alt: "Site icon", width: 64, height: 64, variants: [], mime: "image/png" },
};

const project = (fields: Record<string, unknown>) => JSON.stringify(fields);

function fullSite(): BuildInput {
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Example Site", ownerName: "Alex Example", tagline: "Notes & projects", intro: "First paragraph.\n\nSecond <paragraph>.", contactEmail: "hello@example.com", social: { github: "example", mastodon: "@alex@example.social" } },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        sections: [
          { path: "/blog", name: "Writing", type: "post", layout: "year-list", layoutOptions: {}, perPage: 2, showCovers: true, showExcerpts: true, showDates: true },
          { path: "/work", name: "Field Projects", type: "project", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true },
          { path: "/photos", name: "Photos", type: "post", layout: "cards", layoutOptions: { columns: 3 }, perPage: 2, showCovers: true, showExcerpts: true, showDates: true },
          { path: "/pairs", name: "Pairs", type: "post", layout: "cards", layoutOptions: { columns: 2 }, perPage: null, showCovers: false, showExcerpts: false, showDates: false },
          { path: "/wall", name: "AI Wall", type: "post", layout: "masonry", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: false },
          { path: "/quiet", name: "Quiet", type: "project", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: false, showExcerpts: false, showDates: true },
        ],
        home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: "/work" }, { kind: "page", entryId: "about" }],
        comments: { ...DEFAULT_SETTINGS.reading.comments, closeAfterDays: 30 },
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "minimal", showSocial: true },
      email: { contactForm: true },
      integrations: { support: { provider: "kofi", url: "https://ko-fi.com/example", buttonText: "Support me", placement: "end-of-post" }, newsletter: true, checks: { comments: { akismet: true, ai: false }, messages: { akismet: false, ai: true } } },
      privacy: { policy: true, ownText: "Our own words.", cookieNotice: true, cookieText: "We use one cookie.", updatedAt: "2026-12-20T10:00:00.000Z" },
    },
    menus: {
      header: [
        { label: "Writing", url: "/blog", children: [] },
        { label: "More", url: "/about", children: [{ label: "Field Projects", url: "/work", children: [] }, { label: "Bad", url: "javascript:alert(1)", children: [] }] },
        { label: "Photos", url: "/photos", children: [] },
      ],
      footer: [
        { label: "About", url: "/about", children: [] },
        { label: "Contact", url: "/contact", children: [] },
      ],
    },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/first-post", section: "/blog", title: "First post", excerpt: "The short answer.", tags: ["walking", "notes"], cover_media_id: "wide", published_at: "2025-06-09T09:00:00.000Z", author: "Guest Writer" }),
      publication({ entryId: "p2", type: "post", path: "/second-post", section: "/blog", title: "Second <post>", subtitle: "Its subtitle", tags: ["walking"], cover_media_id: "tall", fields_json: JSON.stringify({ cover: "inline" }), published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "p3", type: "post", path: "/third-post", section: "/blog", title: "Third post", cover_media_id: "wide", fields_json: JSON.stringify({ cover: "none" }), published_at: "2026-11-02T09:00:00.000Z" }),
      publication({ entryId: "ph1", type: "post", path: "/photo-one", section: "/photos", title: "Photo one", excerpt: "A card excerpt.", cover_media_id: "wide", published_at: "2026-10-01T09:00:00.000Z" }),
      publication({ entryId: "ph2", type: "post", path: "/photo-two", section: "/photos", title: "Photo two", published_at: "2026-09-01T09:00:00.000Z" }),
      publication({ entryId: "ph3", type: "post", path: "/photo-three", section: "/photos", title: "Photo three", cover_media_id: "sizeless", published_at: "2026-08-01T09:00:00.000Z" }),
      publication({ entryId: "pa1", type: "post", path: "/pair-one", section: "/pairs", title: "Pair one", excerpt: "Hidden excerpt.", cover_media_id: "wide", published_at: "2026-07-01T09:00:00.000Z" }),
      publication({ entryId: "w1", type: "post", path: "/wall-one", section: "/wall", title: "Wall one", excerpt: "On the wall.", cover_media_id: "tall", published_at: "2026-06-01T09:00:00.000Z" }),
      publication({ entryId: "w2", type: "post", path: "/wall-two", section: "/wall", title: "Wall two", published_at: "2026-05-01T09:00:00.000Z" }),
      publication({ entryId: "about", type: "page", path: "/about", title: "About", subtitle: "Who writes here", cover_media_id: "tall", fields_json: JSON.stringify({ width: "wide" }), body_json: stored(paragraph("About text."), photo("/media/wide.jpg", "Inline photo", "A caption")) }),
      publication({ entryId: "plain", type: "page", path: "/colophon", title: "Colophon", fields_json: JSON.stringify({ width: "full" }) }),
      publication({ entryId: "ct", type: "page", path: "/contact", title: "Contact", subtitle: "Write to me", body_json: stored(paragraph("Say hello.")) }),
      publication({ entryId: "pr1", type: "project", path: "/a-project", section: "/work", title: "A project", cover_media_id: "icon", menu_order: 1, fields_json: project({ line: "One line about it.", group: "Making now", status: "active", links: [{ label: "Source", url: "https://example.com/src" }, { label: "Bad", url: "javascript:alert(1)" }], ownPage: true }) }),
      publication({ entryId: "pr2", type: "project", path: "/b-project", section: "/work", title: "Ünder way", menu_order: 2, fields_json: project({ oneLine: "Older field name.", group: "Making now", status: "paused" }) }),
      publication({ entryId: "pr3", type: "project", path: "/c-project", section: "/work", title: "Shelved", menu_order: 3, fields_json: project({ line: "Done.", group: "Finished", status: "archived", ownPage: true }) }),
      publication({ entryId: "pr4", type: "project", path: "/d-project", section: "/work", title: "Loose", menu_order: 4, fields_json: project({ status: "unknown" }) }),
      publication({ entryId: "q1", type: "project", path: "/quiet-one", section: "/quiet", title: "Quiet one", cover_media_id: "icon", fields_json: project({ line: "Hidden line.", links: [{ label: "Site", url: "https://example.com" }], ownPage: true }) }),
    ],
    media: MEDIA,
    redirects: [],
    comments: [
      comment("c1", "p2"),
      comment("c2", "p2", { parentId: "c1", name: "Alex Example", byUser: true }),
      comment("c3", "p2", { name: "", body: "", deleted: true }),
      comment("c4", "p2", { parentId: "c3" }),
      comment("c5", "p1"),
    ],
    turnstileSiteKey: "test-site-key",
  };
}

/** The other branches: header menu off, dark mode, no intro block, ISO dates, a site icon, custom footer. */
function plainSite(): BuildInput {
  const full = fullSite();
  return {
    ...full,
    settings: {
      general: { ...full.settings.general, title: "plain", ownerName: "", tagline: "", intro: "", dateFormat: "yyyy-MM-dd", iconMediaId: "icon", timeZone: "Asia/Tokyo", social: {} },
      reading: { ...full.settings.reading, readingTime: false, home: [{ kind: "latest", section: "/blog", count: 2 }, { kind: "projects", section: "/quiet" }] },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "minimal", mode: "dark", menuPlacement: "off", footerText: "Words & pictures", showCredit: false, showSocial: false },
    },
    menus: { header: [], footer: [{ label: "Writing", url: "/blog", children: [] }, { label: "Projects", url: "/work", children: [] }, { label: "Photos", url: "/photos", children: [] }] },
    comments: [],
  };
}

/** A header menu with one section link, and US dates; the 404 page then says everything else is where it was. */
function usSite(): BuildInput {
  const full = fullSite();
  return {
    ...full,
    settings: { ...full.settings, general: { ...full.settings.general, dateFormat: "MMMM d, yyyy", ownerName: "" }, appearance: { ...full.settings.appearance, menuPlacement: "left", showSocial: false }, integrations: { support: null } },
    menus: { header: [{ label: "Writing", url: "/blog", children: [] }], footer: [] },
  };
}

export const GOLDEN_SITES: Record<string, () => BuildInput> = { full: fullSite, plain: plainSite, us: usSite };

type SectionLayout = { layout: string; layoutOptions?: Record<string, string | number> };

/**
 * The layouts each other bundled theme's sample sites give their sections, by section path, so that
 * between them the sections reach every layout and layout choice the theme offers. A section left
 * out keeps Minimal's layout, which the theme replaces with its first.
 */
const THEMED_LAYOUTS: Record<string, Record<string, SectionLayout>> = {
  night: { "/blog": { layout: "thumb-list" }, "/photos": { layout: "photo-cards" }, "/pairs": { layout: "photo-cards" }, "/wall": { layout: "thumb-list" } },
  iki: { "/blog": { layout: "alternating", layoutOptions: { imageSide: "alternate" } }, "/photos": { layout: "photo-grid" }, "/pairs": { layout: "alternating", layoutOptions: { imageSide: "right" } }, "/wall": { layout: "alternating", layoutOptions: { imageSide: "left" } }, "/quiet": { layout: "alternating" } },
  ma: { "/blog": { layout: "journal-list" }, "/photos": { layout: "offset-grid" }, "/pairs": { layout: "alternating" }, "/wall": { layout: "offset-grid" }, "/quiet": { layout: "alternating" } },
  satori: { "/blog": { layout: "numbered-list" }, "/photos": { layout: "plain-list" }, "/pairs": { layout: "plain-list" }, "/wall": { layout: "numbered-list" } },
};

/** A sample site drawn with another bundled theme, its sections set to that theme's layouts. */
function themed(build: () => BuildInput, theme: ThemeName): BuildInput {
  const site = build();
  const layouts = THEMED_LAYOUTS[theme] ?? {};
  const sections = site.settings.reading.sections.map((section) => {
    const chosen = layouts[section.path];
    return chosen ? { ...section, layoutOptions: {}, ...chosen } : section;
  });
  return { ...site, settings: { ...site.settings, reading: { ...site.settings.reading, sections }, appearance: { ...site.settings.appearance, theme } } };
}

/** The three sample sites drawn with `theme`, for the golden test (test/theme-golden-bundled.test.ts) and the feature test (test/theme-bundled-features.test.ts). */
export const themedGoldenSites = (theme: ThemeName): Record<string, () => BuildInput> => Object.fromEntries(Object.entries(GOLDEN_SITES).map(([name, build]) => [name, () => themed(build, theme)]));
