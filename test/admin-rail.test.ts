// The admin's rail (Rail mockup): what each role finds on it, how its menus open and close, the + menu's
// letter keys and its pause during maintenance, the colour switch, and the two bars of a phone (RailPhone mockup).

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";
import { call, publishEntry, signedInAs } from "./helpers";

installFakeDocument();
// navigate() renders the next screen into the page; with no outlet here it only records the address.
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: () => null, querySelectorAll: () => [] });
const visited: string[] = [];
const saved: unknown[] = [];
const resizing = new Set<() => void>();
let isPhone = false;
/** What a camera cutout takes at the sides. */
let cutout: { paddingLeft: string; paddingRight: string; paddingTop?: string; paddingBottom?: string } = { paddingLeft: "0px", paddingRight: "0px" };
Object.assign(globalThis, {
  getComputedStyle: () => cutout,
  history: { state: null, pushState: (_state: unknown, _title: string, url: string) => visited.push(url), replaceState: () => undefined },
  location: { pathname: "/ctrl/", search: "", origin: "https://site.example", href: "https://site.example/ctrl/" },
  window: {
    scrollTo: () => undefined,
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    matchMedia: (query: string) => ({ matches: isPhone && query === "(max-width: 720px)" }),
    addEventListener: (type: string, listener: () => void) => void (type === "resize" && resizing.add(listener)),
    removeEventListener: (_type: string, listener: () => void) => void resizing.delete(listener),
  },
});

let shell: typeof import("#admin/shell");
let sessionModule: typeof import("#admin/session");
let api: typeof import("#admin/api");
beforeAll(async () => {
  [shell, sessionModule, api] = await Promise.all([import("#admin/shell"), import("#admin/session"), import("#admin/api")]);
  Object.assign(api.api, { put: async (_path: string, body: unknown) => void saved.push(body) });
});

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const plainScreen = {
  rail: "dashboard",
  render: () => {
    const heading = new FakeElement("h1");
    heading.textContent = "Posts";
    return heading;
  },
};
/** A key pressed while `focused` has the focus. */
const key = (focused: FakeElement | null, name: string) => {
  Object.assign((globalThis as unknown as { document: object }).document, { activeElement: focused });
  page().dispatchEvent(new FakeEvent("keydown", { key: name }));
};
const page = () => (globalThis as unknown as { document: { documentElement: FakeElement } }).document.documentElement;
const pointer = (type: string) => new FakeEvent(type, { pointerType: "mouse" });
/** A press with the pointer; one from the keyboard carries no click count. */
const press = (element: FakeElement) => element.dispatchEvent(new FakeEvent("click", { detail: 1 }));

function draw(role: "owner" | "author", { active = "dashboard", maintenance = false } = {}) {
  Object.assign(sessionModule.session, { me: { role, name: "Asha", email: "asha@site.example", adminTheme: "light" } });
  sessionModule.session.maintenance = maintenance ? { on: true } : null;
  Object.assign(sessionModule.session, { counts: { posts: 12, projects: 4, notes: 9, pages: 3, media: 48, messages: 2 } });
  const { element, menus } = shell.rail(active) as { element: FakeElement; menus: { current: () => object | null; show: (open: object | null) => void } };
  const button = (name: string) => element.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === name || one.textContent === name)!;
  const menu = (label: string) => element.querySelectorAll(".rail-menu").find((one) => one.getAttribute("aria-label") === label);
  const rows = (label: string) => menu(label)!.querySelectorAll(".rail-row-text").map((row) => row.childNodes[0]!.textContent);
  return { element, menus, button, menu, rows };
}

beforeEach(() => {
  visited.length = 0;
  saved.length = 0;
  isPhone = false;
});

