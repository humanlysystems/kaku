// The server side of notes, backdating, project details and the home page's Notes block: every
// limit the admin shows is refused here too (docs/design.md, "Notes", "Projects" and "Publishing").

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { NOTE_LIMITS } from "../src/config";
import { onlyPhotos, readBody } from "../src/content/body";
import { readSettings } from "../src/db/settings";
import { noteLength, overLimitMessage, readNote } from "../src/content/note";
import { takesComments } from "../src/render/comments";
import { type BodyNode, heading, paragraph, photo, quote, stored, words } from "./body";
import { call, publishEntry, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const code = (text: string): BodyNode => ({ type: "code_block", content: [words(text)] });
const DAY_MS = 86_400_000;

interface Saved {
  id: string;
  version: number;
}

async function newEntry(cookie: string, type: "note" | "post" | "project" | "page"): Promise<Saved & { public_path: string; slug: string }> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type }, cookie }));
  const { entry } = await json<{ entry: { version: number; public_path: string; slug: string } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  return { id, ...entry };
}

const save = (cookie: string, entry: Saved, body: Record<string, unknown>) => call(`/ctrl/api/entries/${entry.id}`, { method: "PUT", cookie, body: { version: entry.version, ...body } });

async function saved(cookie: string, entry: Saved, body: Record<string, unknown>): Promise<Saved> {
  const response = await save(cookie, entry, body);
  expect(response.status).toBe(200);
  return { id: entry.id, version: (await json<{ version: number }>(response)).version };
}

const publish = (cookie: string, entry: Saved, body: Record<string, unknown> = {}) => call(`/ctrl/api/entries/${entry.id}/publish`, { cookie, body: { version: entry.version, ...body } });

describe("notes", () => {
  it("lives at /notes/ and a six-character short id", async () => {
    const owner = await signedInAs("notes-path@site.example", "owner");
    const note = await newEntry(owner, "note");
    expect(note.public_path).toMatch(new RegExp(`^/notes/[a-z0-9]{${NOTE_LIMITS.shortIdChars}}$`));
    expect(note.public_path).toBe(`/notes/${note.slug}`);
  });

  it("keeps /notes and everything under it from entries, sections and redirects", async () => {
    const owner = await signedInAs("notes-reserved@site.example", "owner");
    const page = await newEntry(owner, "page");
    const clash = await save(owner, page, { title: "Notes", slug: "notes" });
    expect(clash.status).toBe(409);
    expect(await clash.text()).toContain("That address is reserved for the site itself.");
    const reading = await readSettings(env.DB, "reading");
    for (const path of ["/notes", "/notes/older"]) {
      const sections = [...reading.sections, { ...reading.sections[0]!, path, name: "Notes" }];
      expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...reading, sections } })).status).toBe(400);
    }
    const redirect = (from: string, to: string) => call("/ctrl/api/redirects", { cookie: owner, body: { from, to } });
    for (const from of ["/notes", "/notes/abc123", "/notes/page/2"]) expect((await redirect(from, "/elsewhere")).status).toBe(409);
    // A redirect may still lead to the notes list or a note, as it may to a tag page.
    expect((await redirect("/old-notes", "/notes")).status).toBe(201);
    expect((await redirect("/old-note", "/notes/abc123")).status).toBe(201);
  });

  it("holds 500 characters, counting each break between blocks as one", async () => {
    const owner = await signedInAs("notes-limit@site.example", "owner");
    const note = await newEntry(owner, "note");
    const atLimit = stored(paragraph("a".repeat(250)), code("b".repeat(249)));
    const next = await saved(owner, note, { body_json: atLimit });
    const over = await save(owner, next, { body_json: stored(paragraph("a".repeat(250)), code("b".repeat(250))) });
    expect(over.status).toBe(400);
    expect(await json<{ message: string; field: string; limit: number }>(over)).toMatchObject({ message: overLimitMessage(1), field: "body_json", limit: NOTE_LIMITS.chars });
  });

  it("counts a quote's source line as a block of its own", () => {
    const sourced = stored({ type: "blockquote", attrs: { source: "Guide" }, content: [paragraph("Walk.")] });
    expect(noteLength(readNote(sourced))).toBe("Walk.".length + 1 + "Guide".length);
  });

  it("refuses headings, a second quote, a second snippet and marks other than bold, italic and links", async () => {
    const owner = await signedInAs("notes-refuse@site.example", "owner");
    const note = await newEntry(owner, "note");
    const refused = [
      stored(heading("A heading")),
      stored(quote("One"), quote("Two")),
      stored(code("one"), code("two")),
      stored(paragraph({ type: "text", text: "inline", marks: [{ type: "code" }] })),
    ];
    for (const body of refused) expect((await save(owner, note, { body_json: body })).status).toBe(400);
  });

  it("takes tags, refuses to publish while empty, then lists with its text as its label", async () => {
    const owner = await signedInAs("notes-list@site.example", "owner");
    let note: Saved = await newEntry(owner, "note");
    expect((await publish(owner, note)).status).toBe(400);
    note = await saved(owner, note, { body_json: stored(paragraph("Seed packets at the library.")), tags: ["garden"], title: "Ignored" });
    expect((await publish(owner, note)).status).toBe(200);
    const list = await json<{ entries: { id: string; label: string; tags: string[]; title: string }[] }>(await call("/ctrl/api/entries?type=note&q=seed", { cookie: owner }));
    expect(list.entries.find((row) => row.id === note.id)).toMatchObject({ label: "Seed packets at the library.", tags: ["garden"], title: "" });
  });

  it("takes comments like posts, while pages and projects never do", () => {
    expect([takesComments("post"), takesComments("note"), takesComments("page"), takesComments("project")]).toEqual([true, true, false, false]);
  });
});

