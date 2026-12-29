// The trash in the lists and the theme gallery (gallery-trash-publish mockup), with the words the mockup gives them.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_NAMES } from "../src/db/settings";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

type Reply = object | null;

// The note box holds an editor that needs a browser.
vi.mock("../admin/src/components/note-editor", () => ({ createNoteEditor: () => ({ element: new FakeElement("div"), body: () => "", length: () => 0, isEmpty: () => true, problem: () => null, load: () => undefined, focus: () => undefined }) }));

const { body: page } = installFakeDocument();
const doc = (globalThis as unknown as { document: { createElement: (tag: string) => FakeElement } }).document;
const make = doc.createElement.bind(doc);
Object.assign(doc, {
  createElement: (tag: string) => (tag === "dialog" ? Object.assign(make(tag), { showModal: () => undefined, close: () => undefined }) : make(tag)),
  querySelector: (selector: string) => page.querySelector(selector),
  querySelectorAll: (selector: string) => page.querySelectorAll(selector),
  activeElement: null,
});
Object.assign(globalThis, {
  HTMLElement: FakeElement,
  window: Object.assign(globalThis, { innerHeight: 800 }),
  location: { pathname: "/ctrl/posts", search: "", origin: "https://site.example" },
  history: { state: null, pushState: () => undefined, replaceState: () => undefined },
});

let sent: { method: string; path: string; body: unknown }[] = [];
let reply: (method: string, path: string) => Reply = () => null;
beforeEach(async () => {
  page.replaceChildren();
  sent = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const [method, path] = [init?.method ?? "GET", url.replace("/ctrl/api", "")];
    sent.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return Response.json(reply(method, path) ?? { terms: [], tags: [], counts: {}, content: {}, menus: { header: [], footer: [] }, sections: [], settings: {} });
  }) as typeof fetch;
  const { session } = await import("#admin/session");
  Object.assign(session, { me: { id: "u1", name: "Owner", role: "owner" } });
});

const context = (query = "") => ({ params: {}, query: new URLSearchParams(query), onLeave: () => undefined, isCurrent: () => true });
const button = (root: FakeElement, name: string) => root.querySelectorAll("button").find((one) => one.textContent === name)!;
const pick = (root: FakeElement, name: string) => {
  root.querySelector(".row-dots")!.click();
  root.querySelectorAll(".row-menu-item").find((one) => one.textContent === name)!.click();
};
const day = 86_400_000;
const post = { id: "p1", title: "Hello", type: "post", status: "published", public_path: "/hello", live_path: "/hello", pinned: 0, version: 3, updated_at: "2026-12-20T00:00:00.000Z", published_at: "2026-12-20T00:00:00.000Z", scheduled_for: null, fields_json: "{}", slug: "hello", icon_url: null };
const trashed = (extra: object = {}) => ({ ...post, status: "draft", deleted_at: new Date(Date.now() - 2 * day).toISOString(), was: "published", ...extra });
const list = (entries: object[], trash: number, total = entries.length) => ({ entries, total, page: 1, pageSize: 10, asOf: "2026-12-28T00:00:00.000Z", counts: { all: 1, trash } });

async function openList(name: "posts" | "notes" | "pages" | "projects", query = "") {
  const screens = { posts: () => import("#admin/screens/posts"), notes: () => import("#admin/screens/notes"), pages: () => import("#admin/screens/pages"), projects: () => import("#admin/screens/projects") };
  return (await screens[name]()).default.render(context(query)) as FakeElement;
}

