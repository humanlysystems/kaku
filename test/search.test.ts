// Site search (SettingsReadingSearch mockup, and the Minimal search screens): stems, the index each
// publish builds, the /search page the Worker answers, and the live search script's words.

import { describe, expect, it } from "vitest";
import { SEARCH_LIMITS } from "../src/config";
import { DEFAULT_SETTINGS, type SettingsGroups } from "../src/db/settings";
import { searchBoxHtml, searchPageHtml, siteSearchData } from "../src/render/search";
import { wholeText } from "../src/render/generated";
import { searchIndexFile, coversText, parseSearchIndex, searchPage } from "../src/search/index";
import { LIVE_RESULTS, liveStatus } from "../src/search/script";
import { type SearchIndex, searchTools } from "../src/search/tools";
import type { PublishedEntry, SectionInfo } from "../src/render/types";
import { paragraph, stored } from "./body";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const tools = searchTools();

const entry = (overrides: Partial<PublishedEntry>): PublishedEntry => ({ type: "post", path: "/a", section: "/blog", title: "A", subtitle: "", text: "", excerpt: "", tags: [], publishedAt: "2026-01-01T00:00:00.000Z", ...overrides }) as PublishedEntry;
const sections = [{ path: "/blog", name: "Writing", type: "post" }, { path: "/work", name: "Projects", type: "project" }] as SectionInfo[];
const indexOf = (entries: PublishedEntry[], covers = DEFAULT_SETTINGS.reading.search.covers): SearchIndex => JSON.parse(wholeText(searchIndexFile(entries, sections, { enabled: true, covers }, (iso) => iso.slice(0, 10))));

describe("stems", () => {
  it("finds walk in walking, walked and walks, and leaves short words alone", () => {
    for (const word of ["walk", "walks", "walking", "walked"]) expect(tools.stemWord(word)).toBe("walk");
    expect(["stories", "running", "stopped", "boxes", "wishes", "glass", "bus", "this", "was"].map(tools.stemWord)).toEqual(["story", "run", "stop", "box", "wish", "glass", "bus", "this", "was"]);
  });

  it("reads words without case or accents", () => expect(tools.wordsOf("Café, CRÈME and naïve!")).toEqual(["cafe", "creme", "and", "naive"]));
});

describe("the index", () => {
  const entries = [
    entry({ type: "page", path: "/about", title: "About", text: "I walk a lot.", publishedAt: "2026-05-01T00:00:00.000Z" }),
    entry({ path: "/old", title: "Older walks", text: "Hills.", publishedAt: "2026-01-01T00:00:00.000Z" }),
    entry({ path: "/new", title: "Harbour", text: "We were walking by the harbour.", publishedAt: "2026-04-01T00:00:00.000Z" }),
    entry({ type: "project", path: "/work/map", section: null, title: "Walking map", text: "A map." }),
  ];

  it("lists posts newest first, then the rest, with their section and date", () => {
    const index = indexOf(entries);
    expect(index.entries.map((item) => item.p)).toEqual(["/new", "/old", "/about", "/work/map"]);
    expect(index.entries.map((item) => item.s)).toEqual(["Writing", "Writing", "Page", "Projects"]);
    expect(index.entries[0]?.d).toBe("2026-04-01");
    expect(index.entries[2]?.d).toBe("");
  });

  it("holds only what search covers", () => expect(indexOf(entries, ["post"]).entries.map((item) => item.p)).toEqual(["/new", "/old"]));

  it("cuts a long text at a word for the excerpt", () => {
    const long = indexOf([entry({ text: "word ".repeat(200) })]).entries[0]!.e;
    expect(long.length).toBeLessThanOrEqual(SEARCH_LIMITS.excerptChars + 1);
    expect(long.endsWith("word…")).toBe(true);
  });

  it("ranks title matches first and needs every word of the query", () => {
    const page = searchPage(indexOf(entries), "walk", ["post", "page", "project"]);
    expect(page.results.map((item) => item.path)).toEqual(["/old", "/work/map", "/new", "/about"]);
    expect(searchPage(indexOf(entries), "walking harbour", ["post"]).results.map((item) => item.path)).toEqual(["/new"]);
  });

  it("marks the words that matched and escapes the rest", () => {
    const index = indexOf([entry({ title: "Walks <b>& talks</b>", text: "" })]);
    expect(String(searchPage(index, "walking", ["post"]).results[0]?.title)).toBe("<mark>Walks</mark> &#60;b&#62;&#38; talks&#60;/b&#62;");
  });

  it("limits the query's length and the number of results", () => {
    const many = indexOf(Array.from({ length: SEARCH_LIMITS.results + 5 }, (_, index) => entry({ path: `/p${index}`, title: "Fog" })));
    const page = searchPage(many, `fog ${"x".repeat(500)}`, ["post"]);
    expect(page.query.length).toBe(SEARCH_LIMITS.queryChars);
    expect(searchPage(many, "fog", ["post"])).toMatchObject({ total: SEARCH_LIMITS.results + 5 });
    expect(searchPage(many, "fog", ["post"]).results).toHaveLength(SEARCH_LIMITS.results);
  });

  it("reads back only an index it understands", () => {
    expect(parseSearchIndex(JSON.stringify(indexOf(entries)))?.entries).toHaveLength(4);
    expect(parseSearchIndex('{"v":2,"c":[],"entries":[]}')).toBeNull();
    expect(parseSearchIndex("not json")).toBeNull();
  });
});

