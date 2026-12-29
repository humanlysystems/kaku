// A build draws only what changed (src/publisher/draw.ts). After every kind of change, what it lists must be byte for
// byte what a build that remembers nothing draws, and the work must follow the change and not the size of the site.

import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/lib/crypto";
import { assetLoader } from "../src/publisher/build";
import { type BuildSource, drawSite, type DrawnSite, type ObjectStore } from "../src/publisher/draw";
import { DrawnFiles, type DrawnMemory, emptyMemory } from "../src/publisher/drawn";
import { publisherStub } from "../src/publisher/ops";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { embed, heading, paragraph, photo, plain, stored } from "./body";
import { GOLDEN_SITES } from "./theme-golden-sites";

type Entry = BuildInput["entries"][number];
type Settings = BuildInput["settings"];
type Change = (input: BuildInput, turn: number) => Partial<BuildInput>;

/** Publishes the entry again with these fields, as a new published copy. */
const republish = (id: string, fields: Partial<Entry> | ((entry: Entry) => Partial<Entry>)): Change => (input, turn) => ({
  entries: input.entries.map((entry) => (entry.entryId === id ? { ...entry, publicationId: `pub-${id}-${turn}`, updated_at: at(turn), ...(typeof fields === "function" ? fields(entry) : fields) } : entry)),
});
const at = (turn: number) => new Date(Date.UTC(2026, 11, 22, 0, turn)).toISOString();
const add = (entry: (input: BuildInput) => Partial<Entry> & { entryId: string }): Change => (input, turn) => {
  const added = entry(input);
  return { entries: [...input.entries, { ...input.entries[0]!, cover_media_id: null, tags: [], fields_json: "{}", published_at: at(turn), updated_at: at(turn), publicationId: `pub-${added.entryId}-${turn}`, ...added }] };
};
const setting = <Group extends keyof Settings>(group: Group, fields: (current: NonNullable<Settings[Group]>) => object): Change => (input) => ({ settings: { ...input.settings, [group]: { ...input.settings[group], ...fields(input.settings[group]!) } } });
const media = (id: string, fields: Partial<BuildInput["media"][string]>): Change => (input) => ({ media: { ...input.media, [id]: { ...input.media[id]!, ...fields } } });
const section = (path: string, fields: object): Change => setting("reading", (reading) => ({ sections: reading.sections.map((one) => (one.path === path ? { ...one, ...fields } : one)) }));

