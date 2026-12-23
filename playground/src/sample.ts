// The sample site every copy starts with: two people, a journal, notes, projects, pages, comments
// and messages. Dates are counted back from the moment the copy starts, so the site never looks old.

import { DAY_MS, HOUR_MS } from "../../src/config";
import { sampleKey } from "./local-r2";

interface BodyNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: BodyNode[];
  text?: string;
}

const words = (text: string): BodyNode[] => [{ type: "text", text }];
const p = (text: string): BodyNode => ({ type: "paragraph", content: words(text) });
const h2 = (text: string): BodyNode => ({ type: "heading", attrs: { level: 2 }, content: words(text) });
const quote = (text: string): BodyNode => ({ type: "blockquote", content: [p(text)] });
const photo = (name: PictureName, caption: string): BodyNode => ({ type: "image", attrs: { src: `/${sampleKey(name)}`, alt: PICTURES[name], caption } });
const body = (...blocks: BodyNode[]): string => JSON.stringify({ type: "doc", content: blocks });

/** Each sample picture and its alt text. Files are in playground/assets/_playground/media. */
export const PICTURES = {
  "valley-morning": "Pale hills under a low morning sun",
  "harbour-dusk": "Dark ridges under an orange and violet sky",
  "green-hills": "Layered green hills in light mist",
  "coast-path": "An island in calm blue water at noon",
  "desert-light": "Sand dunes under a warm hazy sun",
  "night-ridge": "Mountains at night under a full moon",
  "still-water": "Grey hills across still water",
  "red-dunes": "Red dunes at sunset",
  "forest-ridge": "Wooded ridges fading into haze",
  "winter-shore": "A lilac shore in winter light",
} as const;
export type PictureName = keyof typeof PICTURES;

/** Every sample picture is this size. */
export const PICTURE_SIZE = { width: 1200, height: 1400, smallWidth: 600 } as const;

export const OWNER = { id: "owner", name: "Asha Rao", email: "asha@yoursite.example", role: "owner", passkeys: ["MacBook Pro", "iPhone"] } as const;
export const EDITOR = { id: "editor", name: "Ben Ito", email: "ben@yoursite.example", role: "editor", passkeys: ["Pixel 8"] } as const;

export const GENERAL = {
  title: "Your Site",
  tagline: "Long walks, slow mornings and things made by hand",
  ownerName: OWNER.name,
  intro: "I write about slow mornings, long walks and the tools behind the work. This is where the longer notes live.",
  social: { github: "yoursite", mastodon: "@asha@mastodon.example", instagram: "yoursite" },
};

const section = (path: string, name: string, type: "post" | "project", layout: string, showCovers = true) => ({ path, name, type, layout, layoutOptions: {}, perPage: null, showCovers, showExcerpts: true, showDates: type === "post" });
export const SECTIONS = [section("/journal", "Journal", "post", "alternating"), section("/notes", "Notes", "post", "photo-grid", false), section("/work", "Work", "project", "photo-grid")];
// Intro first, as on a new install, then the latest posts and the work.
export const HOME = [{ kind: "intro" }, { kind: "latest", section: "/journal", count: 5 }, { kind: "projects", section: "/work" }];
export const THEME = "iki";

const link = (label: string, url: string) => ({ label, url, children: [] });
export const MENUS = {
  header: [link("Journal", "/journal"), link("Notes", "/notes"), link("Work", "/work"), link("About", "/about"), link("Contact", "/contact")],
  footer: [link("Now", "/now"), link("Contact", "/contact"), link("Feed", "/feed.xml")],
};

export interface SampleEntry {
  type: "post" | "page" | "project";
  /** Copied into the save as they are: title, body and the rest of the working copy. */
  fields: Record<string, unknown>;
  cover?: PictureName;
  publish: { daysAgo: number } | { inDays: number } | null;
}

const slugOf = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
type PostOptions = Partial<{ section: string; category: string; tags: string[]; cover: PictureName; excerpt: string; pinned: boolean }>;

function post(title: string, publish: SampleEntry["publish"], { cover, ...options }: PostOptions, ...blocks: BodyNode[]): SampleEntry {
  return { type: "post", cover, publish, fields: { title, slug: slugOf(title), section: "/journal", tags: [], ...options, body_json: body(...blocks) } };
}
const page = (title: string, daysAgo: number, ...blocks: BodyNode[]): SampleEntry => ({ type: "page", publish: { daysAgo }, fields: { title, slug: slugOf(title), body_json: body(...blocks) } });
const project = (order: number, title: string, line: string, group: string, cover: PictureName, ...blocks: BodyNode[]): SampleEntry => ({
  type: "project",
  cover,
  publish: { daysAgo: 60 + order },
  fields: { title, slug: slugOf(title), menu_order: order, body_json: body(...blocks), fields: { line, group, status: "active", ownPage: true, iconMediaId: null, links: [] } },
});

export const COMMENTED_POST = "Notes on slow mornings";