describe("what the rail holds", () => {
  it("gives an owner five items, with the screens grouped under Content and Site", () => {
    const { element, rows } = draw("owner");
    expect(element.querySelectorAll(".rail-go").map((item) => item.textContent)).toEqual(["Dashboard", "Content", "Messages2", "Site", "Settings"]);
    expect(rows("Content")).toEqual(["Posts", "Projects", "Notes", "Pages", "Media"]);
    expect(rows("Site")).toEqual(["Appearance", "Integrations", "Tools", "Users"]);
    expect(rows("Your account")).toEqual(["Asha", "Log out"]);
  });

  it("leaves out what an author may not open, and Site altogether", () => {
    const { element, rows, menu } = draw("author");
    expect(element.querySelectorAll(".rail-go").map((item) => item.textContent)).toEqual(["Dashboard", "Content"]);
    expect(rows("Content")).toEqual(["Posts", "Notes", "Media"]);
    expect(rows("Add new")).toEqual(["Post", "Note", "Upload media"]);
    expect(menu("Site")).toBeUndefined();
  });

  it("marks the section and the row of the screen that is open", () => {
    const { button, menu } = draw("owner", { active: "users" });
    expect(button("Site").getAttribute("aria-current")).toBe("true");
    expect(button("Content").hasAttribute("aria-current")).toBe(false);
    const current = menu("Site")!.querySelectorAll(".rail-row").filter((row) => row.hasAttribute("aria-current"));
    expect(current.map((row) => row.getAttribute("href"))).toEqual(["/ctrl/users"]);
  });
});

describe("the rail of a page kept for copying", () => {
  it("keeps every way it had when it is drawn again, and loses them once the page is left", async () => {
    draw("owner");
    const app = new FakeElement("div");
    const mount = (screen: object) => shell.mountScreen(app, screen, { isCurrent: () => true, onLeave: () => undefined });
    await mount(plainScreen);
    const hrefs = () => app.querySelectorAll("a").map((link) => link.getAttribute("href"));
    const before = hrefs();
    expect(before).toContain("/ctrl/appearance");
    const whole = sessionModule.session as unknown as { me: object | null; keptToCopy: boolean };
    Object.assign(whole, { me: null, keptToCopy: true });
    try {
      shell.redrawRail();
      expect(hrefs()).toEqual(before);
      expect(app.querySelector(".rail-me")).not.toBeNull();
      await mount({ ...plainScreen, bare: true });
      await mount(plainScreen);
      expect(hrefs()).not.toContain("/ctrl/appearance");
    } finally {
      whole.keptToCopy = false;
    }
  });
});

describe("the colours of a page kept for copying", () => {
  it("change on the page and stay when the rail is drawn again, and nothing is sent", async () => {
    draw("owner");
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const whole = sessionModule.session as unknown as { me: object | null; keptToCopy: boolean };
    Object.assign(whole, { me: null, keptToCopy: true });
    const now = () => app.querySelector(".rail-mode-now")!;
    page().dataset.theme = "light";
    try {
      press(now());
      expect([page().dataset.theme, now().getAttribute("title")]).toEqual(["dark", "Dark"]);
      shell.redrawRail();
      expect(now().getAttribute("title")).toBe("Dark");
      expect(saved).toEqual([]);
    } finally {
      whole.keptToCopy = false;
    }
  });
});

describe("the colours picked on Your account", () => {
  it("show on the rail's switch, also on a page kept for copying, which sends nothing", async () => {
    const account = (await import("#admin/screens/account")).default;
    const profile = { name: "Asha", bio: "", website: "", slug: "asha", path: "https://site.example/author/asha", showBox: true, photo: null, social: {} };
    draw("owner");
    const whole = sessionModule.session as unknown as { me: object | null; keptToCopy: boolean; config: object | null };
    const { config } = whole;
    const { get } = api.api;
    whole.config = { siteOrigin: "https://site.example" };
    Object.assign(api.api, { get: async () => ({ profile, content: {}, counts: {} }) });
    const app = new FakeElement("div");
    try {
      await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
      const holder = account.render({ query: new URLSearchParams(), isCurrent: () => true, onLeave: () => undefined, params: {} }) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelectorAll("input").some((one) => one.getAttribute("value") === "dark" || one.value === "dark")).toBe(true));
      const pick = (theme: string) => holder.querySelectorAll("input").find((one) => one.getAttribute("value") === theme || one.value === theme)!.dispatchEvent(new FakeEvent("change"));
      const shown = () => app.querySelector(".rail-mode-now")!.getAttribute("title");
      pick("dark");
      expect(shown()).toBe("Dark");
      await wait();
      expect(saved).toEqual([{ adminTheme: "dark" }]);
      Object.assign(whole, { me: null, keptToCopy: true });
      pick("light");
      await wait();
      expect([shown(), page().dataset.theme, saved.length]).toEqual(["Light", "light", 1]);
      // And the other way round: a colour picked on the rail is the one chosen on the screen.
      const inputs = holder.querySelectorAll("input");
      const choiceOf = (theme: string) => inputs.find((one) => one.getAttribute("value") === theme || one.value === theme)! as FakeElement & { checked: boolean };
      choiceOf("dark").checked = false;
      const fakePage = (globalThis as unknown as { document: { querySelector: (selector: string) => unknown } }).document;
      const { querySelector } = fakePage;
      fakePage.querySelector = (selector) => (selector === '.acc-colours input[value="dark"]' ? choiceOf("dark") : null);
      press(app.querySelector(".rail-mode-now")!);
      fakePage.querySelector = querySelector;
      expect([shown(), choiceOf("dark").checked]).toEqual(["Dark", true]);
    } finally {
      Object.assign(whole, { keptToCopy: false, config });
      Object.assign(api.api, { get });
    }
  });
});