const CHANGES: Record<string, Change> = {
  "a post's text": republish("p1", { body_json: stored(paragraph("Quite different words."), photo("/media/wide.jpg", "Shown"), heading("New part")) }),
  "a post's title": republish("p2", { title: "Second post, renamed" }),
  "a post's address": (input, turn) => ({ ...republish("p3", { path: "/third-moved" })(input, turn), redirects: [...input.redirects, { from: "/third-post", entryId: "p3" }] }),
  "a post's tags": republish("p1", { tags: ["notes", "sea"] }),
  "a tag new to the site": republish("w1", { tags: ["walls"] }),
  "a post's date": republish("ph1", { published_at: "2024-01-01T09:00:00.000Z" }),
  "a post pinned": republish("p1", { pinned: 1 }),
  "a post's cover": republish("ph2", { cover_media_id: "tall" }),
  "a post that became a photo post": republish("w2", { cover_media_id: null, fields_json: JSON.stringify({ format: "photo" }), body_json: stored(photo("/media/tall.jpg"), photo("/media/wide.jpg")) }),
  "a post in another section": republish("w1", { section: "/blog" }),
  "a new post": add(() => ({ entryId: "new", type: "post", path: "/new-post", section: "/blog", title: "New post", body_json: plain("Fresh words.") })),
  "a new note": add(() => ({ entryId: "note", type: "note", path: "/notes/one", section: null, title: "", body_json: stored(paragraph("A note without a title."), { type: "code_block", content: [{ type: "text", text: "let a = 1;" }] }) })),
  "a note's words": republish("note", { body_json: plain("Other words open the note.") }),
  "a page's text": republish("about", { body_json: plain("All about it.") }),
  "a page with a video": republish("plain", { body_json: stored(paragraph("Watch."), embed("https://vimeo.com/123456")) }),
  "a post taken off the site": (input) => ({ entries: input.entries.filter((entry) => entry.entryId !== "ph3") }),
  "a page taken off the site": (input) => ({ entries: input.entries.filter((entry) => entry.entryId !== "about") }),
  "projects in another order": (input) => ({ entries: input.entries.map((entry) => (entry.type === "project" ? { ...entry, menu_order: 9 - entry.menu_order } : entry)) }),
  "a project's line": republish("pr1", (entry) => ({ fields_json: JSON.stringify({ ...JSON.parse(entry.fields_json), line: "Another line." }) })),
  "a project with photos": republish("pr3", (entry) => ({ fields_json: JSON.stringify({ ...JSON.parse(entry.fields_json), gallery: { layout: "grid", images: [{ src: "/media/wide.jpg", alt: "One" }, { src: "/media/tall.jpg", alt: "Two" }] } }) })),
  "a picture's words": media("wide", { alt: "Words added since" }),
  "a picture's sizes": media("tall", { variants: [400, 800] }),
  "the picture of a gallery": media("tall", { width: 1000, height: 1000 }),
  "a comment": (input) => ({ comments: [...(input.comments ?? []), { id: "c9", entryId: "p2", parentId: null, name: "Late", body: "A late comment.", byUser: false, createdAt: "2026-12-21T10:00:00.000Z", deleted: false }] }),
  "a comment removed": (input) => ({ comments: (input.comments ?? []).filter((one) => one.id !== "c4") }),
  "comments closed": setting("reading", (reading) => ({ comments: { ...reading.comments, closeAfterDays: 1 } })),
  "the site's title": setting("general", () => ({ title: "Renamed Site" })),
  "the way dates are written": setting("general", () => ({ dateFormat: "d MMMM yyyy" })),
  "the home page's blocks": setting("reading", (reading) => ({ home: [...reading.home].reverse() })),
  "a page as the home page": setting("reading", () => ({ homeShows: "page", homePageId: "plain" })),
  "a section's layout": section("/photos", { layout: "masonry" }),
  "a section's list length": section("/blog", { perPage: 1 }),
  "a section's name": section("/work", { name: "Projects" }),
  "whole texts in feeds": setting("reading", () => ({ feedContent: "full" })),
  "the footer": setting("appearance", () => ({ footerText: "Another footer" })),
  "dark colours": setting("appearance", () => ({ mode: "dark" })),
  "another theme": setting("appearance", ({ theme }) => ({ theme: theme === "journal" ? "night" : "journal" })),
  "the privacy policy off": setting("privacy", () => ({ policy: false })),
  "the menu": (input) => ({ menus: { ...input.menus, header: input.menus.header.slice(0, 1) } }),
  "an author with a profile": (input) => ({
    entries: input.entries.map((entry) => (entry.entryId === "p1" || entry.entryId === "p2" ? { ...entry, author_id: "u1" } : entry)),
    authors: { u1: { name: "Asha Writer", bio: "Writes.", website: "", slug: "asha-writer", social: {}, photoMediaId: "icon", showPage: true } as never },
  }),
  "an author's new name": (input) => ({ authors: input.authors?.u1 ? { u1: { ...input.authors.u1, name: "Asha Renamed" } } : (input.authors ?? {}) }),
  "a redirect by hand": () => ({ customRedirects: [{ from: "/old", to: "/first-post" }] }),
  "nothing at all": () => ({}),
};

/** The same order for the same seed, so a failure can be run again. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const left = [...items];
  let state = seed;
  return items.map(() => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return left.splice(state % left.length, 1)[0]!;
  });
}

const allRead = (input: BuildInput): BuildSource => ({ input, sizeOf: (id) => input.entries.find((entry) => entry.publicationId === id)?.body_json.length ?? 0, hasText: () => true, read: async () => undefined, takeMissing: () => [], release: () => undefined });

/** Objects held in memory by name, and how many were written. */
function heldObjects() {
  const bytesOf = new Map<string, Uint8Array>();
  const keep = (key: string, bytes: Uint8Array) => (bytesOf.set(key, bytes), key);
  const objects: ObjectStore = {
    put: async (bytes) => keep(await sha256Hex(bytes), bytes),
    putParts: async (hash, chunks) => keep(hash, new Uint8Array(await new Response(new Blob([...chunks()] as never[])).arrayBuffer())),
  };
  return { objects, textOf: (key: string) => new TextDecoder().decode(bytesOf.get(key)) };
}

const loadAsset = assetLoader(env);
const inPublisher = <T>(work: (memory: DrawnFiles) => Promise<T>): Promise<T> =>
  runInDurableObject(publisherStub(env), async (_, state) => {
    state.storage.sql.exec("DROP TABLE IF EXISTS drawn_files; DROP TABLE IF EXISTS drawn_parts; DROP TABLE IF EXISTS text_facts; DROP TABLE IF EXISTS asset_paths");
    return work(new DrawnFiles(state.storage.sql));
  });

