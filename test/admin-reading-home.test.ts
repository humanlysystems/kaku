// Settings › Reading › "Your home page shows" against the real API (SettingsReading mockup): the three
// choices, blocks put in order from the keyboard, and Add block offering only what is not there yet.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";
import { call, publishEntry, signedInAs } from "./helpers";
import type { SettingsGroups } from "../src/db/settings";

const { body } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: (selector: string) => body.querySelector(selector), querySelectorAll: () => [] });
Object.assign(globalThis, {
  history: { state: null, pushState: () => undefined, replaceState: () => undefined },
  location: { pathname: "/ctrl/settings/reading", search: "", origin: "https://site.example", href: "https://site.example/ctrl/settings/reading" },
});

let apiModule: typeof import("#admin/api");
let reading: typeof import("#admin/components/settings-reading");
beforeAll(async () => {
  [apiModule, reading] = await Promise.all([import("#admin/api"), import("#admin/components/settings-reading")]);
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function openReadingAs(email: string, before?: (cookie: string, settings: SettingsGroups) => Promise<void>, waitForLookups = true) {
  const cookie = await signedInAs(email, "owner");
  apiModule.apiConfig.base = "/ctrl/api";
  vi.stubGlobal("fetch", (path: string, init: { method: string; body?: string }) => call(path, { method: init.method, cookie, ...(init.body ? { body: JSON.parse(init.body) as unknown } : {}) }));
  const readAll = async () => (await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups; theme: object };
  const readSettings = async () => (await readAll()).settings;
  if (before) await before(cookie, await readSettings());
  const tab = reading.readingTab(await readAll());
  if (waitForLookups) await settle();
  const root = tab.element as unknown as FakeElement;
  const save = () => tab.save!(new FakeElement("button") as unknown as never);
  return { root, save, readSettings };
}

const radio = (root: FakeElement, value: string) => root.querySelectorAll("input").find((input) => input.getAttribute("name") === "home-shows" && input.value === value)!;
const press = (element: FakeElement, key: string) => element.dispatchEvent(new FakeEvent("keydown", { key }));

describe("your home page shows", () => {
  it("saves the latest posts of a section as the home page", async () => {
    const { root, save, readSettings } = await openReadingAs("reading-home-latest@site.example");
    const latest = radio(root, "latest");
    latest.checked = true;
    latest.dispatchEvent(new FakeEvent("change"));
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.homeShows).toEqual({ kind: "latest", section: "/blog" });
  });

  it("moves a block with Space and the arrow keys, and saves the new order", async () => {
    const { root, save, readSettings } = await openReadingAs("reading-home-order@site.example");
    const handles = root.querySelectorAll("button.sort-handle");
    expect(handles.map((handle) => handle.dataset.name)).toEqual(["Intro", "Latest from Blog"]);
    press(handles[1]!, " ");
    press(handles[1]!, "ArrowUp");
    press(handles[1]!, " ");
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.home.map((block) => block.kind)).toEqual(["latest", "intro"]);
  });

  it("keeps a row held and moved from the keyboard in place when the pages arrive and the list redraws", async () => {
    const { root, save, readSettings } = await openReadingAs("reading-home-held@site.example", async (cookie, settings) => {
      const home = [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }];
      expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, home } })).status).toBe(200);
    }, false);
    const handles = root.querySelectorAll("button.sort-handle");
    press(handles[1]!, " ");
    press(handles[1]!, "ArrowUp");
    // The page and count lookups each take a round trip to the API before the list redraws.
    for (let turn = 0; turn < 20; turn += 1) await settle();
    expect(root.querySelectorAll("button.sort-handle").map((handle) => handle.dataset.name)).toEqual(["Latest from Blog", "Intro"]);
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.home.map((block) => block.kind)).toEqual(["latest", "intro"]);
  });

  it("saves a row moved from the keyboard where it is, while it is still held", async () => {
    const { root, save, readSettings } = await openReadingAs("reading-home-held-save@site.example", async (cookie, settings) => {
      const home = [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }];
      expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, home } })).status).toBe(200);
    });
    const handles = root.querySelectorAll("button.sort-handle");
    press(handles[1]!, " ");
    press(handles[1]!, "ArrowUp");
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.home.map((block) => block.kind)).toEqual(["latest", "intro"]);
  });

  it("keeps a row moved from the keyboard in place when another row is picked up", async () => {
    const { root, save, readSettings } = await openReadingAs("reading-home-two-picks@site.example", async (cookie, settings) => {
      const home = [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "notes", count: 3 }];
      expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, home } })).status).toBe(200);
    });
    const handles = root.querySelectorAll("button.sort-handle");
    press(handles[2]!, " ");
    press(handles[2]!, "ArrowUp");
    // Picking up another row settles the first where it now is.
    press(handles[0]!, " ");
    press(handles[0]!, " ");
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.home.map((block) => block.kind)).toEqual(["intro", "notes", "latest"]);
  });

  it("saves a static page home unchanged before the list of pages has loaded", async () => {
    let pageId = "";
    const { save, readSettings } = await openReadingAs(
      "reading-home-page-early@site.example",
      async (cookie, settings) => {
        pageId = await publishEntry(cookie, "page", "early-home");
        expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, homeShows: { kind: "page", entryId: pageId } } })).status).toBe(200);
      },
      false,
    );
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.homeShows).toEqual({ kind: "page", entryId: pageId });
  });

  it("saves the rest of Reading while the home page's static page is unpublished", async () => {
    let pageId = "";
    const { save, readSettings } = await openReadingAs("reading-home-page-gone@site.example", async (cookie, settings) => {
      pageId = await publishEntry(cookie, "page", "gone-home");
      expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, homeShows: { kind: "page", entryId: pageId } } })).status).toBe(200);
      const { entry } = (await (await call(`/ctrl/api/entries/${pageId}`, { cookie })).json()) as { entry: { version: number } };
      expect((await call(`/ctrl/api/entries/${pageId}/unpublish`, { cookie, body: { version: entry.version } })).status).toBe(200);
    });
    expect(await save()).toBe(true);
    expect((await readSettings()).reading.homeShows).toEqual({ kind: "page", entryId: pageId });
  });

  it("turns Add block off once every block the site can show is on the home page", async () => {
    const { root } = await openReadingAs("reading-home-full@site.example", async (cookie, settings) => {
      const home = [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 5 }, { kind: "notes", count: 3 }];
      expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, home } })).status).toBe(200);
    });
    const add = root.querySelectorAll("button").find((button) => button.textContent === "+ Add block")!;
    expect(add.disabled).toBe(true);
    expect(root.textContent).toContain("Every block is on the home page.");
  });
});