describe("backdating", () => {
  it("publishes now with a past date, and schedules a future one", async () => {
    const owner = await signedInAs("backdate-owner@site.example", "owner");
    const past = new Date(Date.now() - 300 * DAY_MS).toISOString();
    let post: Saved = await newEntry(owner, "post");
    post = await saved(owner, post, { title: "Old trip", slug: "old-trip", body_json: stored(paragraph("Words.")) });
    const dated = await json<{ status: string; publishedAt: string }>(await publish(owner, post, { publishedAt: past }));
    expect(dated).toMatchObject({ status: "published", publishedAt: past });
    // Not edited since that date: the publication's updated time is the same date, so no "Updated" line shows.
    const publication = await env.DB.prepare("SELECT p.data_json FROM entry_publications p JOIN entries e ON e.published_publication_id = p.id WHERE e.id = ?").bind(post.id).first<{ data_json: string }>();
    expect(JSON.parse(publication!.data_json)).toMatchObject({ published_at: past, updated_at: past });

    const future = new Date(Date.now() + 3 * DAY_MS).toISOString();
    let later: Saved = await newEntry(owner, "post");
    later = await saved(owner, later, { title: "Later trip", slug: "later-trip", body_json: stored(paragraph("Words.")) });
    expect(await json<{ status: string; scheduledFor: string }>(await publish(owner, later, { publishedAt: future }))).toMatchObject({ status: "scheduled", scheduledFor: future });
  });

  it("moves a published post's date without changing its address, but never into the future", async () => {
    const owner = await signedInAs("backdate-move@site.example", "owner");
    const id = await publishEntry(owner, "post", "moving-date");
    const version = async () => (await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }))).entry.version;
    const future = await publish(owner, { id, version: await version() }, { publishedAt: new Date(Date.now() + 3 * DAY_MS).toISOString() });
    expect(future.status).toBe(400);
    // Dates outside four-digit years never reach the feeds.
    expect((await publish(owner, { id, version: await version() }, { publishedAt: "-271821-04-20T00:00:00Z" })).status).toBe(400);
    expect((await publish(owner, { id, version: await version() }, { publishedAt: "1899-12-31T23:59:59Z" })).status).toBe(400);
    const earlier = new Date(Date.now() - 30 * DAY_MS).toISOString();
    expect((await publish(owner, { id, version: await version() }, { publishedAt: earlier })).status).toBe(200);
    const row = await env.DB.prepare("SELECT published_at, public_path FROM entries WHERE id = ?").bind(id).first<{ published_at: string; public_path: string }>();
    expect(row).toEqual({ published_at: earlier, public_path: "/moving-date" });
  });

  it("gives pages no date", async () => {
    const owner = await signedInAs("backdate-page@site.example", "owner");
    const id = await publishEntry(owner, "page", "dated-page");
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }));
    expect((await publish(owner, { id, version: entry.version }, { publishedAt: new Date(Date.now() - DAY_MS).toISOString() })).status).toBe(400);
  });

  it("picks the Photo format only for a post of photos and empty lines", () => {
    expect(onlyPhotos(readBody(stored(photo("/media/a.jpg"), paragraph())))).toBe(true);
    expect(onlyPhotos(readBody(stored(photo("/media/a.jpg"), paragraph("A line."))))).toBe(false);
    expect(onlyPhotos(readBody(stored(paragraph())))).toBe(false);
  });

  it("refuses a format other than Standard or Photo", async () => {
    const owner = await signedInAs("format-owner@site.example", "owner");
    const post = await newEntry(owner, "post");
    expect((await save(owner, post, { fields: { format: "gallery" } })).status).toBe(400);
    expect((await save(owner, post, { fields: { format: "photo" } })).status).toBe(200);
  });
});

