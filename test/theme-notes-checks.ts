// Notes drawn by a theme's own templates: the full golden site (theme-golden-sites.ts) with six notes
// added, one pinned, one with a sourced quote and one with a code snippet, and a Notes block on the
// home page. The golden sites themselves hold no notes, because Minimal's saved pages must keep
// matching them. A theme's test calls checkThemeNotes with markup only its own notes.html, note.html
// and home.html draw, so a fallback to list.html or post.html fails the check.

import { describe, expect, it } from "vitest";
import type { ThemeName } from "../src/db/settings";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { type BodyNode, paragraph, stored, words } from "./body";
import { GOLDEN_SITES } from "./theme-golden-sites";

type InputEntry = BuildInput["entries"][number];

const code = (text: string): BodyNode => ({ type: "code_block", content: [words(text)] });
const sourcedQuote = (text: string, source: string): BodyNode => ({ type: "blockquote", attrs: { source }, content: [paragraph(text)] });

function note(id: string, publishedAt: string, body: BodyNode[], extra: Partial<InputEntry> = {}): InputEntry {
  return {
    publicationId: `pub-${id}`,
    entryId: id,
    type: "note",
    path: `/notes/${id}`,
    section: null,
    title: "",
    subtitle: "",
    body_json: stored(...body),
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
    published_at: publishedAt,
    updated_at: publishedAt,
    ...extra,
  };
}

/** Newest first: the pinned note is the oldest, so leading the list proves it was put first. */
export const SAMPLE_NOTES: InputEntry[] = [
  note("note-snippet", "2026-12-20T09:00:00.000Z", [paragraph("Rename every photo by date."), code("mv a.jpg b.jpg")], { tags: ["workshop"] }),
  note("note-quote", "2026-12-18T09:00:00.000Z", [paragraph("The heron is back on the canal."), sourcedQuote("Patience is the whole method.", "A field guide")]),
  note("note-kettle", "2026-12-16T09:00:00.000Z", [paragraph("The kettle takes four minutes.")]),
  note("note-notebook", "2026-12-14T09:00:00.000Z", [paragraph("A year of paper notebooks.")], { tags: ["workshop"] }),
  note("note-list", "2026-12-12T09:00:00.000Z", [paragraph("Things to fix this week.")]),
  note("note-pinned", "2026-12-01T09:00:00.000Z", [paragraph("Forty-one books read this year.")], { pinned: 1 }),
];

/** Four to a page, so six notes make two pages of the list. */
const NOTES_PER_PAGE = 4;

/** The full golden site drawn with the theme, with or without the sample notes. */
export async function themeSiteWithNotes(theme: ThemeName, notes: InputEntry[] = SAMPLE_NOTES): Promise<(path: string) => string> {
  const input = GOLDEN_SITES.full!();
  const reading = { ...input.settings.reading, postsPerPage: NOTES_PER_PAGE, home: [...input.settings.reading.home, { kind: "notes" as const, count: 3 }] };
  const settings = { ...input.settings, reading, appearance: { ...input.settings.appearance, theme } };
  const site = await renderSite({ ...input, settings, entries: [...input.entries, ...notes] }, async () => null);
  return (path: string): string => {
    const file = site.files.get(path);
    if (!file) throw new Error(`No page at ${path}`);
    return typeof file.body === "string" ? file.body : new TextDecoder().decode(file.body);
  };
}

const mainOf = (page: string): string => page.slice(page.indexOf("<main"), page.lastIndexOf("</main>"));
const h1Count = (page: string): number => page.match(/<h1[\s>]/g)?.length ?? 0;

/** Markup that only this theme's own notes templates draw: the notes list, a note's page and the home block. */
export interface ThemeNotesMarkup {
  list: string;
  note: string;
  home: string;
}

export function checkThemeNotes(theme: ThemeName, markup: ThemeNotesMarkup): void {
  describe(`${theme} notes`, () => {
    it("draws the notes list with its own markup, the pinned note first, the quote's source, Copy and the pages", async () => {
      const page = await themeSiteWithNotes(theme);
      const list = mainOf(page("/notes"));
      expect(h1Count(page("/notes"))).toBe(1);
      expect(list).toContain(markup.list);
      expect(list).toMatch(/<ol class="[^"]*\bnote-cards\b/);
      expect(list.indexOf("Forty-one books")).toBeGreaterThan(-1);
      expect(list.indexOf("Forty-one books")).toBeLessThan(list.indexOf("Rename every photo"));
      expect(list).toContain("Pinned");
      expect(list).toContain("<figcaption>A field guide</figcaption>");
      expect(list).toContain('class="copy" data-copy');
      expect(list).toContain('href="/tag/workshop"');
      expect(list).toContain('href="/notes/page/2"');
      const second = mainOf(page("/notes/page/2"));
      expect(second).toContain("A year of paper notebooks.");
      expect(second).toContain('href="/notes"');
    });

    it("draws a note's page with its own markup, one hidden heading and links to the notes either side", async () => {
      const page = await themeSiteWithNotes(theme);
      const note = page("/notes/note-quote");
      expect(h1Count(note)).toBe(1);
      expect(mainOf(note)).toContain(markup.note);
      expect(mainOf(note)).toContain("Patience is the whole method.");
      expect(mainOf(note)).toContain('href="/notes/note-kettle"');
      expect(mainOf(note)).toContain('href="/notes/note-snippet"');
    });

    it("draws the home page's Notes block with its own markup and a link to all notes", async () => {
      const home = mainOf((await themeSiteWithNotes(theme))("/"));
      const block = home.slice(home.indexOf(markup.home));
      expect(home).toContain(markup.home);
      // The link's words follow the theme ("All notes", "View all", "All"); its address is the list.
      expect(block).toMatch(/<a\b[^>]*href="\/notes"/);
      expect(block.indexOf("Forty-one books")).toBeLessThan(block.indexOf("Rename every photo"));
    });

    it("draws no notes list and no Notes block when the site has no notes", async () => {
      const pageAt = await themeSiteWithNotes(theme, []);
      expect(() => pageAt("/notes")).toThrow("No page at /notes");
      expect(mainOf(pageAt("/"))).not.toMatch(/class="[^"]*\bnote-cards\b/);
    });
  });
}

/**
 * A section list puts its pinned posts in list.pinned and leaves them out of list.years, so a theme
 * that lists by year has to draw the pinned group itself, or a pinned post vanishes from its section.
 */
export function checkPinnedGroupInYearList(theme: ThemeName): void {
  it("keeps a pinned post on its section's year list, in a pinned group before the years", async () => {
    const input = GOLDEN_SITES.full!();
    const entries = input.entries.map((entry) => (entry.path === "/first-post" ? { ...entry, pinned: 1 } : entry));
    const settings = { ...input.settings, appearance: { ...input.settings.appearance, theme } };
    const site = await renderSite({ ...input, settings, entries }, async () => null);
    const list = mainOf(String(site.files.get("/blog")?.body ?? ""));
    expect(list.match(/href="\/first-post"/g)?.length).toBe(1);
    expect(list.indexOf("Pinned")).toBeGreaterThan(-1);
    expect(list.indexOf('href="/first-post"')).toBeLessThan(list.indexOf('href="/second-post"'));
  });
}