describe("unsaved changes in Settings", () => {
  it("count a new redirect only while it is typed and not yet added", async () => {
    await openReadingAs("reading-unsaved@site.example");
    const { session } = await import("#admin/session");
    const screen = (await import("#admin/screens/settings")).default;
    const page = (globalThis as unknown as { document: { querySelectorAll: (selector: string) => FakeElement[] } }).document;
    const { querySelectorAll } = page;
    const person = session.me;
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("HTMLInputElement", FakeElement);
    vi.stubGlobal("HTMLSelectElement", FakeElement);
    Object.assign(session, { me: { id: "asha", role: "owner" } });
    try {
      const holder = screen.render({ params: { tab: "reading" }, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => true }) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".rd-add")).not.toBeNull());
      page.querySelectorAll = () => holder.querySelectorAll("input").filter((input) => "unsent" in input.dataset);
      const type = (field: FakeElement, text: string) => {
        field.value = text;
        // The fake page has no bubbling, so every part around the field hears of it here.
        for (let part: FakeElement | null = field; part; part = part.parentNode as FakeElement | null) part.dispatchEvent(new FakeEvent("input", { target: field }));
      };
      const [from, to] = holder.querySelector(".rd-add")!.querySelectorAll("input");
      const asks = () => screen.leaveWarning!() !== null;
      const seen = [asks()];
      type(from!, "/old-page");
      type(to!, "/new-page");
      seen.push(asks());
      holder.querySelectorAll("button").find((one) => one.textContent === "Add redirect")!.click();
      await vi.waitFor(() => expect(from!.value).toBe(""));
      seen.push(asks());
      type(radio(holder, "latest"), "latest");
      seen.push(asks());
      expect(seen).toEqual([false, true, false, true]);
    } finally {
      page.querySelectorAll = querySelectorAll;
      session.me = person;
    }
  });
});

describe("the theme’s own home page (home-projects-guide mockup)", () => {
  const WORK = { path: "/work", name: "Work", type: "project", layout: "grid", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const own = [{ kind: "latest", section: "/blog", count: 3 }, { kind: "notes", count: 3 }];
  const withOwnHome = (extra: object = {}) => async (cookie: string, settings: SettingsGroups) => {
    const sections = [...settings.reading.sections.filter((section) => section.path !== "/work"), WORK];
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...settings.reading, sections, home: own, homeShows: { kind: "mix" }, ...extra } })).status).toBe(200);
  };
  const row = (root: FakeElement) => root.querySelector(".set-theme-home")!;
  const useIt = (root: FakeElement) => row(root).querySelector("button")!.click();
  const blocks = (root: FakeElement) => root.querySelectorAll("button.sort-handle").map((handle) => handle.dataset.name);
  const undo = () => body.querySelectorAll(".toast-undo").at(-1)!.click();

  it("offers the theme’s home page, names what is on it, and saves it only with Save changes", async () => {
    const { root, save, readSettings } = await openReadingAs("theme-home-use@site.example", withOwnHome());
    expect(row(root).hidden).toBe(false);
    expect(row(root).textContent).toBe("Minimal’s own home pageIntro, Latest from Blog, ProjectsUse it");
    useIt(root);
    expect(row(root).hidden).toBe(true);
    expect(blocks(root)).toEqual(["Intro", "Latest from Blog", "Projects from Work"]);
    expect(body.textContent).toContain("Your home page now follows Minimal. Save changes to put it on your site.");
    expect((await readSettings()).reading.home).toEqual(own);
    expect(await save()).toBe(true);
    // The owner’s number of posts stays.
    expect((await readSettings()).reading.home).toEqual([{ kind: "intro" }, { kind: "latest", section: "/blog", count: 3 }, { kind: "projects", section: "/work" }]);
  });

  it("picks Your own mix, and Undo puts back the choice and the blocks", async () => {
    const { root } = await openReadingAs("theme-home-undo@site.example", withOwnHome({ homeShows: { kind: "latest", section: "/blog" } }));
    useIt(root);
    expect(radio(root, "mix").checked).toBe(true);
    undo();
    expect(radio(root, "latest").checked).toBe(true);
    expect(blocks(root)).toEqual(["Latest from Blog", "Notes"]);
    expect(row(root).hidden).toBe(false);
  });

  it("shows only while the home page differs from the theme’s", async () => {
    const { root } = await openReadingAs("theme-home-same@site.example", withOwnHome({ home: [{ kind: "intro" }, { kind: "latest", section: "/blog", count: 9 }, { kind: "projects", section: "/work" }] }));
    expect(row(root).hidden).toBe(true);
    const handle = root.querySelectorAll("button.sort-handle")[0]!;
    press(handle, " ");
    press(handle, "ArrowDown");
    press(handle, " ");
    expect(row(root).hidden).toBe(false);
  });
});
