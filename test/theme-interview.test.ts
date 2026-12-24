// The Interview theme (themes/interview/) on the golden sample sites, plus what is particular to its design.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { BuildInput, PublicationData } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";
import interviewPhotosCss from "../themes/interview/assets/photos.css?raw";
import interviewPhotoViewer from "../themes/interview/assets/scripts/photo-viewer.js?raw";
import { heading, paragraph, stored } from "./body";
import { checkThemeOnGoldenSites } from "./theme-site-checks";
import { checkThemeNotes } from "./theme-notes-checks";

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

// The built stylesheet: the test setup turns a stylesheet imported with ?raw into an empty string.
const interviewStyle = BUNDLED_THEMES.interview.css;

const QUESTIONS = stored(paragraph("Opening."), heading("How did you start?"), paragraph("By sweeping up."), heading("What did the first year teach you?"), paragraph("Patience."), heading("Why by hand?"), paragraph("The stone tells me."));

function buildInput(): BuildInput {
  const section = { layout: "", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  return {
    appliedSeq: 1,
    builtAt: "2026-12-21T00:00:00.000Z",
    origin: "https://example.com",
    adminPath: "/ctrl",
    settings: {
      general: { ...DEFAULT_SETTINGS.general, title: "Owner", tagline: "Long talks with makers.", intro: "I record conversations.", iconMediaId: "portrait" },
      reading: {
        ...DEFAULT_SETTINGS.reading,
        home: [{ kind: "intro" }, { kind: "latest", section: "/journal", count: 5 }, { kind: "latest", section: "/notes", count: 5 }],
        sections: [
          { ...section, type: "post", path: "/journal", name: "Journal", description: "Conversations and long reads." },
          { ...section, type: "post", path: "/notes", name: "Notes" },
        ],
      },
      seo: DEFAULT_SETTINGS.seo,
      appearance: { ...DEFAULT_SETTINGS.appearance, theme: "interview" },
    },
    menus: { header: [{ label: "Journal", url: "/journal", children: [] }, { label: "Notes", url: "/notes", children: [] }], footer: [] },
    entries: [
      publication({ entryId: "talk", type: "post", path: "/talk", section: "/journal", title: "Notes from the bench", subtitle: "A conversation with a joiner", excerpt: "On edges and patience.", category: "Conversation", tags: ["joinery"], body_json: QUESTIONS, published_at: "2026-12-18T09:00:00.000Z" }),
      publication({ entryId: "essay", type: "post", path: "/essay", section: "/journal", title: "Why twelves", category: "Long read", published_at: "2026-06-01T09:00:00.000Z" }),
      publication({ entryId: "note", type: "post", path: "/note", section: "/notes", title: "Paper notebooks", published_at: "2026-11-30T09:00:00.000Z" }),
    ],
    media: { portrait: { id: "portrait", url: "/media/portrait.jpg", alt: "At the bench, with the recorder running.", width: 800, height: 1000, variants: [], mime: "image/jpeg" } },
    redirects: [],
  };
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));
const pageOf = async (path: string) => textOf((await renderSite(buildInput(), async () => null)).files.get(path)?.body ?? "");
const mainOf = (page: string) => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("Interview theme", () => {
  checkThemeOnGoldenSites("interview");

  it("carries exact copies of the shared photo rules and full-screen view", () => {
    expect(interviewPhotosCss).toBe(sharedPhotosCss);
    expect(interviewPhotoViewer).toBe(sharedPhotoViewer);
    expect(interviewPhotoViewer.length).toBeGreaterThan(0);
    expect(interviewStyle).toContain(".gallery-grid .shot { aspect-ratio: 1 / 1; }");
  });

  it("opens the home page on grid paper: the tagline as its heading, the intro, the latest card and the site icon as the portrait", async () => {
    const main = mainOf(await pageOf("/"));
    expect(main).toContain('<h1 class="opening-title" id="opening-title">Long talks with makers.</h1>');
    expect(main).toContain('<p class="opening-intro">I record conversations.</p>');
    // The portrait's caption is the icon's description, so the picture itself carries an empty alt.
    expect(main).toContain('<span class="shot portrait-shot"><img src="/media/portrait.jpg" alt="" width="800" height="1000"');
    expect(main).toContain('<figcaption class="portrait-caption">At the bench, with the recorder running.</figcaption>');
    // The card quotes the newest post's first question and its excerpt, marked with its kind.
    expect(main).toContain('<article class="latest-card" aria-labelledby="latest-card-2" data-kind="Conversation joinery">');
    expect(main).toContain('<span class="speaker speaker-q" aria-hidden="true">Q</span><span class="exchange-question">How did you start?</span>');
    expect(main).toContain('<p class="latest-card-excerpt">On edges and patience.</p>');
  });

  it("lists each home section as dated rows with the category and reading time", async () => {
    const main = mainOf(await pageOf("/"));
    expect(main.match(/class="home-block home-latest"/g)).toHaveLength(2);
    expect(main).toContain('<p class="block-description">Conversations and long reads.</p>');
    expect(main).toContain('<span class="row-kind"><span>Conversation</span><span>1 min</span></span>');
    expect(main).toContain('<a class="pencil-link block-more" href="/journal">All journal</a>');
  });

  it("marks a post with its category and tags, links its section, and puts the contents and speaker key beside the text", async () => {
    const main = mainOf(await pageOf("/talk"));
    expect(main).toContain('<article class="post" data-kind="Conversation joinery">');
    expect(main).toContain('<p class="crumb"><a class="crumb-section" href="/journal">Journal</a><span class="crumb-subtitle">A conversation with a joiner</span></p>');
    expect(main).toContain('<p class="standfirst">On edges and patience.</p>');
    const side = main.slice(main.indexOf('<div class="entry-side">'), main.indexOf('<div class="entry-main">'));
    expect(side).toContain('class="contents"');
    expect(side).toContain('<a href="#how-did-you-start">How did you start?</a>');
    expect(side).toContain('<dt class="speaker speaker-q">Q</dt><dd>Owner, asking</dd>');
    // The newest post has no newer one, so the second link leads back to its section.
    expect(main).toContain('<a class="post-nav-newer" href="/journal"><span class="post-nav-label">Back to</span><span class="post-nav-title">Journal</span></a>');
  });

  it("draws the speaker gutter only in conversations, and prints every photo in one ink", () => {
    const conversation = ':is([data-kind~="conversation" i], [data-kind~="conversations" i], [data-kind~="interview" i], [data-kind~="interviews" i])';
    expect(interviewStyle).toContain(`${conversation} .prose > h2::before { content: "Q"; content: "Q" / "";`);
    expect(interviewStyle).toContain(`${conversation} .prose > h2 + p::before { content: "A"; content: "A" / "";`);
    expect(interviewStyle).toContain(`${conversation} .speaker-key { display: grid; }`);
    expect(interviewStyle).toMatch(/\.speaker-key \{ display: none;/);
    expect(interviewStyle).toContain(".shot img { filter: grayscale(1) contrast(1.08); mix-blend-mode: screen; }");
  });

  it("hides nothing behind scripts but the loading frame's own states", () => {
    // Comments are left out: they name files such as photo-viewer.js.
    expect(interviewStyle.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/\.js\s+(?!\.shot)/);
  });
});

checkThemeNotes("interview", { list: '<div class="sheet list-sheet notes-page">', note: '<article class="post note-entry">', home: '<section class="home-block home-notes"' });
