// Section descriptions, cover captions and share buttons: what Settings › Reading and the Publish
// step store, and what the render layer hands every theme.

import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type SettingsGroups, type SharingSettings } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import type { RelatedEntries, SectionInfo } from "../src/render/types";
import { themeFor } from "../themes/index";
import { paragraph, stored } from "./body";
import { call, signedInAs } from "./helpers";

const readReading = async (cookie: string) => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.reading;
const saveReading = (cookie: string, body: object) => call("/ctrl/api/settings/reading", { method: "PUT", cookie, body });

describe("Settings › Reading", () => {
  it("keeps a section's description and refuses one over 300 characters", async () => {
    const cookie = await signedInAs("reading-description@site.example", "owner");
    const reading = await readReading(cookie);
    const [blog] = reading.sections;
    const saved = await saveReading(cookie, { ...reading, sections: [{ ...blog, description: "  Travel, making and the odd essay. " }] });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect((await readReading(cookie)).sections[0]?.description).toBe("Travel, making and the odd essay.");

    const long = await saveReading(cookie, { ...reading, sections: [{ ...blog, description: "x".repeat(301) }] });
    expect(long.status).toBe(400);
  });

  it("has share buttons off by default and stores them in a fixed order", async () => {
    const cookie = await signedInAs("reading-sharing@site.example", "owner");
    const reading = await readReading(cookie);
    expect(reading.sharing.enabled).toBe(false);

    const sharing: SharingSettings = { enabled: true, placement: "both", buttons: ["email", "copy", "x"], hiddenSections: ["/blog", "/gone"], pages: true };
    const saved = await saveReading(cookie, { ...reading, sharing });
    expect(saved.status, await saved.clone().text()).toBe(200);
    // A hidden section that no longer exists is dropped, so a section added later at that address shows the buttons.
    expect((await readReading(cookie)).sharing).toEqual({ enabled: true, placement: "both", buttons: ["copy", "x", "email"], hiddenSections: ["/blog"], pages: true });

    expect((await saveReading(cookie, { ...reading, sharing: { ...sharing, buttons: ["myspace"] } })).status).toBe(400);
    expect((await saveReading(cookie, { ...reading, sharing: { ...sharing, placement: "sidebar" } })).status).toBe(400);
  });
});

describe("the Publish step's fields", () => {
  it("keeps a cover caption and the share switch, and refuses a caption over 300 characters", async () => {
    const cookie = await signedInAs("publish-caption@site.example", "owner");
    const { id } = (await (await call("/ctrl/api/entries", { body: { type: "post" }, cookie })).json()) as { id: string };
    const read = async () => ((await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number; fields_json: string } }).entry;
    const save = async (fields: object) => call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: (await read()).version, fields } });

    const saved = await save({ coverCaption: "The kitchen window at seven.", share: false });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(JSON.parse((await read()).fields_json)).toEqual({ coverCaption: "The kitchen window at seven.", share: false });

    expect((await save({ coverCaption: "x".repeat(301) })).status).toBe(400);
    expect((await save({ share: "no" })).status).toBe(400);
  });
});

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

const SHARING_ON: SharingSettings = { enabled: true, placement: "title", buttons: ["copy", "facebook", "bluesky", "pinterest", "email", "native"], hiddenSections: ["/notes"], pages: false };