describe("project details", () => {
  it("checks year, kind, client, role and the photo gallery", async () => {
    const owner = await signedInAs("project-details@site.example", "owner");
    const project = await newEntry(owner, "project");
    const refused = [{ year: "26" }, { kind: "k".repeat(61) }, { client: "c".repeat(121) }, { role: "r".repeat(121) }, { gallery: { layout: "mosaic", images: [] } }, { gallery: { layout: "grid", images: [] } }];
    for (const fields of refused) expect((await save(owner, project, { fields })).status).toBe(400);
    const gallery = { layout: "columns", images: [{ src: "/media/a.jpg", alt: "A", caption: "" }] };
    await saved(owner, project, { fields: { year: "2026", kind: "Furniture", client: "A library", role: "Making", gallery }, tags: ["oak"] });
    const { entry, tags } = await json<{ entry: { fields_json: string }; tags: string[] }>(await call(`/ctrl/api/entries/${project.id}`, { cookie: owner }));
    expect(JSON.parse(entry.fields_json)).toMatchObject({ year: "2026", kind: "Furniture", gallery });
    expect(tags).toEqual(["oak"]);
  });

  it("suggests the kinds used before, most used first", async () => {
    const owner = await signedInAs("project-kinds@site.example", "owner");
    for (const kind of ["Prints", "Lamps", "Lamps"]) await saved(owner, await newEntry(owner, "project"), { fields: { kind } });
    const { kinds } = await json<{ kinds: string[] }>(await call("/ctrl/api/project-kinds", { cookie: owner }));
    expect(kinds.indexOf("Lamps")).toBeLessThan(kinds.indexOf("Prints"));
  });
});

describe("the home page's Notes block", () => {
  it("keeps between 1 and 20 notes", async () => {
    const owner = await signedInAs("home-notes@site.example", "owner");
    const { settings } = await json<{ settings: { reading: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie: owner }));
    const put = (home: unknown) => call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...settings.reading, home } });
    expect((await put([{ kind: "notes", count: 21 }])).status).toBe(400);
    expect((await put([{ kind: "notes", count: 4 }])).status).toBe(200);
    const after = await json<{ settings: { reading: { home: unknown[] } } }>(await call("/ctrl/api/settings", { cookie: owner }));
    expect(after.settings.reading.home).toEqual([{ kind: "notes", count: 4 }]);
    expect((await put(settings.reading.home)).status).toBe(200);
  });
});
