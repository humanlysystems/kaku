// What the admin's screens say about the state they show: the import's Done screen, the files the site
// has, the places a theme gives the header menu, and which entries can go to the trash.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, installFakeDocument } from "./fake-dom";

const { body } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: () => null, querySelectorAll: () => [], activeElement: null });
Object.assign(globalThis, { HTMLElement: FakeElement, location: { pathname: "/ctrl", search: "", origin: "https://site.example", host: "site.example" } });
beforeAll(() => void vi.stubGlobal("window", globalThis));
beforeEach(() => body.replaceChildren());

const view = (status: string, items: object, more: { retried?: boolean; images?: object; redirects?: object; lists?: object } = {}) => ({
  import: { id: "i1", source: "wordpress", status, startedAt: null, finishedAt: null, error: null },
  found: { oldOrigin: "https://old.example", posts: { published: 3, drafts: 0 }, pages: { published: 1, drafts: 0 }, comments: 0, skipped: [] },
  report: {
    items: { posts: 3, pages: 1, live: 4, publishedPosts: 0, publishedPages: 0, ...items },
    retried: more.retried ?? false,
    tags: 0,
    tagsTrimmed: 0,
    sections: { existing: [], created: [] },
    comments: 0,
    commentsSkipped: [],
    images: { total: 0, copied: 0, bytes: 0, failed: [], failedByReason: {}, ...more.images },
    redirects: { items: 0, categories: 0, inactive: 0, list: [], ...more.redirects },
    changed: [],
    unreadable: [],
    drafted: [],
    ...more.lists,
  },
});
const done = async (state: object): Promise<FakeElement> => (await import("#admin/components/import-done")).doneScreen(state) as FakeElement;

describe("an import's Done screen", () => {
  it("says what is live by what was published, not by what was meant to be", async () => {
    const says = async (state: object) => (await done(state)).querySelector(".imp-done")!.textContent!;
    expect(await says(view("done", { publishedPosts: 3, publishedPages: 1 }))).toContain("Import finished");
    expect(await says(view("done", { publishedPosts: 3, publishedPages: 1 }))).toContain("The published ones are live on your site.");
    expect(await says(view("done", { live: 0 }))).not.toContain("live");
    expect(await says(view("stopped", {}))).toContain("Nothing went live; they are drafts.");
    expect(await says(view("failed", { publishedPosts: 2 }))).toContain("Some may already be live; the rest are drafts.");
    const retried = await says(view("done", { publishedPosts: 1 }, { retried: true }));
    expect(retried).toContain("Images copied");
    expect(retried).toContain("Posts that were drafts are still drafts.");
    expect(await says(view("done", { publishedPosts: 3, publishedPages: 1 }, { retried: true }))).toContain("Import finished");
  });

  it("offers Try again only when the server takes it", async () => {
    const images = { total: 1, failed: [{ url: "https://old.example/a.png", usedIn: "Notes", reason: "timeout" }], failedByReason: { timeout: 1 } };
    const retry = async (status: string) => {
      const screen = await done(view(status, {}, { images }));
      return [screen.querySelectorAll("button").find((button) => button.textContent === "Try again")!.hasAttribute("disabled"), screen.textContent!.includes("Try again puts back")];
    };
    expect(await retry("stopped")).toEqual([false, true]);
    expect(await retry("failed")).toEqual([true, false]);
  });

  it("speaks of one post as one", async () => {
    const says = async (titles: string[]) => (await done(view("done", {}, { redirects: { items: titles.length }, lists: { changed: titles, unreadable: titles, drafted: titles.map((title) => ({ title, reason: "members" })) } }))).textContent!;
    const one = await says(["Harbour"]);
    for (const text of ["1 post or page", "It was for members", "cannot run them. The rest is as it was.", "Its text could not be read, or is longer than the editor takes, so it came in empty."]) expect(one).toContain(text);
    const two = await says(["Harbour", "Hills"]);
    for (const text of ["2 posts and pages", "They were for members", "The rest of each one is as it was.", "so they came in empty."]) expect(two).toContain(text);
  });

  it("names what an earlier import had added, and stays silent for an import made before Kaku kept that list", async () => {
    const state = view("done", {});
    expect((await done(state)).textContent).not.toContain("already here");
    const again = { ...state, found: { ...state.found, alreadyHere: { count: 3, titles: ["Harbour", ""] } } };
    const text = (await done(again)).textContent!;
    for (const part of ["Skipped, 3 items", "3 already here", "They were left as they are.", "Harbour", "(untitled)", "and 1 more"]) expect(text).toContain(part);
    const chosen = (await done({ ...state, found: { ...state.found, leftOut: ["Draft strategy"] } })).textContent!;
    for (const part of ["Skipped, 1 item", "1 left out", "You chose to leave these out", "Draft strategy"]) expect(chosen).toContain(part);
  });

  it("counts all images that were not copied, with a row for each reason and what the list leaves out", async () => {
    const listed = [{ url: "https://old.example/a.png", usedIn: "Notes", reason: "not_found" }];
    const screen = await done(view("done", {}, { images: { total: 7, copied: 0, failed: listed, failedByReason: { not_found: 5, not_in_file: 2 } } }));
    expect(screen.textContent).toContain("7 images were not copied");
    expect(screen.textContent).toContain("and 4 more");
    expect(screen.textContent).toContain("Not found in the export file.");
    const packed = await done(view("done", {}, { images: { total: 2, failed: [], failedByReason: { not_in_file: 2 } } }));
    expect(packed.querySelectorAll("button").find((button) => button.textContent === "Try again")!.hasAttribute("disabled")).toBe(true);
  });

  it("says which redirects a stopped import left inactive", async () => {
    const says = async (redirects: object) => (await done(view("stopped", {}, { redirects }))).textContent!;
    expect(await says({ items: 3, inactive: 3 })).toContain("These redirects are not active, because the import stopped before they were published.");
    expect(await says({ items: 3, inactive: 1 })).toContain("1 of these redirects is not active, because the import stopped before it was published.");
    expect(await says({ items: 1, inactive: 1 })).toContain("This redirect is not active, because the import stopped before it was published.");
    expect(await says({ items: 3 })).toContain("Old links reach the new addresses");
  });
});