describe("moving to the trash", () => {
  it("offers Edit, View on site and Move to trash, and Undo puts the post back", async () => {
    reply = (method, path) => (method === "DELETE" ? { was: "published", live: true, linkedFrom: [] } : path.endsWith("/untrash") ? { status: "published", live: true } : path.startsWith("/entries?") ? list([post], 0) : null);
    const screen = await openList("posts");
    await vi.waitFor(() => expect(screen.querySelector(".row-dots")).toBeTruthy());
    screen.querySelector(".row-dots")!.click();
    expect(screen.querySelectorAll(".row-menu-item").map((item) => item.textContent)).toEqual(["Edit", "View on site", "Move to trash"]);
    screen.querySelectorAll(".row-menu-item")[2]!.click();
    await vi.waitFor(() => expect(page.textContent).toContain("Moved to trash. It is off your site."));
    button(page, "Undo").click();
    await vi.waitFor(() => expect(page.textContent).toContain("Back in Posts, and on your site again."));
    expect(sent.find((one) => one.path === "/entries/p1/untrash")!.body).toEqual({ undo: true });
  });

  it("does not say the post is off the site before it is", async () => {
    reply = (method, path) => (method === "DELETE" ? { was: "published", live: false, linkedFrom: [] } : path.startsWith("/entries?") ? list([post], 0) : null);
    const screen = await openList("posts");
    await vi.waitFor(() => expect(screen.querySelector(".row-dots")).toBeTruthy());
    pick(screen, "Move to trash");
    await vi.waitFor(() => expect(page.textContent).toContain("Moved to trash. The site updates in a moment."));
  });

  it("has no View on site for a draft, or for a project without a page of its own", async () => {
    reply = (_method, path) => (path.startsWith("/entries?") ? list(path.includes("status=trash") ? [] : [{ ...post, status: path.includes("project") ? "published" : "draft" }], 0) : null);
    for (const name of ["pages", "projects"] as const) {
      const screen = await openList(name);
      await vi.waitFor(() => expect(screen.querySelector(".row-dots"), name).toBeTruthy());
      screen.querySelector(".row-dots")!.click();
      expect(screen.querySelectorAll(".row-menu-item").map((item) => item.textContent), name).toEqual(name === "projects" ? ["Edit", "Unpublish", "Move to trash"] : ["Edit", "Move to trash"]);
    }
  });
});

describe("Unpublish in a project's menu", () => {
  const openProject = async (project: object, answer: Reply) => {
    let row = { ...post, ...project };
    reply = (method, path) => {
      if (method === "POST") return (row = { ...row, status: "draft", version: 4 }), answer;
      return path.startsWith("/entries?") ? list(path.includes("status=trash") ? [] : [row], 0) : null;
    };
    const screen = await openList("projects");
    await vi.waitFor(() => expect(screen.querySelector(".row-dots")).toBeTruthy());
    return screen;
  };
  const labels = (screen: FakeElement) => (screen.querySelector(".row-dots")!.click(), screen.querySelectorAll(".row-menu-item").map((item) => item.textContent));

  it("takes a project without a page of its own off the site, and is gone once it is", async () => {
    const screen = await openProject({}, { version: 4, live: true, linkedFrom: [], status: "draft" });
    expect(labels(screen)).toEqual(["Edit", "Unpublish", "Move to trash"]);
    screen.querySelectorAll(".row-menu-item")[1]!.click();
    await vi.waitFor(() => expect(page.textContent).toContain("Unpublished. It is off your site."));
    expect(sent.find((one) => one.method === "POST")).toEqual({ method: "POST", path: "/entries/p1/unpublish", body: { version: 3 } });
    await vi.waitFor(() => expect(labels(screen)).toEqual(["Edit", "Publish", "Move to trash"]));
  });

  it("does not say the project is off the site before it is", async () => {
    pick(await openProject({}, { version: 4, live: false, linkedFrom: [], status: "draft" }), "Unpublish");
    await vi.waitFor(() => expect(page.textContent).toContain("Unpublished. The site updates in a moment."));
  });

  it("comes after View on site for a project with its own page", async () => {
    expect(labels(await openProject({ fields_json: JSON.stringify({ ownPage: true }) }, null))).toEqual(["Edit", "View on site", "Unpublish", "Move to trash"]);
  });
});

describe("whether a project is on the site (home-projects-guide mockup)", () => {
  /** A project whose publish answers `live`, and which the list then shows as published. */
  const openDraft = async (live: boolean) => {
    let row: object = { ...post, status: "draft", type: "project" };
    reply = (method, path) => {
      if (method === "POST") return (row = { ...row, status: "published", version: 4 }), { version: 4, live, status: "published" };
      return path.startsWith("/entries?") ? list(path.includes("status=trash") ? [] : [row], 0) : null;
    };
    const screen = await openList("projects");
    await vi.waitFor(() => expect(screen.querySelector(".lists-project-live")).toBeTruthy());
    return screen;
  };

  it("says a draft is not on the site, and Publish in its menu puts it there", async () => {
    const screen = await openDraft(true);
    expect(screen.querySelector(".lists-project-live")!.textContent).toBe("Draft, not on your site");
    expect(screen.querySelector(".pill")!.textContent).toBe("Active");
    pick(screen, "Publish");
    await vi.waitFor(() => expect(page.textContent).toContain("Published. It is on your site."));
    expect(sent.find((one) => one.method === "POST")).toEqual({ method: "POST", path: "/entries/p1/publish", body: { version: 3 } });
    await vi.waitFor(() => expect(screen.querySelector(".lists-project-live")!.textContent).toBe("Published"));
  });

  it("does not say the project is on the site before it is", async () => {
    pick(await openDraft(false), "Publish");
    await vi.waitFor(() => expect(page.textContent).toContain("Published. The site updates in a moment."));
  });
});

