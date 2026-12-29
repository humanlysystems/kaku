// Review fixes: notes counted and searched as written, the one-quote and one-snippet rule while
// pasting, dates a little ahead scheduling, the site's time zone for every writer, quote sources in
// search, notes named in the dashboard, and a project's largest gallery saving.

import { env } from "cloudflare:workers";
import { Slice } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import { GALLERY_LIMITS, NOTE_LIMITS } from "../src/config";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { bodyText, readBody } from "../src/content/body";
import { addsSecondQuoteOrSnippet, fitPastedNote, noteLength, noteProblem, noteSchema, noteText, readNote } from "../src/content/note";
import { type BodyNode, paragraph, quote, stored, words } from "./body";
import { call, holdPublisher, publishEntry, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const code = (text: string): BodyNode => ({ type: "code_block", content: [words(text)] });
const sourced = (text: string, source: string): BodyNode => ({ type: "blockquote", attrs: { source }, content: [paragraph(text)] });
const bold = (text: string): BodyNode => ({ type: "text", text, marks: [{ type: "strong" }] });

interface Saved {
  id: string;
  version: number;
}

async function newEntry(cookie: string, type: "note" | "post" | "project"): Promise<Saved> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type }, cookie }));
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  return { id, version: entry.version };
}

const save = (cookie: string, entry: Saved, body: Record<string, unknown>) => call(`/ctrl/api/entries/${entry.id}`, { method: "PUT", cookie, body: { version: entry.version, ...body } });
const publish = (cookie: string, entry: Saved, body: Record<string, unknown> = {}) => call(`/ctrl/api/entries/${entry.id}/publish`, { cookie, body: { version: entry.version, ...body } });

async function savedNote(cookie: string, body: string): Promise<Saved> {
  const note = await newEntry(cookie, "note");
  const response = await save(cookie, note, { body_json: body });
  expect(response.status).toBe(200);
  return { id: note.id, version: (await json<{ version: number }>(response)).version };
}

describe("counting a note", () => {
  it("counts every block break the author typed, empty paragraphs included", async () => {
    const padded = stored(paragraph("a".repeat(400)), ...Array.from({ length: 100 }, () => paragraph()));
    expect(noteLength(readNote(padded))).toBe(400 + 100);
    const over = stored(paragraph("a".repeat(NOTE_LIMITS.chars)), ...Array.from({ length: 100 }, () => paragraph()));
    expect(noteProblem(readNote(over))).not.toBeNull();
    const owner = await signedInAs("note-breaks@site.example", "owner");
    expect((await save(owner, await newEntry(owner, "note"), { body_json: over })).status).toBe(400);
  });

  it("counts a quote source's characters as typed, spaces included", () => {
    expect(noteLength(readNote(stored(sourced("Walk.", "  Guide  "))))).toBe("Walk.".length + 1 + "  Guide  ".length);
  });

  it("still refuses to publish a note of empty lines", async () => {
    const owner = await signedInAs("note-empty-lines@site.example", "owner");
    const note = await savedNote(owner, stored(paragraph(), paragraph(), paragraph()));
    expect((await publish(owner, note)).status).toBe(400);
  });
});

describe("pasting into a note", () => {
  const doc = (...blocks: BodyNode[]) => readNote(stored(...blocks));
  const slice = (...blocks: BodyNode[]) => new Slice(doc(...blocks).content, 0, 0);
  const types = (fitted: Slice) => {
    const names: string[] = [];
    fitted.content.forEach((block) => void names.push(block.type.name));
    return names;
  };

  it("brings a second snippet and a second quote in as text", () => {
    const fitted = fitPastedNote(slice(code("one()\ntwo()"), code("three()"), quote("Said."), quote("Again.")), doc(paragraph("")), 1, 1);
    expect(types(fitted)).toEqual(["code_block", "paragraph", "blockquote", "paragraph"]);
    expect(fitted.content.child(1).textContent).toBe("three()");
    const result = noteSchema.topNodeType.create(null, fitted.content);
    expect(noteProblem(result)).toBeNull();
  });

  it("keeps a pasted quote that replaces the note's own", () => {
    const current = doc(quote("Old."));
    expect(types(fitPastedNote(slice(quote("New.")), current, 0, current.content.size))).toEqual(["blockquote"]);
    expect(types(fitPastedNote(slice(quote("New.")), current, current.content.size, current.content.size))).toEqual(["paragraph"]);
  });

  it("refuses an edit that adds a second snippet, but not one that keeps a note as it was", () => {
    expect(addsSecondQuoteOrSnippet(doc(code("a")), doc(code("a"), code("b")))).toBe(true);
    expect(addsSecondQuoteOrSnippet(doc(code("a"), code("b")), doc(code("a"), code("b"), paragraph("c")))).toBe(false);
    expect(addsSecondQuoteOrSnippet(doc(paragraph("a")), doc(quote("a"), code("b")))).toBe(false);
  });
});

