// The full golden sample site with notes added: a pinned quote with its source, a code snippet, tags
// and enough notes for a second page of the notes list, and a Notes block on the home page after the
// latest posts.
// The theme tests render /notes, a note page and the home page from it to check that each theme
// draws notes with its own templates rather than falling back to list.html and post.html, and check
// that a pinned post still shows on its section's list.

import { expect, it } from "vitest";
import type { ThemeName } from "../src/db/settings";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { settingsInTheme } from "../themes/manifests";
import { type BodyNode, paragraph, stored, words } from "./body";
import { GOLDEN_SITES } from "./theme-golden-sites";

type Publication = BuildInput["entries"][number];

const code = (text: string): BodyNode => ({ type: "code_block", content: [words(text)] });
const sourcedQuote = (text: string, source: string): BodyNode => ({ type: "blockquote", attrs: { source }, content: [paragraph(text)] });
const bold = (text: string): BodyNode => ({ type: "text", text, marks: [{ type: "strong" }] });

const note = (entryId: string, day: string, body: BodyNode[], extra: Partial<Publication> = {}): Publication => ({
  publicationId: `pub-${entryId}`,
  entryId,
  type: "note",
  path: `/notes/${entryId}`,
  title: "",
  section: null,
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
  author: "",
  published_at: `2026-12-${day}T09:00:00.000Z`,
  updated_at: `2026-12-${day}T09:00:00.000Z`,
  ...extra,
});

export const NOTE_ENTRIES: Publication[] = [
  note("n1pin", "02", [paragraph("Write the smallest version first. It is ", bold("easy to add"), " to something small.")], { pinned: 1, tags: ["writing"] }),
  note("n2code", "16", [paragraph("One line that fixes ragged headings:"), code("h1, h2 { text-wrap: balance; }")], { tags: ["css"] }),
  note("n3quote", "12", [paragraph("Said on the first morning of the course:"), sourcedQuote("Leave the trail better than you found it.", "A trail crew lead")], { tags: ["walking", "habits"] }),
  note("n4", "10", [paragraph("The library lends seed packets now. Three kinds of beans came home with me.")]),
  note("n5", "08", [paragraph("Finished the notebook started in March: 212 pages, mostly lists.")], { tags: ["writing"] }),
];

/** The full sample site with notes, four to a page, and a home page whose first block is Notes. */
export function notesSite(): BuildInput {
  const site = GOLDEN_SITES.full!();
  const [intro, latest, ...rest] = site.settings.reading.home;
  const reading = { ...site.settings.reading, postsPerPage: 4, home: [intro!, latest!, { kind: "notes" as const, count: 3 }, ...rest] };
  return { ...site, settings: { ...site.settings, reading }, entries: [...site.entries, ...NOTE_ENTRIES] };
}

/** The same site with no notes at all, for the empty notes list. */
export function noNotesSite(): BuildInput {
  const site = notesSite();
  return { ...site, entries: site.entries.filter((entry) => entry.type !== "note") };
}

/** The pages of `build` drawn with `theme`, by path. */
export async function notesPages(build: () => BuildInput, theme: ThemeName): Promise<Map<string, string>> {
  const input = build();
  const switched = settingsInTheme(input.settings, theme);
  // Switching themes swaps in the theme's default home blocks; the sample's Notes block is kept.
  const settings = { ...input.settings, ...switched, reading: { ...switched.reading, home: input.settings.reading.home } };
  const site = await renderSite({ ...input, settings }, async () => null);
  const pages = new Map<string, string>();
  for (const [path, file] of site.files) if (file.contentType.startsWith("text/html")) pages.set(path, String(file.body));
  return pages;
}

/** Markup only the theme's own notes templates write, so a fallback to list.html or post.html fails. */
export interface ThemeNotesMarkup {
  /** In notes.html, around the list of notes. */
  list: string;
  /** In the note page's older and newer links. */
  noteNav: string;
  /** In home.html's Notes block. */
  home: string;
}

const h1Count = (page: string): number => page.match(/<h1\b/g)?.length ?? 0;

/** Registers the notes checks for `theme` inside the calling describe block. */
export function checkThemeNotes(theme: ThemeName, markup: ThemeNotesMarkup): void {
  it("draws /notes with its own list: the pinned note first, quotes, code, tags and pages", async () => {
    const pages = await notesPages(notesSite, theme);
    const list = pages.get("/notes")!;
    expect(list, theme).toContain(markup.list);
    expect(h1Count(list), theme).toBe(1);
    expect(list).toContain("Pinned");
    expect(list.indexOf("easy to add")).toBeLessThan(list.indexOf("ragged headings"));
    expect(list).toContain('<figure class="quote">');
    expect(list).toContain("A trail crew lead");
    expect(list).toContain("data-copy");
    expect(list).toContain('href="/tag/walking"');
    expect(list).toContain('href="/notes/page/2"');
    expect(pages.get("/notes/page/2"), theme).toContain(markup.list);
  });

  it("draws a note page with its own older and newer links and one hidden h1", async () => {
    const pages = await notesPages(notesSite, theme);
    for (const path of ["/notes/n2code", "/notes/n3quote"]) {
      const page = pages.get(path)!;
      expect(h1Count(page), `${theme} ${path}`).toBe(1);
      expect(page, `${theme} ${path}`).toContain(markup.noteNav);
      expect(page, `${theme} ${path}`).toMatch(/class="[^"]*\bnt prose/);
    }
    expect(pages.get("/notes/n2code")).toContain("data-copy");
    expect(pages.get("/notes/n3quote")).toContain('<figure class="quote">');
  });

  it("draws the home page's Notes block with a link to every note", async () => {
    const home = (await notesPages(notesSite, theme)).get("/")!;
    expect(home, theme).toContain(markup.home);
    expect(h1Count(home), theme).toBe(1);
    expect(home).toContain('href="/notes"');
    expect(home).toContain('href="/notes/n2code"');
  });

  it("keeps the head of an empty notes list and draws no notes", async () => {
    const empty = (await notesPages(noNotesSite, theme)).get("/notes")!;
    expect(empty, theme).toContain("0 notes");
    expect(h1Count(empty), theme).toBe(1);
    expect(empty).not.toContain(markup.list);
  });
}

/** The full sample site with its oldest post pinned, which list data moves out of the year groups. */
export function pinnedPostSite(): BuildInput {
  const site = GOLDEN_SITES.full!();
  return { ...site, entries: site.entries.map((entry) => (entry.entryId === "p1" ? { ...entry, pinned: 1 } : entry)) };
}

/** Registers the check that a pinned post stays on its section's first page in `theme`. */
export function checkPinnedPostOnSectionList(theme: ThemeName): void {
  it("shows a pinned post at the top of its section's list", async () => {
    const pages = await notesPages(pinnedPostSite, theme);
    const first = pages.get("/blog")!;
    expect(first, theme).toContain('href="/first-post"');
    expect(first.indexOf('href="/first-post"'), theme).toBeLessThan(first.indexOf('href="/second-post"'));
  });
}