export const ENTRIES: SampleEntry[] = [
  post(
    COMMENTED_POST,
    { daysAgo: 1 },
    { cover: "desert-light", category: "Life", tags: ["mornings", "writing"], excerpt: "What changed when I stopped reaching for my phone first." },
    p("For most of this year the first thing I touched in the morning was a screen. By the time the kettle boiled I had read three headlines and two messages that could have waited until noon."),
    p("So I tried something smaller than a habit: one hour with a notebook, a window and nothing that asks for a reply. The day did not get longer, but it started slower."),
    h2("What the hour is for"),
    p("Not much, on purpose. I write down what I can see from the window, what I am worried about, and one thing I want to finish before lunch."),
    quote("The day did not get longer, but it started slower."),
    p("Some mornings the page has four lines on it. Some mornings it has one. Both count."),
    photo("valley-morning", "The view on a clear day"),
    p("I missed eleven mornings in three months. Missing one turned out to be fine. Missing three in a row was the thing to watch for."),
  ),
  post(
    "Walking the coast path in five days",
    { daysAgo: 6 },
    { cover: "coast-path", category: "Travel", tags: ["walking"], excerpt: "Five stages, mostly wet, all worth it." },
    p("The path runs for eighty kilometres and is never more than a field away from the water. I walked it in five stages with one bag and a map that was wrong twice."),
    h2("The wet part"),
    p("It rained on the first three days. After an hour you stop minding, and after two you start noticing things: the colour of slate, how gulls stand facing the wind."),
    photo("still-water", "Day three, between showers"),
    p("On the fourth day the sun came out at noon and everyone on the path said the same thing about it."),
  ),
  post(
    "The hills after dark",
    { daysAgo: 13 },
    { cover: "night-ridge", category: "Making", tags: ["photography"], excerpt: "A tripod, a flask and a long wait." },
    p("Night photographs are mostly waiting. You set the camera up while there is still light to see the knobs, and then you sit down."),
    p("I took six frames in four hours. One of them is the picture above. The other five are how I got it."),
  ),
  post(
    "Ten days with one bag",
    { daysAgo: 24 },
    { cover: "red-dunes", category: "Travel", tags: ["walking"], excerpt: "What I packed, and what I never took out." },
    p("I packed for ten days and wore about four days of it. Next time I am leaving the second jumper, the spare shoes and the book I was sure I would finish."),
    h2("What earned its place"),
    p("A scarf, a small torch, and a pencil. The pencil most of all: it works in the rain and nobody asks to borrow it."),
  ),
  post(
    "What the harbour sounds like at 4 a.m.",
    { daysAgo: 38 },
    { cover: "harbour-dusk", category: "Essays", excerpt: "Ropes, gulls and one early engine." },
    p("First the ropes. They creak in turns, as if they were counting the boats. Then the gulls, who have been awake all along and only now want you to know."),
    p("The first engine starts at ten to five. After that it is a working harbour, and you are in the way."),
  ),
  post("A year of paper notebooks", { daysAgo: 45 }, { section: "/notes", category: "Notes", excerpt: "Twelve notebooks, one pen, and the habits that stuck." }, p("One notebook a month, the same size every time. The rule that helped most was dating every page, even the bad ones."), p("I looked something up in them nine times this year. That is more than I ever did with the app.")),
  post("Small tools that do one thing", { daysAgo: 70 }, { section: "/notes", category: "Notes", excerpt: "A kitchen timer, a stapler, a bus timetable." }, p("My favourite tools have no settings. The kitchen timer has a dial. The stapler has a spring. You know within a second whether they worked.")),
  post("On keeping a reading list", { daysAgo: 102 }, { section: "/notes", category: "Reading", excerpt: "Shorter is better, and crossing out is allowed." }, p("The list got useful when I capped it at ten. To add a book I have to finish one, or admit I never will.")),
  post("A week of early starts", { inDays: 1 }, { cover: "forest-ridge", category: "Life", excerpt: "Up before the birds, for science." }, p("This post is scheduled, so visitors do not see it yet. Open Posts and look at its date.")),
  post("Try editing this draft", null, { category: "Notes", excerpt: "A draft that is yours to change." }, p("This is a draft. Click anywhere and type. Select a few words to make them bold, a link or a heading, and press Enter on an empty line to add a picture or a video."), p("Press Publish when you like it, then visit the site.")),
  page("About", 60, p("I am Asha. I live near the coast, walk a lot, and make small things out of wood, paper and film."), p("I started this site to keep the longer notes in one place that belongs to me."), photo("winter-shore", "The beach at the end of the road")),
  page("Now", 3, p("Reading two books about harbours. Planning a walk in the spring. Sanding a chair that has taken much longer than it should.")),
  page("Contact", 60, p("Write to me about walks, chairs or anything you read here.")),
  project(0, "Field Chair", "Oak and wool, made in a batch of twelve.", "Furniture", "still-water", p("A low chair for looking at things. Twelve were made, each a little different, all from the same tree.")),
  project(1, "Salt House", "A cottage by the water, kept simple.", "Interiors", "green-hills", p("Two rooms, one stove and a long bench under the window.")),
  project(2, "Low Light", "Hills at dusk, one frame each.", "Photography", "winter-shore", p("Thirty evenings, thirty photographs. No second tries.")),
];

const ago = (days: number, hours = 0): string => new Date(Date.now() - days * DAY_MS - hours * HOUR_MS).toISOString();
export const isoDaysAgo = ago;

export const comments = () => [
  { name: "Maya Lind", email: "maya@reader.example", body: "I tried this for a week. The notebook stayed, the phone is back. Trying again on Monday.", status: "approved", at: ago(0, 20) },
  { name: "Tom Okafor", email: "tom@reader.example", body: "What do you do in winter, when there is nothing to see from the window until eight?", status: "approved", at: ago(0, 9) },
  { name: "Ines Duarte", email: "ines@reader.example", body: "The line about missing three in a row is going on my fridge.", status: "waiting", at: ago(0, 2) },
];

export const messages = () => [
  { name: "Lena Moritz", email: "lena@reader.example", body: "A talk at our book club?\n\nWe meet once a month and would love to have you talk about the notebooks.", status: "new", at: ago(0, 3) },
  { name: "Ravi Kale", email: "ravi@reader.example", body: "The coast path\n\nWhich end did you start from? The bus only goes to one of them on Sundays.", status: "new", at: ago(1, 4) },
  { name: "Hana Sato", email: "hana@reader.example", body: "Loved the night photographs\n\nThe one with the ridge reminded me of home.", status: "read", at: ago(5) },
];