function buildInput(sharing: SharingSettings | undefined): BuildInput {
  const { sharing: _default, ...readingWithoutSharing } = DEFAULT_SETTINGS.reading;
  const section = { type: "post" as const, layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: DEFAULT_SETTINGS.general,
      // Settings saved before sharing existed have no sharing group at all.
      reading: { ...readingWithoutSharing, ...(sharing ? { sharing } : {}), sections: [{ ...section, path: "/blog", name: "Blog", description: "Travel, making and the odd essay." }, { ...section, path: "/notes", name: "Notes" }] } as BuildInput["settings"]["reading"],
      seo: DEFAULT_SETTINGS.seo,
      appearance: DEFAULT_SETTINGS.appearance,
    },
    menus: { header: [], footer: [] },
    entries: [
      publication({ entryId: "p1", type: "post", path: "/slow-mornings", section: "/blog", title: "Slow mornings", preview_title: "Notes on slow mornings", cover_media_id: "m1", fields_json: JSON.stringify({ coverCaption: " The kitchen window at seven. " }) }),
      publication({ entryId: "p2", type: "post", path: "/no-share", section: "/blog", title: "No share", fields_json: JSON.stringify({ share: false }) }),
      publication({ entryId: "p3", type: "post", path: "/a-note", section: "/notes", title: "A note" }),
      publication({ entryId: "pg", type: "page", path: "/about", title: "About" }),
    ],
    media: { m1: { id: "m1", url: "/media/cover.jpg", alt: "A window", width: 1600, height: 900, variants: [], mime: "image/jpeg" } },
    redirects: [],
  };
}

/** Renders the site and returns what the theme was handed for each entry page and section list. */
async function renderedData(sharing: SharingSettings | undefined) {
  const theme = await themeFor("minimal");
  const entrySpy = vi.spyOn(theme, "entry");
  const sectionSpy = vi.spyOn(theme, "section");
  const site = await renderSite(buildInput(sharing), async () => null);
  const related = new Map(entrySpy.mock.calls.map(([, entry, given]) => [entry.path, { entry, related: given as RelatedEntries }]));
  const sections = new Map(sectionSpy.mock.calls.map(([, section]) => [section.path, section as SectionInfo]));
  return { site, related, sections };
}

describe("render data", () => {
  afterEach(() => vi.restoreAllMocks());

  it("gives each section its description and each post its cover caption", async () => {
    const { site, related, sections } = await renderedData(undefined);
    expect(sections.get("/blog")?.sectionDescription).toBe("Travel, making and the odd essay.");
    expect(sections.get("/notes")?.sectionDescription).toBe("");
    expect(related.get("/slow-mornings")?.entry.coverCaption).toBe("The kitchen window at seven.");
    expect(related.get("/a-note")?.entry.coverCaption).toBe("");
    // Search results use the description for the section's page.
    expect(String(site.files.get("/blog")?.body)).toContain('content="Travel, making and the odd essay."');
  });

  it("leaves share buttons off for settings saved before sharing existed", async () => {
    const { related } = await renderedData(undefined);
    expect(related.get("/slow-mornings")?.related.share).toEqual({ enabled: false, placement: "end", links: [] });
  });

  it("builds plain share links on the server, in the order the settings list them", async () => {
    const { related } = await renderedData(SHARING_ON);
    const share = related.get("/slow-mornings")?.related.share;
    expect(share?.enabled).toBe(true);
    expect(share?.placement).toBe("title");
    const url = "https://example.com/slow-mornings";
    const title = encodeURIComponent("Notes on slow mornings");
    expect(share?.links).toEqual([
      { button: "copy", label: "Copy link", url },
      { button: "facebook", label: "Facebook", url: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}` },
      { button: "bluesky", label: "Bluesky", url: `https://bsky.app/intent/compose?text=${encodeURIComponent(`Notes on slow mornings ${url}`)}` },
      { button: "pinterest", label: "Pinterest", url: `https://www.pinterest.com/pin/create/button/?url=${encodeURIComponent(url)}&description=${title}&media=${encodeURIComponent("https://example.com/media/cover.jpg")}` },
      { button: "email", label: "Email", url: `mailto:?subject=${title}&body=${encodeURIComponent(url)}` },
      { button: "native", label: "Share…", url },
    ]);
  });

  it("turns share buttons off for a post that turns them off, a hidden section and pages", async () => {
    const { related } = await renderedData(SHARING_ON);
    for (const path of ["/no-share", "/a-note", "/about"]) expect(related.get(path)?.related.share, path).toEqual({ enabled: false, placement: "title", links: [] });
    const { related: withPages } = await renderedData({ ...SHARING_ON, pages: true });
    expect(withPages.get("/about")?.related.share?.enabled).toBe(true);
  });
});