describe("the rail's counts", () => {
  // Reads the server's own answer: the two once drifted apart, and every count showed 0.
  it("come from the dashboard, for an owner and for an author who may not read messages", async () => {
    const owner = await signedInAs(`rail-${crypto.randomUUID()}@site.example`, "owner");
    await publishEntry(owner, "post", `rail-${crypto.randomUUID()}`);
    const author = await signedInAs(`rail-${crypto.randomUUID()}@site.example`, "author");
    for (const cookie of [owner, author]) {
      const answer = (await (await call("/ctrl/api/dashboard", { cookie })).json()) as { content: { post: number }; counts: { messages: { new: number } | null } };
      Object.assign(api.api, { get: async () => answer });
      const counts = await sessionModule.loadCounts();
      expect(counts.posts).toBeGreaterThan(0);
      expect(counts).toMatchObject({ posts: answer.content.post, messages: answer.counts.messages?.new ?? 0 });
    }
  });
});

describe("the rail's menus", () => {
  it("open under a resting pointer, + included, and close once it has left", async () => {
    for (const [name, label] of [["Add new", "Add new"], ["Content", "Content"], ["Site", "Site"], ["Your account, Asha", "Your account"]] as const) {
      const { button, menu } = draw("owner");
      button(name).dispatchEvent(pointer("pointerenter"));
      expect(menu(label)!.hidden).toBe(true);
      await wait(160);
      expect(menu(label)!.hidden).toBe(false);
      button(name).dispatchEvent(pointer("pointerleave"));
      await wait(150);
      menu(label)!.dispatchEvent(pointer("pointerenter"));
      await wait(400);
      expect(menu(label)!.hidden).toBe(false);
      menu(label)!.dispatchEvent(pointer("pointerleave"));
      await wait(400);
      expect(menu(label)!.hidden).toBe(true);
    }
  });

  it("switch when the pointer crosses an item without a menu on its way", async () => {
    const { element, button, menu, menus } = draw("owner");
    const messages = element.querySelectorAll(".rail-go").find((item) => item.textContent === "Messages2")!;
    button("Content").dispatchEvent(pointer("pointerenter"));
    await wait(160);
    button("Content").dispatchEvent(pointer("pointerleave"));
    await wait(200);
    messages.dispatchEvent(pointer("pointerleave"));
    button("Site").dispatchEvent(pointer("pointerenter"));
    await wait(300);
    expect([menu("Content")!.hidden, menu("Site")!.hidden]).toEqual([true, false]);
    menus.show(null);
  });

  it("stay closed when the pointer only passes over", async () => {
    const { button, menu } = draw("owner");
    button("Content").dispatchEvent(pointer("pointerenter"));
    await wait(40);
    button("Content").dispatchEvent(pointer("pointerleave"));
    await wait(200);
    expect(menu("Content")!.hidden).toBe(true);
  });

  it("are kept open by a click, even one that follows a hover, and closed by the next", async () => {
    const { button, menu } = draw("owner");
    button("Content").dispatchEvent(pointer("pointerenter"));
    await wait(160);
    press(button("Content"));
    button("Content").dispatchEvent(pointer("pointerleave"));
    button("Site").dispatchEvent(pointer("pointerenter"));
    await wait(400);
    expect(menu("Content")!.hidden).toBe(false);
    expect(menu("Site")!.hidden).toBe(true);
    press(button("Content"));
    expect(menu("Content")!.hidden).toBe(true);
    expect(button("Content").getAttribute("aria-expanded")).toBe("false");
  });

  it("open on the first row from the keyboard", () => {
    const { button, menu, menus } = draw("owner");
    button("Site").dispatchEvent(new FakeEvent("click", { detail: 0 }));
    expect(menu("Site")!.querySelectorAll(".rail-row")[0]!.focused).toBe(true);
    menus.show(null);
  });

  it("open on the first row with the down arrow, as a menu button does", () => {
    const { button, menu, menus } = draw("owner");
    const press = new FakeEvent("keydown", { key: "ArrowDown" });
    button("Content").dispatchEvent(press);
    expect([menu("Content")!.hidden, menu("Content")!.querySelectorAll(".rail-row")[0]!.focused, press.defaultPrevented]).toEqual([false, true, true]);
    menus.show(null);
  });

  it("listen on the page only while open, and close on Escape or a press elsewhere", () => {
    const listening = (type: string) => ((page() as unknown as { listeners: Map<string, unknown[]> }).listeners.get(type) ?? []).length;
    const before = [listening("pointerdown"), listening("keydown")];
    const { button, menu } = draw("owner");
    press(button("Content"));
    expect([listening("pointerdown"), listening("keydown")]).toEqual(before.map((count) => count + 1));
    page().dispatchEvent(new FakeEvent("pointerdown", { target: new FakeElement("main") }));
    expect(menu("Content")!.hidden).toBe(true);
    press(button("Content"));
    page().dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
    expect(menu("Content")!.hidden).toBe(true);
    expect([listening("pointerdown"), listening("keydown")]).toEqual(before);
  });

  it("take the arrow keys after a hover, which leaves the focus on the page, but not from a field someone types in", async () => {
    const { button, menu, menus } = draw("owner");
    button("Content").dispatchEvent(pointer("pointerenter"));
    await wait(160);
    const [first] = menu("Content")!.querySelectorAll(".rail-row");
    key(Object.assign(new FakeElement("input"), { closest: () => true }), "ArrowDown");
    expect(first!.focused).toBe(false);
    key(Object.assign(new FakeElement("body"), { closest: () => null }), "p");
    expect(visited).toEqual([]);
    key(Object.assign(new FakeElement("body"), { closest: () => null }), "ArrowDown");
    expect(first!.focused).toBe(true);
    menus.show(null);
  });

  it("stay open with the focus where it was when fresh counts redraw the rail", async () => {
    draw("owner");
    Object.assign(api.api, { get: async () => ({ content: { post: 13, note: 0, page: 0, project: 0 }, media: 0, counts: { messages: null } }) });
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const contentButton = () => app.querySelectorAll(".rail-go").find((one) => one.textContent === "Content")!;
    const contentRows = () => app.querySelectorAll(".rail-menu").find((one) => one.getAttribute("aria-label") === "Content")!;
    press(contentButton());
    const before = contentRows();
    const scrolling = () => app.querySelector(".rail-nav") as FakeElement & { scrollTop?: number };
    scrolling().scrollTop = 40;
    Object.assign((globalThis as unknown as { document: object }).document, { activeElement: before.querySelectorAll(".rail-row")[1] });
    await shell.refreshRail();
    expect(contentRows()).not.toBe(before);
    expect(scrolling().scrollTop).toBe(40);
    expect(contentRows().hidden).toBe(false);
    expect(contentRows().querySelector(".rail-row-count")!.textContent).toBe("13");
    expect(contentRows().querySelectorAll(".rail-row").map((row) => row.focused)).toEqual([false, true, false, false, false]);
    page().dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
  });

  it("leave the focus on another colour when fresh counts redraw the rail", async () => {
    draw("owner");
    Object.assign(api.api, { get: async () => ({ content: { post: 13, note: 0, page: 0, project: 0 }, media: 0, counts: { messages: null } }) });
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const mode = () => app.querySelector(".rail-mode")!;
    const chosen = () => mode().querySelector(".rail-mode-others")!.querySelectorAll("button")[1]!;
    const page = (globalThis as unknown as { document: { activeElement: FakeElement | null } }).document;
    page.activeElement = chosen();
    await shell.refreshRail();
    page.activeElement = null;
    expect([mode().classList.contains("is-up"), chosen().focused]).toEqual([true, true]);
    // An empty section shows no number, as in the mock.
    const content = app.querySelectorAll(".rail-menu").find((one) => one.getAttribute("aria-label") === "Content")!;
    expect(content.querySelectorAll(".rail-row-count").map((count) => count.textContent)).toEqual(["13"]);
  });

  it("close soon after the pointer left, also when fresh counts redraw the rail in between", async () => {
    draw("owner");
    const asked: unknown[] = [];
    Object.assign(api.api, { get: async (_path: string, options: unknown) => (asked.push(options), { content: { post: 1, note: 0, page: 0, project: 0 }, media: 0, counts: { messages: null } }) });
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const content = () => app.querySelectorAll(".rail-menu").find((one) => one.getAttribute("aria-label") === "Content")!;
    const contentButton = app.querySelectorAll(".rail-go").find((one) => one.textContent === "Content")!;
    contentButton.dispatchEvent(pointer("pointerenter"));
    await wait(160);
    contentButton.dispatchEvent(pointer("pointerleave"));
    await shell.refreshRail(true);
    expect(asked).toEqual([{ background: true, settles: true }, { background: true, settles: true }]);
    expect(content().hidden).toBe(false);
    await wait(400);
    expect(content().hidden).toBe(true);
  });

  it("stay open for someone who went into them with the keyboard, wherever the pointer goes", async () => {
    const drawn = draw("owner");
    const [button, menu] = [drawn.button("Content")!, drawn.menu("Content")!];
    button.dispatchEvent(pointer("pointerenter"));
    await wait(160);
    button.dispatchEvent(pointer("pointerleave"));
    menu.dispatchEvent(new FakeEvent("focusin"));
    await wait(450);
    expect(menu.hidden).toBe(false);
    menu.dispatchEvent(pointer("pointerleave"));
    await wait(450);
    expect(menu.hidden).toBe(false);
    key(null, "Escape");
    expect(menu.hidden).toBe(true);
  });

  it("move with the window while open, and only then", () => {
    const { element, button, menu, menus } = draw("owner");
    button("Content").getBoundingClientRect = () => ({ left: 0, top: 90, width: 40, height: 40 });
    press(button("Content"));
    const content = menu("Content") as FakeElement & { offsetHeight?: number };
    Object.assign(page(), { clientHeight: 100 });
    content.offsetHeight = 60;
    for (const listener of resizing) listener();
    expect(content.style.top).toBe("28px");
    // The rail scrolls in a short window, and the menu goes along with its button.
    button("Content").getBoundingClientRect = () => ({ left: 0, top: 20, width: 40, height: 40 });
    element.dispatchEvent(new FakeEvent("scroll"));
    expect(content.style.top).toBe("16px");
    menus.show(null);
    expect(resizing.size).toBe(0);
  });

  it("stay clear of a cutout at the top and of the home indicator", () => {
    const { button, menu, menus } = draw("owner");
    Object.assign(page(), { clientHeight: 300 });
    const content = menu("Content") as FakeElement & { offsetHeight?: number };
    content.offsetHeight = 100;
    const topWhenAt = (top: number) => {
      button("Content").getBoundingClientRect = () => ({ left: 0, top, width: 40, height: 40 });
      press(button("Content"));
      menus.show(null);
      return content.style.top;
    };
    cutout = { ...cutout, paddingTop: "30px", paddingBottom: "21px" };
    try {
      expect([topWhenAt(0), topWhenAt(280)]).toEqual(["42px", "167px"]);
    } finally {
      cutout = { paddingLeft: "0px", paddingRight: "0px" };
    }
  });

  it("take no more keys once another screen is drawn", async () => {
    draw("owner");
    const app = new FakeElement("div");
    const mount = () => shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    await mount();
    press(app.querySelectorAll(".rail-go").find((one) => one.textContent === "Content")!);
    const rows = app.querySelectorAll(".rail-row");
    await mount();
    key(Object.assign(new FakeElement("body"), { closest: () => null }), "ArrowDown");
    expect(rows.some((row) => row.focused)).toBe(false);
  });

  it("can be opened again on a rail that is redrawn", () => {
    const first = draw("owner");
    press(first.button("Site"));
    const open = first.menus.current();
    first.menus.show(null);
    const next = draw("owner");
    next.menus.show(open);
    expect(next.menu("Site")!.hidden).toBe(false);
  });
});