describe("search page and box", () => {
  it("words what search covers", () => expect([coversText(["post"]), coversText(["post", "page"]), coversText(["post", "page", "project"])]).toEqual(["posts", "posts and pages", "posts, pages and projects"]));

  it("draws results, an empty note and the form alone", () => {
    const index = indexOf([entry({ title: "Harbour fog", path: "/fog" })]);
    const results = String(searchPageHtml(searchPage(index, "fog", ["post"])));
    expect(results).toContain("<h2 id=\"search-results-title\">1 result for “fog”</h2>");
    expect(results).toContain('<li><a href="/fog">Harbour <mark>fog</mark></a><span class="search-result-meta">Writing · <time>2026-01-01</time></span>');
    expect(String(searchPageHtml(searchPage(index, "salt marsh", ["post", "page"])))).toContain("Try one word, such as “salt”, or check the spelling. Search looks at titles and the text of posts and pages.");
    expect(String(searchPageHtml(searchPage(index, "", ["post"])))).not.toContain("search-results");
  });

  it("gives themes the search box only while search is on and covers something", () => {
    expect(siteSearchData({ enabled: false, covers: ["post"] })).toBeUndefined();
    expect(siteSearchData({ enabled: true, covers: [] })).toBeUndefined();
    expect(String(searchBoxHtml(siteSearchData(DEFAULT_SETTINGS.reading.search)))).toContain('<form action="/search" method="get" role="search">');
  });

  it("counts live results the way the box reads them out", () => {
    expect(liveStatus(0, "fog", 0).status).toBe("No results for “fog”.");
    expect(liveStatus(1, "fog", 1).status).toBe("1 result.");
    expect(liveStatus(12, "fog", LIVE_RESULTS).status).toBe(`12 results. Showing the first ${LIVE_RESULTS}.`);
  });
});

describe("Settings › Reading › Search", () => {
  const readReading = async (cookie: string) => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.reading;
  const saveReading = (cookie: string, body: object) => call("/ctrl/api/settings/reading", { method: "PUT", cookie, body });

  it("is on for posts, pages and projects by default, stores what it covers in order, and refuses the rest", async () => {
    const cookie = await signedInAs("search-settings@site.example", "owner");
    const reading = await readReading(cookie);
    expect(reading.search).toEqual({ enabled: true, covers: ["post", "page", "project"] });
    expect((await saveReading(cookie, { ...reading, search: { enabled: true, covers: ["project", "post"] } })).status).toBe(200);
    expect((await readReading(cookie)).search.covers).toEqual(["post", "project"]);
    expect((await saveReading(cookie, { ...reading, search: { enabled: true, covers: ["comment"] } })).status).toBe(400);
    expect((await saveReading(cookie, { ...reading, search: { enabled: true, covers: [] } })).status).toBe(400);
    expect((await saveReading(cookie, { ...reading, search: { enabled: false, covers: [] } })).status).toBe(200);
    expect((await saveReading(cookie, { ...reading, search: DEFAULT_SETTINGS.reading.search })).status).toBe(200);
  });
});

describe("/search", () => {
  it("answers a query from the live site version without scripts, and is gone while search is off", async () => {
    const cookie = await signedInAs("search-route@site.example", "owner");
    await publishEntry(cookie, "post", "quiet-harbour", { title: "Quiet harbour", body_json: stored(paragraph("We were walking along the water.")) });
    await settleSite();

    const page = await call("/search?q=walks");
    expect(page.status).toBe(200);
    expect(page.headers.get("Cache-Control")).toBe("no-cache");
    expect(page.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    const html = await page.text();
    expect(html).toContain('<a href="/quiet-harbour">Quiet harbour</a>');
    expect(html).toContain("<mark>walking</mark>");
    expect(html).toContain('<meta name="robots" content="noindex">');
    // Not indexed, so not offered to search engines either.
    const sitemap = await (await call("/sitemap.xml")).text();
    expect(sitemap).toContain("/quiet-harbour</loc>");
    expect(sitemap).not.toContain("/search</loc>");
    expect(await (await call("/search?q=lighthouse")).text()).toContain("No results for “lighthouse”");
    expect(await (await call("/search")).text()).toContain('<form class="search-form"');
    const index = await call("/search-index.json");
    expect(parseSearchIndex(await index.text())?.entries.some((item) => item.p === "/quiet-harbour")).toBe(true);
    expect((await call("/search?q=x", { method: "POST" })).status).toBe(405);
    // "$'" and "$&" in a query are text, never replacement patterns that copy the page into itself.
    const dollar = await (await call(`/search?q=${encodeURIComponent("$' $&")}`)).text();
    expect(dollar.match(/<\/html>/g)?.length).toBe(1);
    expect(dollar).toContain("$&#39; $&amp;");

    const reading = ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.reading;
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...reading, search: { enabled: false, covers: reading.search.covers } } })).status).toBe(200);
    await settleSite();
    expect((await call("/search?q=walks")).status).toBe(404);
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...reading, search: DEFAULT_SETTINGS.reading.search } })).status).toBe(200);
    await settleSite();
  });
});