describe("a date a little ahead", () => {
  it("schedules a note dated 30 seconds ahead at that date, as WordPress does", async () => {
    const owner = await signedInAs("note-soon@site.example", "owner");
    const note = await savedNote(owner, stored(paragraph("Soon.")));
    const soon = new Date(Date.now() + 30_000).toISOString();
    expect(await json<{ status: string; scheduledFor: string }>(await publish(owner, note, { publishedAt: soon }))).toMatchObject({ status: "scheduled", scheduledFor: soon });
  });

  it("still refuses a published post's date a little ahead", async () => {
    const owner = await signedInAs("post-soon@site.example", "owner");
    const id = await publishEntry(owner, "post", "soon-post");
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }));
    expect((await publish(owner, { id, version: entry.version }, { publishedAt: new Date(Date.now() + 30_000).toISOString() })).status).toBe(400);
  });
});

describe("searching notes", () => {
  const search = async (cookie: string, query: string) => (await json<{ entries: { id: string }[] }>(await call(`/ctrl/api/entries?type=note&q=${encodeURIComponent(query)}`, { cookie }))).entries.map((row) => row.id);

  it("matches the note's words across bold, and never the document's own words", async () => {
    const owner = await signedInAs("note-search-text@site.example", "owner");
    const note = await savedNote(owner, stored(paragraph(bold("seed"), " packets  at the library."), sourced("Plant late.", "A gardener")));
    expect(await search(owner, "seed packets")).toContain(note.id);
    expect(await search(owner, "packets at")).toContain(note.id);
    expect(await search(owner, "gardener")).toContain(note.id);
    expect(await search(owner, "paragraph")).not.toContain(note.id);
    expect(await search(owner, "strong")).not.toContain(note.id);
    // LIKE's own characters are searched for as written.
    expect(await search(owner, "%")).not.toContain(note.id);
  });

  it("finds a note saved before note_text existed exactly as one saved since", async () => {
    const owner = await signedInAs("note-search-backfill@site.example", "owner");
    const hardBreak: BodyNode = { type: "hard_break" };
    const snippet: BodyNode = { type: "code_block", content: [words("plant(seeds)\n\treturn  soil")] };
    const body = stored(paragraph("seed", hardBreak, "packets\u00a0 at the library"), sourced("Plant late.", "A gardener"), snippet);
    const note = await savedNote(owner, body);
    // A note from before migration 0021 has no note_text until the Worker fills it in.
    await env.DB.prepare("UPDATE entries SET note_text = NULL WHERE id = ?").bind(note.id).run();
    expect(await search(owner, "seed packets at")).toContain(note.id);
    const filled = await env.DB.prepare("SELECT note_text FROM entries WHERE id = ?").bind(note.id).first<{ note_text: string }>();
    expect(filled?.note_text).toBe(noteText(readBody(body)));
    expect(filled?.note_text).toBe("seed packets at the library Plant late. A gardener plant(seeds) return soil");
    // The quote's last line and its source do not run together, nor the source and the code.
    expect(await search(owner, "late. A gardener plant")).toContain(note.id);
  });
});

describe("a quote's source on the public site", () => {
  it("is part of the text search reads", () => {
    expect(bodyText(readBody(stored(sourced("Walk slowly.", "Field guide"))))).toBe("Walk slowly.\n\nField guide");
  });
});

describe("the site's time zone", () => {
  it("is on /me for authors, who cannot read Settings", async () => {
    const owner = await signedInAs("zone-owner@site.example", "owner");
    const { settings } = await json<{ settings: { general: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie: owner }));
    expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie: owner, body: { ...settings.general, timeZone: "Asia/Tokyo" } })).status).toBe(200);
    const author = await signedInAs("zone-author@site.example", "author");
    expect((await call("/ctrl/api/settings", { cookie: author })).status).toBe(403);
    expect((await json<{ siteTimeZone: string }>(await call("/ctrl/api/me", { cookie: author }))).siteTimeZone).toBe("Asia/Tokyo");
    expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie: owner, body: settings.general })).status).toBe(200);
  });
});

describe("a failed update of a note on the dashboard", () => {
  it("names the note by its text", { timeout: 15_000 }, async () => {
    const owner = await signedInAs(`dash-note-${crypto.randomUUID()}@site.example`, "owner");
    const note = await savedNote(owner, stored(paragraph("Tomatoes are in.")));
    const releasePublisher = await holdPublisher();
    expect((await publish(owner, note)).status).toBe(200);
    await env.DB.prepare("UPDATE publish_jobs SET status = 'failed', attempts = 3, error = 'R2 did not answer.' WHERE status IN ('waiting', 'building')").run();
    await releasePublisher();
    try {
      const { lastFailure } = await json<{ lastFailure: { entry: { type: string; title: string } | null } | null }>(await call("/ctrl/api/dashboard", { cookie: owner }));
      expect(lastFailure?.entry).toMatchObject({ type: "note", title: "Tomatoes are in." });
    } finally {
      await env.DB.prepare("DELETE FROM publish_jobs WHERE status = 'failed'").run();
    }
  });
});