describe("the + menu", () => {
  it("starts an entry from its letter and closes", async () => {
    const { element, button, menu } = draw("owner");
    press(button("Add new"));
    key(element, "j");
    await wait();
    expect(visited).toEqual(["/ctrl/projects/new"]);
    expect(menu("Add new")!.hidden).toBe(true);
  });

  it("pauses new entries during maintenance but still offers media", async () => {
    const { element, button, menu } = draw("owner", { maintenance: true });
    press(button("Add new"));
    key(element, "p");
    const refused = new FakeEvent("click", { detail: 1 });
    menu("Add new")!.querySelectorAll(".rail-row")[0]!.dispatchEvent(refused);
    await wait();
    expect(refused.defaultPrevented).toBe(true);
    expect(visited).toEqual([]);
    expect(menu("Add new")!.hidden).toBe(false);
    key(element, "u");
    await wait();
    expect(visited).toEqual(["/ctrl/media"]);
  });
});

describe("the colour switch", () => {
  const parts = () => {
    const drawn = draw("owner");
    const mode = drawn.element.querySelector(".rail-mode")!;
    return { ...drawn, mode, now: mode.querySelector(".rail-mode-now")!, others: () => mode.querySelector(".rail-mode-others")!.querySelectorAll("button") };
  };

  it("shows one icon, and slides the other choices up under a resting pointer", async () => {
    const { mode, now, others } = parts();
    expect(now.getAttribute("title")).toBe("Light");
    expect(others().map((one) => one.getAttribute("title"))).toEqual(["Automatic", "Dark"]);
    expect(mode.classList.contains("is-up")).toBe(false);
    mode.dispatchEvent(pointer("pointerenter"));
    await wait(140);
    expect(mode.classList.contains("is-up")).toBe(true);
    mode.dispatchEvent(pointer("pointerleave"));
    await wait(300);
    expect(mode.classList.contains("is-up")).toBe(false);
  });

  it("stays out under the pointer when fresh counts redraw the rail, and closes once the pointer is gone", async () => {
    draw("owner");
    Object.assign(api.api, { get: async () => ({ content: { post: 1, note: 0, page: 0, project: 0 }, media: 0, counts: { messages: null } }) });
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const mode = () => app.querySelector(".rail-mode")!;
    const isUp = () => mode().classList.contains("is-up");
    mode().dispatchEvent(pointer("pointerenter"));
    // Drawn again before the choices are out, while they are out, and in the grace after the pointer left.
    await shell.refreshRail();
    await wait(140);
    expect(isUp()).toBe(true);
    await shell.refreshRail();
    await wait(300);
    expect(isUp()).toBe(true);
    page().dispatchEvent(pointer("pointermove"));
    await shell.refreshRail();
    expect(isUp()).toBe(true);
    await wait(300);
    expect(isUp()).toBe(false);
  });

  it("flips light and dark when pressed, and saves the choice picked from above", async () => {
    const { now, others } = parts();
    page().dataset.theme = "light";
    press(now);
    expect(page().dataset.theme).toBe("dark");
    expect(now.getAttribute("title")).toBe("Dark");
    press(others()[0]!);
    expect(now.getAttribute("title")).toBe("Automatic");
    await wait();
    expect(saved).toEqual([{ adminTheme: "dark" }, { adminTheme: "auto" }]);
  });
});