describe("the trash", () => {
  it("is the last filter of every list, with its count, and hides the search and the note", async () => {
    reply = (_method, path) => (path.startsWith("/entries?") ? list([trashed()], 1) : null);
    for (const name of ["posts", "notes", "pages", "projects"] as const) {
      const screen = await openList(name, "status=trash");
      await vi.waitFor(() => expect(screen.querySelector(".trash-list"), name).toBeTruthy());
      expect(screen.querySelectorAll(".chip").at(-1)!.textContent, name).toBe("Trash1");
      expect(screen.querySelector(".lists-note")!.hidden, name).toBe(true);
      expect(screen.querySelector(".trash-note")!.textContent, name).toContain("in the trash are deleted for good after 30 days.");
      expect(screen.querySelector(".trash-list")!.textContent, name).toMatch(/Moved \d+ \w+, was published28 days left/);
    }
  });

  it("restores as a draft, and deletes for good only after a yes", async () => {
    let left = [trashed()];
    reply = (method, path) => {
      if (method !== "GET") left = [];
      return path.startsWith("/entries?") ? list(left, left.length) : { status: "draft", live: true };
    };
    const screen = await openList("posts", "status=trash");
    await vi.waitFor(() => expect(button(screen, "Restore")).toBeDefined());
    button(screen, "Restore").click();
    await vi.waitFor(() => expect(page.textContent).toContain("“Hello” is back in Posts as a draft."));
    await vi.waitFor(() => expect(screen.textContent).toContain("The trash is empty."));

    left = [trashed()];
    const again = await openList("posts", "status=trash");
    await vi.waitFor(() => expect(button(again, "Delete for good")).toBeDefined());
    button(again, "Delete for good").click();
    expect(page.textContent).toContain("Delete this post for good?“Hello” will be deleted for good. You can’t undo this.");
    expect(sent.some((one) => one.method === "DELETE")).toBe(false);
    button(page.querySelector("dialog")!, "Delete for good").click();
    await vi.waitFor(() => expect(sent.some((one) => one.method === "DELETE" && one.path === "/entries/p1/trash")).toBe(true));
    await vi.waitFor(() => expect(page.textContent).toContain("Deleted for good."));
  });

  it("empties what the person saw, and says how many that is", async () => {
    reply = (method, path) => (path.startsWith("/entries?") ? list([trashed()], 3, 3) : method === "DELETE" ? { deleted: 3 } : null);
    const screen = await openList("pages", "status=trash");
    await vi.waitFor(() => expect(button(screen, "Empty trash")).toBeDefined());
    button(screen, "Empty trash").click();
    expect(page.textContent).toContain("Empty the trash?3 pages will be deleted for good. You can’t undo this.");
    button(page.querySelector("dialog")!, "Empty trash").click();
    await vi.waitFor(() => expect(sent.find((one) => one.method === "DELETE")?.path).toBe("/entries/trash?type=page&until=2026-12-28T00%3A00%3A00.000Z"));
    await vi.waitFor(() => expect(page.textContent).toContain("Trash emptied."));
  });
});