describe("a project's gallery", () => {
  it("saves the largest gallery the limits allow", async () => {
    const owner = await signedInAs("project-largest-gallery@site.example", "owner");
    const project = await newEntry(owner, "project");
    // Quotes and line breaks are stored escaped, so the text grows as JSON.
    const text = (letter: string, max: number) => `"${letter}\n`.repeat(max / 3).padEnd(max, letter);
    const images = Array.from({ length: GALLERY_LIMITS.images }, (_, index) => ({ src: `/media/${"k".repeat(300 - String(index).length)}${index}`, alt: text("a", GALLERY_LIMITS.altChars), caption: text("c", GALLERY_LIMITS.captionChars) }));
    const gallery = { layout: "feature", images };
    expect(JSON.stringify(gallery).length).toBeGreaterThan(40_000);
    const response = await save(owner, project, { fields: { kind: "Prints", client: "c".repeat(120), role: "r".repeat(120), gallery } });
    expect(response.status).toBe(200);
    const { entry } = await json<{ entry: { fields_json: string } }>(await call(`/ctrl/api/entries/${project.id}`, { cookie: owner }));
    expect(JSON.parse(entry.fields_json).gallery).toEqual(gallery);
  });
});

const publication = (overrides: Partial<BuildInput["entries"][number]> & Pick<BuildInput["entries"][number], "entryId" | "type" | "path" | "title">): BuildInput["entries"][number] => ({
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

const ICON = { id: "icon", url: "/media/icon.png", alt: "", width: 128, height: 128, variants: [], mime: "image/png" };
const PHOTO = { id: "photo", url: "/media/chair.jpg", alt: "The chair", width: 1600, height: 1000, variants: [], mime: "image/jpeg" };

function siteWith(projectLayout: string, entries: BuildInput["entries"]): BuildInput {
  const section = { layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: DEFAULT_SETTINGS.general,
      reading: { ...DEFAULT_SETTINGS.reading, home: [], sections: [{ ...section, layout: "year-list", type: "post", path: "/blog", name: "Blog" }, { ...section, layout: projectLayout, type: "project", path: "/work", name: "Work" }] },
      seo: DEFAULT_SETTINGS.seo,
      appearance: DEFAULT_SETTINGS.appearance,
    },
    menus: { header: [], footer: [] },
    entries,
    media: { icon: ICON, photo: PHOTO },
    redirects: [],
  };
}

const file = (site: Awaited<ReturnType<typeof renderSite>>, path: string): string => String(site.files.get(path)?.body ?? "");

describe("a project without its own page under a tag", () => {
  const entries = [
    publication({ entryId: "p1", type: "post", path: "/oak-post", section: "/blog", title: "Oak post", tags: ["oak"] }),
    publication({ entryId: "w1", type: "project", path: "/oak-shelf", section: "/work", title: "Oak shelf", tags: ["oak"], fields_json: JSON.stringify({ ownPage: false, links: [{ label: "Shop", url: "https://shop.example/shelf" }] }) }),
    publication({ entryId: "w2", type: "project", path: "/oak-stool", section: "/work", title: "Oak stool", tags: ["oak"], fields_json: JSON.stringify({ ownPage: false }) }),
  ];

  it("lists as many entries as the tag counts, linking to its card link or its section", async () => {
    const site = await renderSite(siteWith("year-list", entries), async () => null);
    const archive = file(site, "/tag/oak");
    expect(archive).toContain("3 posts");
    expect(archive).toContain('<a href="https://shop.example/shelf">Oak shelf</a>');
    expect(archive).toContain('<a href="/work">Oak stool</a>');
    expect(archive).not.toContain('href="/oak-shelf"');
    const feed = file(site, "/tag/oak/feed.xml");
    expect(feed).toContain('<link href="https://shop.example/shelf"/><id>https://example.com/oak-shelf</id>');
    expect(feed).toContain('<link href="https://example.com/work"/>');
  });
});

describe("a project's cover in a photo layout", () => {
  const gallery = { layout: "grid", images: [{ src: PHOTO.url, alt: "The chair", caption: "" }] };
  const project = publication({ entryId: "w1", type: "project", path: "/chair", section: "/work", title: "Chair", fields_json: JSON.stringify({ ownPage: true, iconMediaId: "icon", gallery }) });

  it("is the gallery's first photo, while a text layout keeps the icon", async () => {
    const cards = file(await renderSite(siteWith("cards", [project]), async () => null), "/work");
    expect(cards).toContain(PHOTO.url);
    expect(cards).not.toContain(ICON.url);
    const list = file(await renderSite(siteWith("year-list", [project]), async () => null), "/work");
    expect(list).toContain(ICON.url);
    expect(list).not.toContain(PHOTO.url);
  });

  it("draws the site when a stored media id is a name every object has", async () => {
    const odd = publication({ entryId: "w2", type: "project", path: "/stool", section: "/work", title: "Stool", fields_json: JSON.stringify({ ownPage: true, iconMediaId: "constructor", status: "toString" }) });
    const page = file(await renderSite(siteWith("year-list", [odd]), async () => null), "/work");
    expect(page).toContain("Stool");
  });
});