describe("the rail on a phone", () => {
  beforeEach(() => {
    isPhone = true;
  });

  it("keeps the five items together for the bottom bar, and their menus rise from it", () => {
    const { element, menu } = draw("owner");
    expect(element.querySelector(".rail-items")!.children.map((item) => item.textContent)).toEqual(["Dashboard", "Content", "Messages2", "Site", "Settings"]);
    const rises = ["Content", "Site", "Add new", "Your account"].map((label) => menu(label)!.classList.contains("rail-menu-rises"));
    expect(rises).toEqual([true, true, false, false]);
  });

  it("opens a menu on a tap only, one at a time, and closes it on the next tap", async () => {
    const { button, menu } = draw("owner");
    button("Content").dispatchEvent(pointer("pointerenter"));
    await wait(160);
    expect(menu("Content")!.hidden).toBe(true);
    press(button("Content"));
    press(button("Site"));
    expect([menu("Content")!.hidden, menu("Site")!.hidden]).toEqual([true, false]);
    press(button("Site"));
    expect(menu("Site")!.hidden).toBe(true);
  });

  it("closes a menu on a tap between the bar's buttons, but not on one inside the menu", () => {
    const { element, button, menu } = draw("owner");
    press(button("Add new"));
    page().dispatchEvent(new FakeEvent("pointerdown", { target: menu("Add new")!.querySelector("hr") }));
    expect(menu("Add new")!.hidden).toBe(false);
    page().dispatchEvent(new FakeEvent("pointerdown", { target: element.querySelector(".rail-nav") }));
    expect(menu("Add new")!.hidden).toBe(true);
  });

  it("closes a menu on a tap on the site link, which opens another tab", () => {
    const { element, button, menu } = draw("owner");
    press(button("Content"));
    page().dispatchEvent(new FakeEvent("pointerdown", { target: element.querySelector(".rail-site") }));
    expect(menu("Content")!.hidden).toBe(true);
  });

  it("treats a menu opened by hover as tapped open once the window is a phone's", async () => {
    isPhone = false;
    draw("owner");
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const plus = () => app.querySelector(".rail-plus")!;
    const addMenu = () => app.querySelectorAll(".rail-menu").find((one) => one.getAttribute("aria-label") === "Add new")!;
    plus().dispatchEvent(pointer("pointerenter"));
    await wait(160);
    plus().dispatchEvent(pointer("pointerleave"));
    isPhone = true;
    shell.redrawRail();
    await wait(400);
    expect([addMenu().hidden, "kept" in plus().dataset]).toEqual([false, true]);
    press(plus());
    expect(addMenu().hidden).toBe(true);
  });

  it("keeps only one of a pinned menu and the colours out once the window is a phone's", async () => {
    const { document } = globalThis as unknown as { document: { activeElement: FakeElement | null } };
    try {
      for (const onColours of [false, true]) {
        isPhone = false;
        draw("owner");
        const app = new FakeElement("div");
        await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
        const addMenu = () => app.querySelectorAll(".rail-menu").find((one) => one.getAttribute("aria-label") === "Add new")!;
        const mode = () => app.querySelector(".rail-mode")!;
        press(app.querySelector(".rail-plus")!);
        mode().dispatchEvent(pointer("pointerenter"));
        await wait(140);
        expect([addMenu().hidden, mode().classList.contains("is-up")]).toEqual([false, true]);
        // In a short window the menu scrolls.
        Object.assign(addMenu(), { scrollTop: 30 });
        if (onColours) document.activeElement = app.querySelector(".rail-mode-now");
        isPhone = true;
        shell.redrawRail();
        expect([addMenu().hidden, mode().classList.contains("is-up")]).toEqual([onColours, onColours]);
        expect(app.querySelector(".rail-mode-now")!.focused).toBe(onColours);
        page().dispatchEvent(new FakeEvent("pointerdown", { target: new FakeElement("main") }));
      }
    } finally {
      document.activeElement = null;
    }
  });

  it("keeps the focus on the same colour when the window gets narrower or wider", async () => {
    isPhone = false;
    draw("owner");
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const { document } = globalThis as unknown as { document: { activeElement: FakeElement | null } };
    const buttons = () => app.querySelector(".rail-mode")!.querySelectorAll("button");
    try {
      for (const narrow of [true, false]) {
        document.activeElement = app.querySelector(".rail-mode-now");
        isPhone = narrow;
        shell.redrawRail();
        expect(buttons().filter((one) => one.focused).map((one) => one.getAttribute("title"))).toEqual(["Light"]);
      }
    } finally {
      document.activeElement = null;
    }
  });

  it("centres a menu on its button and keeps it on the screen", () => {
    Object.assign(page(), { clientWidth: 390 });
    const { button, menu, menus } = draw("owner");
    const leftWhenAt = (left: number) => {
      button("Content").getBoundingClientRect = () => ({ left, top: 720, width: 76, height: 62 });
      (menu("Content") as FakeElement & { offsetWidth?: number }).offsetWidth = 300;
      press(button("Content"));
      menus.show(null);
      return [menu("Content")!.style.left, menu("Content")!.style["--from"], menu("Content")!.style.top];
    };
    expect(leftWhenAt(157)).toEqual(["45px", "150px", undefined]);
    expect(leftWhenAt(80)).toEqual(["10px", "108px", undefined]);
    expect(leftWhenAt(310)).toEqual(["80px", "268px", undefined]);
    cutout = { paddingLeft: "44px", paddingRight: "20px" };
    try {
      expect([leftWhenAt(80)[0], leftWhenAt(310)[0]]).toEqual(["54px", "60px"]);
    } finally {
      cutout = { paddingLeft: "0px", paddingRight: "0px" };
    }
  });

  const colours = () => {
    const drawn = draw("owner");
    const mode = drawn.element.querySelector(".rail-mode")!;
    const now = mode.querySelector(".rail-mode-now")!;
    const all = () => mode.querySelectorAll("button").map((one) => one.getAttribute("title"));
    return { ...drawn, mode, now, all, isOut: () => mode.classList.contains("is-up") };
  };

  it("shows the other colours below on a tap, without switching, and the next tap puts them away", () => {
    const { now, all, isOut, button, menu } = colours();
    page().dataset.theme = "light";
    expect(all()).toEqual(["Light", "Dark", "Automatic"]);
    press(button("Add new"));
    press(now);
    expect([isOut(), now.getAttribute("aria-expanded"), menu("Add new")!.hidden]).toEqual([true, "true", true]);
    press(now);
    expect([isOut(), now.getAttribute("aria-expanded")]).toEqual([false, "false"]);
    expect([page().dataset.theme, saved]).toEqual(["light", []]);
  });

  it("switches to the colour picked and closes", () => {
    const { mode, now, all, isOut } = colours();
    press(now);
    press(mode.querySelectorAll("button")[1]!);
    expect([isOut(), page().dataset.theme, all()]).toEqual([false, "dark", ["Dark", "Light", "Automatic"]]);
    expect(saved).toEqual([{ adminTheme: "dark" }]);
  });

  it("puts the colours away on a tap elsewhere and on Escape, and listens on the page only until then", () => {
    const listening = () => ["pointerdown", "keydown"].map((type) => ((page() as unknown as { listeners: Map<string, unknown[]> }).listeners.get(type) ?? []).length);
    // A menu another test left open closes first.
    page().dispatchEvent(new FakeEvent("pointerdown", { target: new FakeElement("main") }));
    const before = listening();
    const { now, isOut } = colours();
    press(now);
    page().dispatchEvent(new FakeEvent("pointerdown", { target: now }));
    expect(isOut()).toBe(true);
    page().dispatchEvent(new FakeEvent("pointerdown", { target: new FakeElement("main") }));
    expect(isOut()).toBe(false);
    press(now);
    page().dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
    expect([isOut(), now.focused]).toEqual([false, true]);
    expect(listening()).toEqual(before);
  });

  it("keeps the colours out when fresh counts redraw the bars", async () => {
    draw("owner");
    const app = new FakeElement("div");
    await shell.mountScreen(app, plainScreen, { isCurrent: () => true, onLeave: () => undefined });
    const mode = () => app.querySelector(".rail-mode")!;
    press(mode().querySelector(".rail-mode-now")!);
    const drawnBefore = mode();
    shell.redrawRail();
    expect([mode() === drawnBefore, mode().classList.contains("is-up")]).toEqual([false, true]);
    press(mode().querySelector(".rail-mode-now")!);
    expect(mode().classList.contains("is-up")).toBe(false);
  });
});