describe("the theme gallery", () => {
  const appearance = { theme: "minimal", mode: "auto", accent: "#C2410C", headingFont: "Charter", bodyFont: "Charter", textSize: "medium", roundedImages: false, menuPlacement: "top", footerText: "", showCredit: true, showSocial: true, textAlign: "left" };
  const stored = { appearance, sections: [], menus: { header: [], footer: [] }, menuLinks: [], socialNetworks: [], themeChoices: {}, homeFollowsTheme: true, fonts: [], themes: [], stage: "live" };

  async function openGallery(saved: object, live = true) {
    const { openDraft } = await import("#admin/components/appearance-state");
    openDraft.store = null;
    reply = (method) => (method === "PUT" ? { appearance: { ...appearance, ...saved }, sections: [], homeFollowsTheme: true, live } : { ...stored, appearance: { ...appearance, ...saved } });
    const screen = (await import("#admin/screens/appearance")).default.render(context()) as FakeElement;
    await vi.waitFor(() => expect(screen.querySelector(".ap-theme")).toBeTruthy());
    return screen;
  }
  const shownCards = (screen: FakeElement) => screen.querySelectorAll(".ap-theme").filter((card) => !card.hidden);
  const nameOf = (card: FakeElement) => card.querySelector("h3")!.textContent;
  const cardOf = (screen: FakeElement, name: string) => screen.querySelectorAll(".ap-theme").find((card) => nameOf(card) === name)!;
  const bar = (screen: FakeElement) => screen.querySelector(".ap-save-bar") as FakeElement & { inert: boolean };

  it("shows a picture of every built-in theme, the active one first", async () => {
    const cards = shownCards(await openGallery({ theme: "night" }));
    expect(cards).toHaveLength(THEME_NAMES.length);
    expect(nameOf(cards[0]!)).toBe("Night");
    expect(cards[0]!.querySelector(".pill")!.textContent).toBe("Active");
    for (const card of cards) {
      const image = card.querySelector("img")!;
      expect(image.getAttribute("src"), nameOf(card)).toMatch(/theme-pictures\/[\w-]+.*\.jpg/);
      expect(image.getAttribute("alt")).toBe(`${nameOf(card)} home page`);
      expect(card.querySelector("summary")!.textContent).toBe("What it offers");
    }
  });

  it("finds themes by name, line and kind, and says so when there is none", async () => {
    const screen = await openGallery({});
    const field = screen.querySelector(".ap-theme-tools")!.querySelector("input")!;
    const search = (words: string) => ((field.value = words), field.dispatchEvent(new FakeEvent("input")));
    search("photo");
    const found = shownCards(screen).map(nameOf);
    expect(found).toContain("Leaf");
    expect(found.length).toBeLessThan(THEME_NAMES.length);
    search("zzz");
    expect(shownCards(screen)).toHaveLength(0);
    expect(screen.querySelector(".ap-themes-empty")!.textContent).toBe("No theme matches “zzz”. Try a word such as photo, dark or magazine.");
    search("");
    screen.querySelectorAll(".chip").find((chip) => chip.textContent.startsWith("My themes"))!.click();
    expect(screen.querySelector(".ap-themes-empty")!.textContent).toBe("You have not uploaded a theme yet.");
    screen.querySelectorAll(".chip")[0]!.click();
    expect(shownCards(screen)).toHaveLength(THEME_NAMES.length);
  });

  it("saves or takes back a picked theme from the bar, without a question", async () => {
    const screen = await openGallery({});
    expect(bar(screen).inert).toBe(true);
    button(cardOf(screen, "Night"), "Use this theme").click();
    expect([bar(screen).inert, cardOf(screen, "Night").querySelector(".pill")!.textContent]).toEqual([false, "Not saved"]);
    expect(bar(screen).querySelector("p")!.textContent).toBe("Night is not saved yetYour site still uses Minimal.");
    button(bar(screen), "Undo").click();
    expect(bar(screen).inert).toBe(true);
    const { openDraft } = await import("#admin/components/appearance-state");
    expect(openDraft.store!.appearance.theme).toBe("minimal");

    button(cardOf(screen, "Night"), "Use this theme").click();
    reply = (method) => (method === "PUT" ? { appearance: { ...appearance, theme: "night" }, sections: [], menus: {}, homeFollowsTheme: true, live: true } : stored);
    button(bar(screen), "Save changes").click();
    await vi.waitFor(() => expect(page.textContent).toContain("Saved. Your site now uses Night."));
    expect(page.querySelector("dialog")).toBeNull();
  });

  it("says the site is still changing when the theme is not live yet", async () => {
    const screen = await openGallery({});
    button(cardOf(screen, "Night"), "Use this theme").click();
    reply = (method) => (method === "PUT" ? { appearance: { ...appearance, theme: "night" }, sections: [], menus: {}, homeFollowsTheme: true, live: false } : stored);
    button(bar(screen), "Save changes").click();
    await vi.waitFor(() => expect(page.textContent).toContain("Saved. The site updates in a moment."));
  });
});