describe("a build that draws only what changed", () => {
  it.each(["minimal", "journal", "night", "reference", "arcana", "stage"].map((theme, seed) => ({ theme, seed: seed + 1 })))("lists what a whole build of $theme draws, after every kind of change", async ({ theme, seed }) => {
    const mismatches = await inPublisher(async (memory) => {
      const found: string[] = [];
      const { objects, textOf } = heldObjects();
      const start = GOLDEN_SITES.full!();
      let input: BuildInput = { ...start, settings: { ...start.settings, appearance: { ...start.settings.appearance, theme: theme as never } } };
      for (const [turn, name] of ["the start", ...shuffled(Object.keys(CHANGES), seed)].entries()) {
        input = { ...input, ...CHANGES[name]?.(input, turn), builtAt: at(turn) };
        const built = (await drawSite({ source: allRead({ ...input }), loadAsset, memory, objects }))!;
        const whole = await renderSite(input, loadAsset);
        const clean = await drawSite({ source: allRead({ ...input }), loadAsset, memory: emptyMemory(), objects });
        expect(built.redirects, name).toEqual(Object.fromEntries(whole.redirects));
        expect(Object.keys(built.paths).sort(), name).toEqual([...whole.files.keys()].sort());
        for (const [path, file] of [...whole.files, ["/404", whole.notFound] as const]) {
          const { key, type, ...flags } = path === "/404" ? built.notFound : built.paths[path]!;
          const { body, contentType, ...expected } = file;
          const bytes = typeof body === "string" ? body : new TextDecoder().decode(body);
          if (textOf(key) !== bytes || type !== contentType || JSON.stringify(Object.entries(flags).sort()) !== JSON.stringify(Object.entries(expected).sort())) found.push(`${name}: ${path}`);
        }
        // The names come from the content, so two builds of the same site list the same objects.
        if (JSON.stringify(sorted(built)) !== JSON.stringify(sorted(clean!))) found.push(`${name}: object names`);
      }
      return found;
    });
    expect(mismatches).toEqual([]);
  });
});

const sorted = ({ paths, notFound }: DrawnSite) => [Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1)), notFound];

describe("the work a change takes", () => {
  const POSTS = 200;
  const site = (): BuildInput => {
    const start = GOLDEN_SITES.full!();
    const post = start.entries.find((entry) => entry.entryId === "p1")!;
    return { ...start, ...section("/blog", { perPage: 20 })(start, 0), entries: [...start.entries, ...Array.from({ length: POSTS }, (_, n): Entry => ({ ...post, entryId: `many-${n}`, publicationId: `pub-many-${n}`, path: `/many-${n}`, title: `One of many ${n}`, tags: [`topic-${n % 20}`], body_json: plain(`Text number ${n}.`), published_at: new Date(Date.UTC(2025, 6, 1 + n)).toISOString() }))] };
  };
  /** Files drawn and texts read by one build, without the three small lists that every build writes anew. */
  async function workOf(memory: DrawnMemory, input: BuildInput): Promise<{ drawn: number; read: Set<string>; site: DrawnSite }> {
    let drawn = 0;
    const read = new Set<string>();
    const counting = new Proxy(memory, { get: (target, name) => (name === "keepKey" ? (...args: Parameters<DrawnMemory["keepKey"]>) => ((drawn += Number(!args[0].startsWith("content:"))), target.keepKey(...args)) : (Reflect.get(target, name) as () => unknown).bind(target)) });
    const watched = { ...input, entries: input.entries.map((entry) => Object.defineProperty({ ...entry }, "body_json", { get: () => (read.add(entry.publicationId), entry.body_json) })) };
    return { site: (await drawSite({ source: allRead(watched), loadAsset, memory: counting, objects: heldObjects().objects }))!, drawn, read };
  }

  it("follows the change and not the site", async () => {
    await inPublisher(async (memory) => {
      const input = site();
      const first = await workOf(memory, input);
      expect(first.drawn).toBeGreaterThan(POSTS);
      const again = await workOf(memory, { ...input, builtAt: at(1) });
      expect([again.drawn, again.read.size]).toEqual([0, 0]);

      // The post, its neighbours, the list pages it is on, its tag, the feeds and the long text files.
      const edited = { ...input, ...republish("many-100", { title: "Edited", body_json: plain("Edited text.") })(input, 2) };
      const edit = await workOf(memory, edited);
      expect(edit.read.has("pub-many-100-2")).toBe(true);
      expect(edit.read.size).toBeLessThan(20);
      expect(edit.drawn).toBeLessThan(20);

      // Only the picture's own words are new, so only pages that show it are drawn.
      const alt = await workOf(memory, { ...edited, ...media("sizeless", { alt: "Now described" })(edited, 3) });
      expect(alt.drawn).toBeLessThan(20);
      expect(alt.drawn).toBeGreaterThan(0);
    });
  });

  it("is nothing for a theme the site had before", async () => {
    await inPublisher(async (memory) => {
      const input = site();
      const other = { ...input, ...CHANGES["another theme"]!(input, 1) };
      await workOf(memory, input);
      const there = await workOf(memory, other);
      // The texts are drawn for the new pages; the long text files do not depend on the theme.
      expect(there.drawn).toBeGreaterThan(POSTS);
      const back = await workOf(memory, input);
      expect([back.drawn, back.read.size]).toEqual([0, 0]);
      // A post published in between is on the site after going back.
      const later = { ...input, ...CHANGES["a new post"]!(input, 5) };
      const between = await workOf(memory, later);
      expect(between.site.paths["/new-post"]).toBeDefined();
      expect(between.drawn).toBeLessThan(40);
    });
  });
});