describe("the files under Settings › SEO", () => {
  it("are the ones the site has, also after llms.txt is turned off", async () => {
    const { seoTab } = await import("#admin/components/settings-seo");
    const seo = { searchTitle: "", defaultDescription: "", shareImageMediaId: null, answerEngines: true, trainingCrawlers: false, noindex: false, llmsTxt: true, llmsSummary: "", googleVerification: "", bingVerification: "" };
    const tab = seoTab({ seo, general: { title: "Site", tagline: "", contactEmail: "" } });
    const files = () => (tab.element as FakeElement).querySelector(".set-files")!.querySelectorAll("li").map((file) => file.textContent);
    expect(files()).toEqual(["/sitemap.xml", "/robots.txt", "/feed.xml", "/rss.xml", "/llms.txt", "/llms-full.txt"]);
    const withContact = seoTab({ seo: { ...seo, llmsTxt: false }, general: { title: "Site", tagline: "", contactEmail: "me@site.example" } });
    expect((withContact.element as FakeElement).querySelector(".set-files")!.textContent).toBe("/sitemap.xml/robots.txt/feed.xml/rss.xml/.well-known/security.txt");
    vi.stubGlobal("fetch", async () => Response.json({ settings: { seo } }));
    const switches = (tab.element as FakeElement).querySelectorAll("input").filter((field) => field.getAttribute("role") === "switch");
    expect(switches).toHaveLength(4);
    switches[3]!.checked = false;
    expect(await tab.save(new FakeElement("button") as never)).toBe(true);
    expect(files()).not.toContain("/llms.txt");
  });
});

describe("Appearance › Menus", () => {
  it("offers only the places the theme draws, on the place it really uses", async () => {
    const [{ menusTab }, { THEMES }] = await Promise.all([import("#admin/components/appearance-menus-tab"), import("#admin/components/appearance-themes")]);
    const store = (name: string, menuPlacement: string) => ({ appearance: { theme: name, menuPlacement, footerText: "", showCredit: true, showSocial: true }, theme: THEMES.find((theme) => theme.name === name)!, sections: [], menus: { header: [], footer: [] }, saved: { socialNetworks: [] }, onChange: () => undefined, change: () => undefined });
    const places = (tab: FakeElement) => tab.querySelector(".seg")!.querySelectorAll("input").map((field) => [field.value, field.checked]);
    const byline = menusTab(store("byline", "left")) as FakeElement;
    expect(places(byline)).toEqual([["top", true], ["off", false]]);
    expect(byline.textContent).toContain("Places in Byline: top only.");
    expect(byline.textContent).toContain("Byline puts the header menu across the top");
    expect(places(menusTab(store("index", "top")) as FakeElement)).toEqual([["left", false], ["right", true], ["off", false]]);
    expect(places(menusTab(store("minimal", "off")) as FakeElement).map(([place]) => place)).toEqual(["top", "left", "right", "off"]);
  });
});

describe("the editor's menu", () => {
  it("offers the trash only for a draft, as the server refuses anything else", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const labels = (status: string) => {
      const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { status }, revisionCount: 0, writing: { typeChoice: () => ({ label: "Use website typography" }) } }) as unknown as { menuEntries: () => { label: string }[] };
      return editor.menuEntries().map((entry) => entry.label);
    };
    expect(labels("draft")).toEqual(["Preview", "Use website typography", "Revisions", "Move to trash…"]);
    expect(labels("scheduled")).toEqual(["Preview", "Use website typography", "Revisions", "Unpublish…"]);
    expect(labels("published")).toEqual(["Preview", "Use website typography", "Revisions", "Copy link", "Unpublish…"]);
  });
});
