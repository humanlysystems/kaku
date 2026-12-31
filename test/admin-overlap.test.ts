// Steps of the admin that overlap: two saves or two searches at once, an upload that a form still waits for,
// and an answer that arrives once its screen was left.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

type Lockable = FakeElement & { inert?: boolean };
interface Asked {
  method: string;
  path: string;
  body: Record<string, unknown>;
  answer: (body: object, status?: number) => void;
}

const { body: pageBody } = installFakeDocument();
const page = (globalThis as unknown as { document: { title: string; createElement: (tag: string) => FakeElement } }).document;
Object.assign(page, { querySelector: () => null, querySelectorAll: () => [], activeElement: null, title: "Kaku" });
const addresses: string[] = [];
Object.assign(globalThis, {
  HTMLElement: FakeElement,
  history: { state: null, pushState: (_state: unknown, _title: string, url: string) => addresses.push(url), replaceState: (_state: unknown, _title: string, url: string) => addresses.push(url) },
  location: { pathname: "/ctrl/messages", search: "", origin: "https://site.example" },
});

/** Requests in the order they were sent. Each waits for the test to answer it, unless `reply` has an answer. */
let asked: Asked[] = [];
let reply: (request: Asked) => object | null = () => null;
const pause = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const waitingFor = (path: string, method = "GET") => asked.filter((one) => one.path.startsWith(path) && one.method === method);
const named = (root: FakeElement, name: string) => root.querySelectorAll("button").find((one) => one.textContent === name)!;
const input = (field: FakeElement, value: string) => {
  field.value = value;
  field.dispatchEvent(new FakeEvent("input"));
};
/** What the messages on screen say. */
const toasts = () => pageBody.textContent ?? "";
const context = (params: Record<string, string>, isCurrent = () => true) => ({ params, query: new URLSearchParams(), onLeave: () => undefined, isCurrent });

let api: typeof import("#admin/api");
let router: typeof import("#admin/router");
let sessionModule: typeof import("#admin/session");
let session: { me: object | null; config: object | null; keptToCopy: boolean };
beforeAll(async () => {
  [api, router, sessionModule] = await Promise.all([import("#admin/api"), import("#admin/router"), import("#admin/session")]);
  session = sessionModule.session as unknown as typeof session;
});
beforeEach(() => {
  asked = [];
  addresses.length = 0;
  reply = () => null;
  pageBody.replaceChildren();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    new Promise<Response>((resolve) => {
      const one: Asked = {
        method: init.method ?? "GET",
        path: url.replace("/ctrl/api", ""),
        body: typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {},
        answer: (body, status = 200) => resolve(Response.json(body, { status })),
      };
      asked.push(one);
      const now = reply(one);
      if (now) one.answer(now);
    }),
  );
  Object.assign(session, { me: { id: "asha", role: "owner", name: "Asha", email: "asha@site.example", adminTheme: "light" }, config: { siteOrigin: "https://site.example" }, keptToCopy: false });
});
afterEach(() => {
  Object.assign(session, { config: null });
  api.pageOwner.id = null;
  vi.unstubAllGlobals();
});

const withDialogs = async (test: () => Promise<void>) => {
  const made = page.createElement;
  page.createElement = (tag) => {
    const element = made.call(page, tag);
    return tag === "dialog" ? Object.assign(element, { showModal: () => undefined, close: () => undefined }) : element;
  };
  try {
    await test();
  } finally {
    page.createElement = made;
  }
};

describe("starting up and signing in", () => {
  it("go on when another tab logs out while the counts and the maintenance state are read", async () => {
    api.pageOwner.id = "asha";
    const { loadMaintenance } = await import("#admin/components/maintenance");
    const ready = Promise.all([sessionModule.loadCounts().catch(() => "failed"), loadMaintenance()]).then(() => "ready");
    await pause();
    session.me = null;
    expect(api.apiConfig.sessionState()).toBe("left");
    for (const one of asked) one.answer({ error: "unauthorized", message: "Sign in to continue." }, 401);
    expect(await Promise.race([ready, pause(200).then(() => "still waiting")])).toBe("ready");
  });
});

describe("a page kept for copying after its session ended", () => {
  it("lets go of what a save holds, and holds nothing from then on", async () => {
    const { hold, freeHolds } = await import("#admin/holds");
    const [form, other] = [new FakeElement("div"), new FakeElement("div")] as Lockable[] as [Lockable, Lockable];
    const [first, second] = [hold([form]), hold([form, other])];
    first();
    first();
    expect([form.inert, other.inert]).toEqual([true, true]);
    second();
    expect([form.inert, other.inert]).toEqual([false, false]);

    const free = hold([form]);
    session.keptToCopy = true;
    freeHolds();
    expect(form.inert).toBe(false);
    free();
    hold([other]);
    expect([form.inert, other.inert]).toEqual([false, false]);
  });

  it("knows nothing any more of the parts of a screen that was left", async () => {
    const { hold, freeHolds } = await import("#admin/holds");
    const [left, open] = [new FakeElement("div"), new FakeElement("div")] as Lockable[] as [Lockable, Lockable];
    hold([left]);
    router.router.opened += 1;
    hold([open]);
    freeHolds();
    expect([left.inert, open.inert]).toEqual([true, false]);
  });

  it("keeps the typed address and says the link was sent when the answer to an email change comes late", async () => {
    const profile = { name: "Asha", bio: "", website: "", slug: "asha", path: "https://site.example/author/asha", showBox: true, photo: null, social: {} };
    reply = ({ method, path }) => (method === "GET" && path === "/me/profile" ? { profile } : method === "GET" ? { content: {}, counts: {} } : null);
    api.pageOwner.id = "asha";
    const holder = ((await import("#admin/screens/account")).default as unknown as { render: (context: unknown) => FakeElement }).render(context({}));
    await vi.waitFor(() => expect(named(holder, "Save changes")).toBeDefined());
    const email = holder.querySelectorAll("input").find((one) => one.value === "asha@site.example")!;
    input(email, "new@site.example");
    named(holder, "Save changes").click();
    await vi.waitFor(() => expect(waitingFor("/account/email", "POST")).toHaveLength(1));
    Object.assign(session, { me: null, keptToCopy: true });
    waitingFor("/account/email", "POST")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(toasts()).toContain("Open the link we sent to new@site.example"));
    expect(email.value).toBe("new@site.example");
  });
});

describe("two at once", () => {
  it("keep the colours picked while the account was read, whether they were stored before or after its answer", async () => {
    const { saveColours } = await import("#admin/components/colour-switch");
    api.pageOwner.id = "asha";
    const older = { user: { id: "asha", role: "owner", name: "Asha", email: "asha@site.example", adminTheme: "light" }, mustAddPasskey: false, passkeyDeadline: null, passkeysForAll: false, siteTimeZone: "UTC", signsOutInMs: 60_000 };
    const theme = () => (session.me as { adminTheme: string }).adminTheme;
    const read = sessionModule.loadMe();
    const saved = saveColours("dark");
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    waitingFor("/me")[0]!.answer(older);
    await read;
    expect(theme()).toBe("dark");
    const again = sessionModule.loadMe();
    await vi.waitFor(() => expect(waitingFor("/me")).toHaveLength(2));
    waitingFor("/me", "PUT")[0]!.answer({ ok: true });
    await saved;
    waitingFor("/me")[1]!.answer(older);
    await again;
    expect(theme()).toBe("dark");
    // Changed on another device since: a read sent after the save brings it.
    const later = sessionModule.loadMe();
    await vi.waitFor(() => expect(waitingFor("/me")).toHaveLength(3));
    waitingFor("/me")[2]!.answer(older);
    await later;
    expect(theme()).toBe("light");
  });

  it("keep a comment locked until the newest reload has drawn the folder", async () => {
    const comment = (id: string) => ({ id, entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: id, email: "", body: "Hello", status: "waiting", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null });
    const folder = { comments: [comment("Ben"), comment("Cleo")], counts: { waiting: 2, approved: 0, spam: 0 }, page: 1, pageSize: 20 };
    const isFirst = () => waitingFor("/comments").length <= 1;
    reply = ({ method, path }) => {
      if (method === "POST") return { ok: true };
      if (path.startsWith("/messages")) return { messages: [], counts: {}, total: 0, page: 1, pageSize: 20 };
      return path.startsWith("/comments") && isFirst() ? folder : null;
    };
    const screen = (await import("#admin/screens/messages")).default;
    const holder = screen.render({ ...context({}), query: new URLSearchParams("folder=comments") }) as FakeElement;
    await vi.waitFor(() => expect(holder.querySelectorAll(".cm-card")).toHaveLength(2));
    const [ben, cleo] = holder.querySelectorAll(".cm-card") as Lockable[];
    named(ben!, "Reply").click();
    ben!.querySelector("textarea")!.value = "Thanks";
    ben!.querySelector("form")!.dispatchEvent(new FakeEvent("submit"));
    await vi.waitFor(() => expect(waitingFor("/comments")).toHaveLength(2));
    named(cleo!, "Approve").click();
    await vi.waitFor(() => expect(waitingFor("/comments")).toHaveLength(3));
    waitingFor("/comments")[1]!.answer(folder);
    await pause();
    expect([ben!.inert, holder.querySelectorAll(".cm-card")[0] === ben]).toEqual([true, true]);
    waitingFor("/comments")[2]!.answer({ ...folder, comments: [] });
    await vi.waitFor(() => expect(holder.querySelectorAll(".cm-card")).toHaveLength(0));
  });

  it("keep a reply being written while another comment's action loads the folder again", async () => {
    const comment = (id: string) => ({ id, entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: id, email: "", body: "Hello", status: "waiting", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null });
    let comments = [comment("Ben"), comment("Cleo"), comment("Dev")];
    let isDown = false;
    reply = ({ method, path }) => {
      if (method === "POST") return { ok: true };
      if (path.startsWith("/messages")) return { messages: [], counts: {}, total: 0, page: 1, pageSize: 20 };
      if (path.startsWith("/comments")) return isDown ? null : { comments, counts: { waiting: comments.length, approved: 0, spam: 0 }, page: 1, pageSize: 20 };
      return null;
    };
    const holder = (await import("#admin/screens/messages")).default.render({ ...context({}), query: new URLSearchParams("folder=comments") }) as FakeElement;
    const cards = () => holder.querySelectorAll(".cm-card") as Lockable[];
    const typed = () => holder.querySelectorAll("textarea").map((field) => field.value);
    await vi.waitFor(() => expect(holder.textContent).toContain("Dev"));
    const [ben, cleo, dev] = cards();
    for (const [card, text] of [[ben!, "Thanks"], [cleo!, "Half a sen"]] as const) {
      named(card, "Reply").click();
      card.querySelector("textarea")!.value = text;
    }
    comments = [comment("Cleo"), comment("Dev")];
    ben!.querySelector("form")!.dispatchEvent(new FakeEvent("submit"));
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(typed()).toEqual(["Half a sen"]);

    // Someone else approved Cleo's comment meanwhile.
    comments = [];
    named(cards()[1]!, "Approve").click();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(typed()).toEqual(["Half a sen"]);

    isDown = true;
    const before = waitingFor("/comments").length;
    comments = [comment("Dev")];
    named(dev!, "Approve").click();
    await vi.waitFor(() => expect(waitingFor("/comments").length).toBeGreaterThan(before));
    waitingFor("/comments").at(-1)!.answer({ error: "down", message: "Down." }, 503);
    await vi.waitFor(() => expect(toasts()).toContain("Comments could not be loaded."));
    expect(typed()).toEqual(["Half a sen"]);
  });

  it("keep a comment locked while its own action is on its way and another one loads the folder", async () => {
    const comment = (id: string) => ({ id, entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: id, email: "", body: "Hello", status: "waiting", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null });
    let comments = [comment("Ben"), comment("Cleo")];
    reply = ({ method, path }) => {
      if (method === "POST") return path.includes("Ben") ? null : { ok: true };
      if (path.startsWith("/messages")) return { messages: [], counts: {}, total: 0, page: 1, pageSize: 20 };
      return path.startsWith("/comments") ? { comments, counts: { waiting: comments.length, approved: 0, spam: 0 }, page: 1, pageSize: 20 } : null;
    };
    const holder = (await import("#admin/screens/messages")).default.render({ ...context({}), query: new URLSearchParams("folder=comments") }) as FakeElement;
    const cards = () => holder.querySelectorAll(".cm-card") as Lockable[];
    await vi.waitFor(() => expect(holder.textContent).toContain("Cleo"));
    const [ben, cleo] = cards();
    named(ben!, "Approve").click();
    comments = [comment("Ben")];
    named(cleo!, "Approve").click();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect([cards()[0] === ben, ben!.inert]).toEqual([true, true]);
    comments = [];
    waitingFor("/comments/Ben", "POST")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(0));
  });

  it("neither save an integration while it is removed, nor remove it while it is saved", async () => {
    const { integrationPage, integrationsChange, removeSection } = await import("#admin/components/integration-page");
    const [group, remove] = [new FakeElement("section"), removeSection("Note", "Remove?", async () => undefined) as Lockable];
    group.classList.add("set-group");
    const form = integrationPage({ title: "Akismet", save: async () => undefined, main: [group, remove] }) as FakeElement;
    const parts = [group, remove, named(form, "Save changes")] as Lockable[];
    const inert = () => parts.map((part) => part.inert ?? false);
    for (const given of [undefined, form]) {
      let finish: () => void = () => undefined;
      const change = integrationsChange(() => new Promise<void>((resolve) => (finish = resolve)), given);
      expect(inert()).toEqual([true, true, true]);
      await pause();
      finish();
      await change;
      expect(inert()).toEqual([false, false, false]);
    }
  });

  it("show the redirects of the last search, and add no next ones to rows that are about to go", async () => {
    const { redirectsGroup } = await import("#admin/components/settings-redirects");
    const found = (from: string, total = 1) => ({ redirects: [{ from, to: "/new", source: "manual" }], total, pageSize: 1 });
    const root = redirectsGroup() as FakeElement;
    const search = root.querySelector(".rd-search")!;
    waitingFor("/redirects")[0]!.answer(found("/all", 3));
    await vi.waitFor(() => expect(root.textContent).toContain("/all"));
    input(search, "a");
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    named(root, "Show more").click();
    input(search, "ab");
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    asked[2]!.answer(found("/ab"));
    await vi.waitFor(() => expect(root.textContent).toContain("/ab"));
    asked[1]!.answer(found("/only-a"));
    await pause();
    expect(asked.map((one) => one.path)).toEqual(["/redirects", "/redirects?q=a", "/redirects?q=ab"]);
    expect([root.textContent!.includes("/ab"), root.textContent!.includes("/only-a")]).toEqual([true, false]);
    // Left within the pause after typing: nothing is searched for.
    input(search, "abc");
    router.router.opened += 1;
    await pause(400);
    expect(asked).toHaveLength(3);
  });

  it("store the colours picked last, one after the other, and say when they were not stored", async () => {
    const { saveColours } = await import("#admin/components/colour-switch");
    const picks = [saveColours("dark"), saveColours("auto"), saveColours("light")];
    await pause();
    expect(asked.map((one) => one.body)).toEqual([{ adminTheme: "dark" }]);
    asked[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]!.body).toEqual({ adminTheme: "light" });
    asked[1]!.answer({ error: "server", message: "Not stored." }, 503);
    await Promise.all(picks);
    expect(toasts()).toContain("Not stored.");
  });

  it("send the second order of the projects after the first, naming the one before it", async () => {
    const { loadAllProjects, saveOrder } = await import("#admin/components/lists-projects");
    const [a, b] = [{ id: "a" }, { id: "b" }];
    const loaded = loadAllProjects();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    asked[0]!.answer({ entries: [a, b], total: 2 });
    await loaded;
    const saves = [saveOrder([b, a]), saveOrder([a, b])];
    for (const nth of [1, 2]) {
      await vi.waitFor(() => expect(asked).toHaveLength(nth + 1));
      await pause();
      expect(asked).toHaveLength(nth + 1);
      asked[nth]!.answer({ ok: true });
    }
    await Promise.all(saves);
    expect(asked.slice(1).map((one) => [one.path, one.body])).toEqual([["/entries/order", { ids: ["b", "a"], was: ["a", "b"] }], ["/entries/order", { ids: ["a", "b"], was: ["b", "a"] }]]);
  });
});

describe("a project", () => {
  const entry = { id: "p1", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
  const loaded = { entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] };
  const open = async (isCurrent = () => true, all = [entry]) => {
    page.title = "Projects · Kaku";
    reply = ({ method, path }) => (method === "GET" && !path.startsWith("/media") ? { ...loaded, entries: all, total: all.length } : null);
    const screen = (await import("#admin/screens/project-editor")).default;
    const holder = screen.render(context({ id: "p1" }, isCurrent)) as FakeElement;
    await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
    return { screen, holder };
  };

  it("is not published once a newer version of it was found while saving", async () => {
    const { holder } = await open();
    input(holder.querySelectorAll("input").find((one) => one.value === "Lamp")!, "Lantern");
    named(holder, "Publish").click();
    await vi.waitFor(() => expect(waitingFor("/entries/p1", "PUT")).toHaveLength(1));
    waitingFor("/entries/p1", "PUT")[0]!.answer({ error: "conflict", message: "Newer version.", code: "stale_version" }, 409);
    await pause();
    expect(waitingFor("/entries/p1/publish", "POST")).toEqual([]);
  });

  it("is published only once the save that an edit's timer started is done as well", async () => {
    const { holder } = await open();
    const name = holder.querySelectorAll("input").find((one) => one.value === "Lamp")!;
    input(name, "Lantern");
    await vi.waitFor(() => expect(waitingFor("/entries/p1", "PUT")).toHaveLength(1), 3000);
    const first = waitingFor("/entries/p1", "PUT")[0]!;
    // The timer of this edit runs out while the first save is on its way, and waits for it before Publish does.
    input(name, "Lighthouse");
    await pause(900);
    named(holder, "Publish").click();
    first.answer({ version: 2, updatedAt: entry.updated_at });
    await vi.waitFor(() => expect(waitingFor("/entries/p1", "PUT")).toHaveLength(2));
    await pause();
    expect(waitingFor("/entries/p1/publish", "POST")).toEqual([]);
    waitingFor("/entries/p1", "PUT")[1]!.answer({ version: 3, updatedAt: entry.updated_at });
    await vi.waitFor(() => expect(waitingFor("/entries/p1/publish", "POST")).toHaveLength(1));
    expect(waitingFor("/entries/p1/publish", "POST")[0]!.body.version).toBe(3);
  });

  it("is not published while a link in the form has no usable address", async () => {
    const { holder } = await open();
    named(holder, "+ Add link").click();
    input(holder.querySelector(".pe-link")!.querySelectorAll("input")[0]!, "Shop");
    named(holder, "Publish").click();
    await pause();
    expect(toasts()).toContain("A link has no address the site can use");
    expect(waitingFor("/entries/p1/publish", "POST")).toEqual([]);
    expect(holder.querySelector(".pe-link")).not.toBeNull();
    // The edit saves itself a moment later: the next test starts with no save on its way.
    await vi.waitFor(() => expect(waitingFor("/entries/p1", "PUT")).toHaveLength(1), 2000);
    waitingFor("/entries/p1", "PUT")[0]!.answer({ version: 2, updatedAt: entry.updated_at });
    await pause();
  });

  it("is not published once it was left while saving", async () => {
    let isCurrent = true;
    const { holder } = await open(() => isCurrent);
    input(holder.querySelectorAll("input").find((one) => one.value === "Lamp")!, "Lantern");
    named(holder, "Publish").click();
    await vi.waitFor(() => expect(waitingFor("/entries/p1", "PUT")).toHaveLength(1));
    isCurrent = false;
    waitingFor("/entries/p1", "PUT")[0]!.answer({ version: 2, updatedAt: entry.updated_at });
    await pause();
    expect(waitingFor("/entries/p1/publish", "POST")).toEqual([]);
  });

  it("is published with the photos that were still on their way", async () => {
    const { holder } = await open();
    const { uploadFile } = await import("#admin/components/upload");
    const photo = uploadFile(new File(["x"], "photo.png", { type: "image/png" }), { place: "projects" });
    named(holder, "Publish").click();
    await pause();
    expect(waitingFor("/entries/p1/publish", "POST")).toEqual([]);
    waitingFor("/media", "POST")[0]!.answer({ media: { id: "photo1", url: "/media/photo.png", variants: [], mime: "image/png", width: null, height: null } });
    await photo;
    await vi.waitFor(() => expect(waitingFor("/entries/p1/publish", "POST")).toHaveLength(1));
  });

  it("is moved without saving its text, and shows the place it has when the order was not stored", async () => {
    const row = (id: string) => ({ ...entry, id });
    const { holder } = await open(undefined, [row("a"), row("b"), row("p1")]);
    const place = () => holder.querySelector(".pe-position-text")!.textContent;
    holder.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === "Move Lamp up")!.click();
    await vi.waitFor(() => expect(waitingFor("/entries/order", "PUT")).toHaveLength(1));
    expect(waitingFor("/entries/order", "PUT")[0]!.body).toEqual({ ids: ["a", "p1", "b"], was: ["a", "b", "p1"] });
    expect(place()).toContain("2 of 3");
    waitingFor("/entries/order", "PUT")[0]!.answer({ error: "conflict", message: "The projects changed." }, 409);
    await vi.waitFor(() => expect(place()).toContain("3 of 3"));
    expect(toasts()).toContain("The projects changed.");
    expect(waitingFor("/entries/p1", "PUT")).toEqual([]);
  });

  it("is saved before it is moved when it is new, because the list has it from its first save on", async () => {
    entry.slug = "draft-p1";
    try {
      const { holder } = await open(undefined, [{ ...entry, id: "a" }]);
      expect(holder.querySelector(".pe-position-text")!.textContent).toContain("2 of 2");
      holder.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === "Move Lamp up")!.click();
      await vi.waitFor(() => expect(waitingFor("/entries/p1", "PUT")).toHaveLength(1));
      expect(waitingFor("/entries/order", "PUT")).toEqual([]);
      waitingFor("/entries/p1", "PUT")[0]!.answer({ version: 2, updatedAt: "2026-12-28T00:00:00.000Z" });
      await vi.waitFor(() => expect(waitingFor("/entries/order", "PUT")).toHaveLength(1));
      expect((waitingFor("/entries/order", "PUT")[0]!.body as { ids: string[] }).ids).toEqual(["p1", "a"]);
      // Reads of the projects wait for a pending order, also those of the next test.
      waitingFor("/entries/order", "PUT")[0]!.answer({ ok: true });
      await pause();
    } finally {
      entry.slug = "lamp";
    }
  });

  it("asks before it is left while its icon is on its way, which then changes nothing", async () => {
    let isOpen = true;
    const { screen, holder } = await open(() => isOpen);
    expect(screen.leaveWarning!()).toBeNull();
    const give = picking();
    named(holder, "Change icon").click();
    await give();
    expect(screen.leaveWarning!()).not.toBeNull();
    named(holder, "Publish").click();
    isOpen = false;
    router.router.opened += 1;
    waitingFor("/media", "POST")[0]!.answer({ media: { id: "icon1", url: "/media/icon.png", variants: [], mime: "image/png", width: null, height: null } });
    await pause(1200);
    expect(asked.filter((one) => one.method !== "GET").map((one) => one.path.split("?")[0])).toEqual(["/media"]);
  });
});

/** Answers the next file picker with one image once the returned function runs. */
function picking(): (uploads?: number) => Promise<void> {
  const create = page.createElement;
  let picker: FakeElement | null = null;
  page.createElement = (tag) => {
    const made = create(tag);
    if (tag === "input") picker = made;
    return made;
  };
  return async (uploads = 1) => {
    await vi.waitFor(() => expect(picker).not.toBeNull());
    page.createElement = create;
    Object.assign(picker!, { files: [new File(["x"], "photo.png", { type: "image/png" })] });
    picker!.dispatchEvent(new FakeEvent("change"));
    await vi.waitFor(() => expect(waitingFor("/media", "POST")).toHaveLength(uploads));
  };
}

describe("a file for a form", () => {
  it("is none when the picker is cancelled, so its button works again", async () => {
    const { pickFiles } = await import("#admin/components/upload");
    const create = page.createElement;
    let picker: FakeElement | null = null;
    page.createElement = (tag) => (picker = create(tag));
    try {
      const picked = pickFiles(false);
      picker!.dispatchEvent(new FakeEvent("cancel"));
      expect(await Promise.race([picked, pause(100)])).toEqual([]);
    } finally {
      page.createElement = create;
    }
  });

  it("is waited for by Save changes of a profile, and asked about when the profile is left", async () => {
    const profile = { name: "Asha", bio: "", website: "", slug: "asha", path: "https://site.example/author/asha", showBox: true, photo: null, social: {} };
    vi.stubGlobal("createImageBitmap", async () => ({ width: 500, height: 500, close: () => undefined }));
    reply = ({ method, path }) => (method === "GET" && path === "/me/profile" ? { profile } : method === "GET" ? { content: {}, counts: {} } : null);
    const screen = (await import("#admin/screens/account")).default as unknown as { leaveWarning: () => string | null; render: (context: unknown) => FakeElement };
    const holder = screen.render(context({}));
    await vi.waitFor(() => expect(named(holder, "Save changes")).toBeDefined());
    const give = picking();
    named(holder, "Upload photo").click();
    await give();
    expect(screen.leaveWarning()).not.toBeNull();
    const groups = () => (holder.querySelectorAll(".set-group") as Lockable[]).map((group) => group.inert ?? false);
    named(holder, "Save changes").click();
    await pause();
    expect(waitingFor("/me/profile", "PUT")).toEqual([]);
    // An edit made while the photo is waited for would be saved without another press.
    expect(groups()).not.toContain(false);
    waitingFor("/media", "POST")[0]!.answer({ media: { id: "photo1", url: "/media/photo.png", variants: [], mime: "image/png", width: null, height: null } });
    await vi.waitFor(() => expect(waitingFor("/me/profile", "PUT")).toHaveLength(1));
    expect(JSON.stringify(waitingFor("/me/profile", "PUT")[0]!.body)).toContain("photo1");
  });
});

const stored = (id: string) => ({ media: { id, url: `/media/${id}.png`, variants: [], mime: "image/png", width: null, height: null } });
const picture = () => new File(["x"], "photo.png", { type: "image/png" });

describe("uploads and the screen they belong to", () => {
  it("are not waited for, sent or put in once another copy of the text took the place of theirs", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const { uploadsReady, isUploadingHere } = await import("#admin/components/upload");
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1" }, draft: {} }) as unknown as { draft: object; upload: () => Promise<object | null>; uploadImages: (isWanted: () => boolean, onPicked: () => void) => Promise<object[]> };
    const starts = [() => editor.upload(), () => editor.uploadImages(() => true, () => undefined)];
    for (const [index, start] of starts.entries()) {
      const give = picking();
      const sending = start();
      await give(index + 1);
      expect(isUploadingHere()).toBe(true);
      const ready = uploadsReady();
      editor.draft = {};
      expect(isUploadingHere()).toBe(false);
      waitingFor("/media", "POST")[index]!.answer({ error: "too_large", message: "Too large." }, 413);
      await sending;
      expect(await ready).toBe(true);
    }
    // The text was replaced while the file picker was open: nothing is sent.
    const give = picking();
    const late = editor.upload();
    editor.draft = {};
    await give(2);
    expect(await late).toBeNull();
    // A file that is wanted still gets there.
    const again = picking();
    const wanted = editor.upload();
    await again(3);
    waitingFor("/media", "POST")[2]!.answer(stored("kept"));
    expect(await wanted).toMatchObject({ id: "kept" });
  });

  it("are waited for with what comes after them, and stop a save when one fails or the screen was left", async () => {
    const { uploadFile, uploadsReady } = await import("#admin/components/upload");
    const steps: string[] = [];
    const batch = (async () => {
      for (const name of ["first", "second"]) {
        await uploadFile(picture(), { place: "projects" });
        steps.push(name);
      }
    })();
    const ready = uploadsReady().then((isReady) => steps.push(`ready ${String(isReady)}`));
    waitingFor("/media", "POST")[0]!.answer(stored("a"));
    await vi.waitFor(() => expect(waitingFor("/media", "POST")).toHaveLength(2));
    await pause();
    waitingFor("/media", "POST")[1]!.answer(stored("b"));
    await Promise.all([batch, ready]);
    expect(steps).toEqual(["first", "second", "ready true"]);

    const failing = uploadFile(picture(), { place: "projects" }).catch(() => undefined);
    const failed = uploadsReady();
    waitingFor("/media", "POST")[2]!.answer({ error: "too_large", message: "Too large." }, 413);
    await failing;
    expect(await failed).toBe(false);

    const leaving = uploadFile(picture(), { place: "projects" });
    const left = uploadsReady();
    router.router.opened += 1;
    waitingFor("/media", "POST")[3]!.answer(stored("d"));
    await leaving;
    expect(await left).toBe(false);
  });

  it("count for nothing once their file was removed or replaced", async () => {
    const { uploadFile, uploadsReady, isUploadingHere } = await import("#admin/components/upload");
    let isWanted = true;
    const given = uploadFile(picture(), { place: "projects" }, { isWanted: () => isWanted }).catch(() => undefined);
    const waiting = uploadsReady();
    expect(isUploadingHere()).toBe(true);
    isWanted = false;
    expect([isUploadingHere(), await uploadsReady()]).toEqual([false, true]);
    waitingFor("/media", "POST")[0]!.answer({ error: "too_large", message: "Too large." }, 413);
    await given;
    expect(await waiting).toBe(true);
  });

  it("are not waited for once a later one took their place, however long they take", async () => {
    const { uploadFile, uploadsReady } = await import("#admin/components/upload");
    let isWanted = true;
    void uploadFile(picture(), { place: "projects" }, { isWanted: () => isWanted });
    const later = uploadFile(picture(), { place: "projects" });
    const waiting = uploadsReady();
    waitingFor("/media", "POST")[1]!.answer(stored("later"));
    await later;
    isWanted = false;
    expect(await Promise.race([waiting, pause(200).then(() => "still waiting")])).toBe(true);
    waitingFor("/media", "POST")[0]!.answer(stored("first"));
  });

  it("are added to the gallery together with the photos ticked meanwhile", async () => {
    const { pickManyFromMedia } = await import("#admin/components/editor-media-picker");
    const photo = { id: "m1", url: "/media/m1.png", alt: "", filename: "m1.png", variants: [], mime: "image/png", width: 10, height: 10 };
    reply = ({ path }) => (path.startsWith("/media?") ? { media: [photo], page: 1, pageSize: 50, total: 1 } : null);
    const create = page.createElement;
    page.createElement = (tag) => {
      const made = create(tag);
      return tag === "dialog" ? Object.assign(made, { showModal: () => undefined, close: () => undefined }) : made;
    };
    try {
      let arrive: (items: object[]) => void = () => undefined;
      const picked = pickManyFromMedia({ title: "Choose", limit: 5, upload: (_isWanted, onPicked) => (onPicked(), new Promise((resolve) => (arrive = resolve))) });
      const dialog = pageBody.querySelector("dialog")!;
      await vi.waitFor(() => expect(dialog.querySelector("[aria-pressed]")).not.toBeNull());
      const buttons = () => dialog.querySelectorAll("button");
      buttons().find((one) => one.textContent?.includes("Upload images"))!.click();
      dialog.querySelector("[aria-pressed]")!.click();
      expect((buttons().at(-1) as unknown as { disabled: boolean }).disabled).toBe(true);
      arrive([{ ...photo, id: "new" }]);
      expect((await picked).map((item) => (item as { id: string }).id)).toEqual(["m1", "new"]);

      let isWanted = () => true;
      const cancelled = pickManyFromMedia({ title: "Choose", limit: 5, upload: (wanted) => ((isWanted = wanted), new Promise(() => undefined)) });
      const second = pageBody.querySelectorAll("dialog").at(-1)!;
      second.querySelectorAll("button").find((one) => one.textContent?.includes("Upload images"))!.click();
      expect(isWanted()).toBe(true);
      named(second, "Cancel").click();
      expect([await cancelled, isWanted()]).toEqual([[], false]);
    } finally {
      page.createElement = create;
    }
  });

  it("stay with Media when several files go on after it was left", async () => {
    const { isUploadingHere } = await import("#admin/components/upload");
    const listing = { media: [], total: 0, page: 1, pageSize: 50, folders: [], library: { files: 0, bytes: 0, missingAlt: 0 } };
    reply = ({ method }) => (method === "GET" ? listing : null);
    const screen = (await import("#admin/screens/media")).default;
    const holder = screen.render(context({})) as FakeElement;
    const upload = () => holder.querySelectorAll("button").find((one) => one.textContent?.includes("Upload"));
    await vi.waitFor(() => expect(upload()).toBeDefined());
    const create = page.createElement;
    let picker: FakeElement | null = null;
    page.createElement = (tag) => {
      const made = create(tag);
      if (tag === "input") picker = made;
      return made;
    };
    upload()!.click();
    page.createElement = create;
    Object.assign(picker!, { files: [picture(), picture()] });
    picker!.dispatchEvent(new FakeEvent("change"));
    await vi.waitFor(() => expect(waitingFor("/media", "POST")).toHaveLength(1));
    expect(isUploadingHere()).toBe(true);
    router.router.opened += 1;
    waitingFor("/media", "POST")[0]!.answer(stored("a"));
    await vi.waitFor(() => expect(waitingFor("/media", "POST")).toHaveLength(2));
    expect(isUploadingHere()).toBe(false);
    waitingFor("/media", "POST")[1]!.answer(stored("b"));
    await pause();
  });

  it("are part of what Settings saves", async () => {
    const general = { title: "Site", tagline: "", language: "en", timeZone: "UTC", dateFormat: "day-month-year", iconMediaId: null, iconUrl: null, ownerName: "", contactEmail: "", social: {} };
    reply = ({ method, path }) => (method === "GET" && path === "/settings?policy=0" ? { settings: { general }, install: {} } : null);
    const screen = (await import("#admin/screens/settings")).default;
    const holder = screen.render(context({})) as FakeElement;
    await vi.waitFor(() => expect(named(holder, "Replace")).toBeDefined());
    const give = picking();
    named(holder, "Replace").click();
    await give();
    named(holder, "Save changes").click();
    await pause();
    expect(waitingFor("/settings", "PUT")).toEqual([]);
    expect((holder.querySelectorAll(".set-group") as Lockable[]).map((group) => group.inert ?? false)).not.toContain(false);
    waitingFor("/media", "POST")[0]!.answer(stored("icon1"));
    await vi.waitFor(() => expect(waitingFor("/settings", "PUT")).toHaveLength(1));
    expect(JSON.stringify(waitingFor("/settings", "PUT")[0]!.body)).toContain("icon1");
    // One that arrives during the save is not stored by it, so the admin does not show it as the site's.
    const giveAnother = picking();
    named(holder, "Replace").click();
    await giveAnother(2);
    waitingFor("/media", "POST")[1]!.answer(stored("icon2"));
    await pause();
    waitingFor("/settings", "PUT")[0]!.answer({ settings: general });
    await vi.waitFor(() => expect((session.config as { iconUrl?: string }).iconUrl).toBe("/media/icon1.png"));
  });

  it("are part of the post that is published, and nothing goes out without them", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const { uploadFile } = await import("#admin/components/upload");
    let editor: { mode?: string; publishOpened?: number; isLeft?: boolean } = {};
    let saving = Promise.resolve(true);
    let closed: Promise<boolean> = new Promise(() => undefined);
    // Only the parts publishing touches: a whole editor needs a real page.
    let address: Promise<boolean> = Promise.resolve(true);
    const publishing = () =>
      ((editor = Object.assign(Object.create(EditorSession.prototype) as object, {
        entry: { id: "e1" }, type: "post", mode: "publish", publishOpened: 1, whenClosed: closed, settle: () => undefined, autosave: { flush: () => saving, during: (step: (version: number) => Promise<unknown>) => step(3) },
      })) as unknown as { publish: (opened: number, at: string | null, date: string | null, address: Promise<boolean>) => Promise<void> }).publish(1, null, null, address);
    const upload = uploadFile(picture(), { place: "entry" });
    const published = publishing();
    await pause();
    expect(waitingFor("/entries/e1/publish", "POST")).toEqual([]);
    waitingFor("/media", "POST")[0]!.answer(stored("cover1"));
    await upload;
    await vi.waitFor(() => expect(waitingFor("/entries/e1/publish", "POST")).toHaveLength(1));
    waitingFor("/entries/e1/publish", "POST")[0]!.answer({ version: 4, status: "published", publishedAt: null });
    await published;

    const failing = uploadFile(picture(), { place: "entry" }).catch(() => undefined);
    const refused = publishing().then(() => "published", (error: Error) => error.message);
    waitingFor("/media", "POST")[1]!.answer({ error: "too_large", message: "Too large." }, 413);
    await failing;
    expect(await refused).toBe("A picture did not get into the post, so nothing was published. Try again.");

    // Back in the text, or in a step opened since: what is typed there does not go out by itself.
    for (const [count, leave] of [[3, () => (editor.mode = "edit")], [4, () => (editor.publishOpened = 2)]] as const) {
      const slow = uploadFile(picture(), { place: "entry" });
      const stopped = publishing().then(() => "published", (error: Error) => error.message);
      leave();
      waitingFor("/media", "POST")[count - 1]!.answer(stored("late"));
      await slow;
      expect(await stopped).toBe("You closed the Publish step before everything was saved, so nothing was published.");
    }
    // Closing it says so at once, not when the upload ends.
    let close: (isReady: boolean) => void = () => undefined;
    closed = new Promise((resolve) => (close = resolve));
    const endless = uploadFile(picture(), { place: "entry" });
    const left = publishing().then(() => "published", (error: Error) => error.message);
    editor.mode = "edit";
    close(false);
    expect(await left).toContain("nothing was published");
    waitingFor("/media", "POST")[4]!.answer(stored("later"));
    await endless;
    // The save takes along what is typed while it runs.
    let finish: (isSaved: boolean) => void = () => undefined;
    saving = new Promise((resolve) => (finish = resolve));
    const during = publishing().then(() => "published", (error: Error) => error.message);
    await pause();
    editor.mode = "edit";
    finish(true);
    expect(await during).toContain("nothing was published");
    // Left by Back, which closes nothing in the step itself.
    closed = new Promise(() => undefined);
    saving = new Promise((resolve) => (finish = resolve));
    const gone = publishing().then(() => "published", (error: Error) => error.message);
    await pause();
    editor.isLeft = true;
    finish(true);
    expect(await gone).toContain("nothing was published");
    // A picture that fails while the address is still being checked counts, and so does an address that cannot be used.
    saving = Promise.resolve(true);
    let checked: (isUsable: boolean) => void = () => undefined;
    address = new Promise((resolve) => (checked = resolve));
    const lost = uploadFile(picture(), { place: "entry" }).catch(() => undefined);
    const without = publishing().then(() => "published", (error: Error) => error.message);
    waitingFor("/media", "POST").at(-1)!.answer({ error: "too_large", message: "Too large." }, 413);
    await lost;
    await pause();
    checked(true);
    expect(await without).toContain("A picture did not get into the post");
    address = Promise.resolve(false);
    expect(await publishing().then(() => "published", (error: Error) => error.message)).toBe("The address you typed cannot be used, so nothing was published. Change it under Search and sharing.");
    // The step shows what the entry is, so it does not open while a change is about to replace that.
    const waiting = Object.assign(Object.create(EditorSession.prototype) as object, { stepping: true, publishOpened: 1 }) as unknown as { publishOpened: number; openPublish: () => Promise<void> };
    await waiting.openPublish();
    expect([waiting.publishOpened, toasts().includes("The last change is still on its way.")]).toEqual([1, true]);
    expect(waitingFor("/entries/e1/publish", "POST")).toHaveLength(1);
  });
});

/** A stand-in for the autosave's hold on saves while the entry is replaced. */
const during = (step: (version: number) => Promise<unknown>) => step(3);

describe("restoring a revision", () => {
  it("saves nothing of the old text once it began, such as a picture that arrives, unless it fails", async () => {
    const [{ EditorSession }, { Autosave }] = await Promise.all([import("#admin/components/editor-session"), import("#admin/components/editor-autosave")]);
    const conflicts: string[] = [];
    const start = () => {
      const autosave = new Autosave({ entryId: "e1", version: 3, collect: () => ({ title: "Old text" }), onState: () => undefined, onSaved: () => undefined, onConflict: () => conflicts.push("conflict"), onError: () => undefined });
      const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1" }, mode: "revisions", isLeft: false, backToEditing: () => undefined, autosave, apply: (data: { entry: { version: number } }) => autosave.resume(data.entry.version, false) }) as unknown as { restore: (revision: object) => Promise<void> };
      return { autosave, restoring: editor.restore({ id: "r1" }) };
    };
    const { autosave, restoring } = start();
    await vi.waitFor(() => expect(waitingFor("/entries/e1/revisions/r1/restore", "POST")).toHaveLength(1));
    autosave.changed();
    waitingFor("/entries/e1/revisions/r1/restore", "POST")[0]!.answer({ version: 4 });
    await vi.waitFor(() => expect(waitingFor("/entries/e1", "GET")).toHaveLength(1));
    autosave.changed();
    void autosave.flush();
    await pause();
    waitingFor("/entries/e1", "GET")[0]!.answer({ entry: { version: 4 } });
    await restoring;
    await pause();
    expect([waitingFor("/entries/e1", "PUT").length, autosave.version, autosave.unsaved, conflicts]).toEqual([0, 4, false, []]);
    const refused = start();
    await vi.waitFor(() => expect(waitingFor("/entries/e1/revisions/r1/restore", "POST")).toHaveLength(2));
    refused.autosave.changed();
    waitingFor("/entries/e1/revisions/r1/restore", "POST")[1]!.answer({ error: "internal", message: "It failed." }, 500);
    await expect(refused.restoring).rejects.toThrow();
    await vi.waitFor(() => expect(waitingFor("/entries/e1", "PUT")).toHaveLength(1));
    refused.autosave.dispose();
  });

  it("keeps its view until the text is replaced, so nothing typed meanwhile is lost", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1" }, mode: "revisions", isLeft: false, backToEditing: () => undefined, autosave: { flush: async () => true, during } }) as unknown as { mode: string; isLeft: boolean; restore: (revision: object) => Promise<void>; setMode: (mode: string) => void };
    const restored = editor.restore({ id: "r1" });
    await vi.waitFor(() => expect(waitingFor("/entries/e1/revisions/r1/restore", "POST")).toHaveLength(1));
    editor.setMode("edit");
    expect(editor.mode).toBe("revisions");
    editor.isLeft = true;
    waitingFor("/entries/e1/revisions/r1/restore", "POST")[0]!.answer({ version: 4 });
    await vi.waitFor(() => expect(waitingFor("/entries/e1").at(-1)!.path).toBe("/entries/e1"));
    waitingFor("/entries/e1").at(-1)!.answer({});
    await restored;
  });
});

describe("keeping a post published after a late cancel", () => {
  it("keeps the step open from the save on, so nothing typed in the text is replaced", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    let saved: (isSaved: boolean) => void = () => undefined;
    const make = (mode: string) =>
      Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1" }, mode, publishOpened: 1, isLeft: false, whenClosed: new Promise(() => undefined), reload: async () => undefined, backToEditing: () => undefined, autosave: { flush: () => new Promise((resolve) => (saved = resolve)), during } }) as unknown as { mode: string; keepPublished: (opened: number, address: Promise<boolean>) => Promise<void>; restore: (revision: object) => Promise<void>; setMode: (mode: string) => void };
    const kept = make("publish");
    const keeping = kept.keepPublished(1, Promise.resolve(true));
    await pause();
    kept.setMode("edit");
    expect(kept.mode).toBe("publish");
    saved(true);
    await keeping;
    const old = make("revisions");
    const restoring = old.restore({ id: "r1" }).catch(() => "refused");
    old.setMode("edit");
    expect(old.mode).toBe("revisions");
    saved(false);
    expect(await restoring).toBe("refused");
  });

  it("leaves the step open on a page kept for copying, with what was typed there since", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    let backs = 0;
    const make = (mode: string) =>
      Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1" }, mode, publishOpened: 1, isLeft: false, whenClosed: new Promise(() => undefined), reload: async () => undefined, backToEditing: () => (backs += 1), autosave: { flush: async () => true, during } }) as unknown as { keepPublished: (opened: number, address: Promise<boolean>) => Promise<void>; restore: (revision: object) => Promise<void>; closePublish: (opened: number) => void };
    reply = () => ({ ok: true });
    const steps = async () => {
      await make("publish").keepPublished(1, Promise.resolve(true));
      await make("revisions").restore({ id: "r1" });
      make("publish").closePublish(1);
    };
    await steps();
    expect(backs).toBe(3);
    session.keptToCopy = true;
    await steps();
    expect(backs).toBe(3);
  });
});

describe("changes to a live post that wait for a time", () => {
  const later = "2027-03-14T08:30:00.000Z";

  it("are said to be scheduled, stay cancellable, and leave the live date alone when they are cancelled", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const since = "2026-12-20T09:00:00.000Z";
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, {
      entry: { id: "e1", status: "published", published_at: since, scheduled_for: null }, scheduledCopy: null, unpublishedChanges: true, publishOpened: 1,
      autosave: { unsaved: false, current: "saved", during: (step: (version: number) => Promise<unknown>) => step(3) },
      allIn: async () => undefined, saveFirst: async () => undefined, stillOpen: () => undefined, showPlace: () => undefined, showSave: () => undefined, closePublish: () => undefined,
    }) as unknown as { entry: object; scheduledCopy: object | null; unpublishedChanges: boolean; publish: (opened: number, at: string | null, date: null, address: Promise<boolean>) => Promise<void>; cancelSchedule: () => Promise<void> };
    reply = ({ method, path }) =>
      path.endsWith("/publish") ? { version: 4, status: "published", publishedAt: since, scheduledFor: later, liveCopy: { savedAt: since, editedSince: true }, scheduledCopy: { savedAt: "2026-12-27T09:00:00.000Z", editedSince: false } } : path.endsWith("/unschedule") ? { version: 5, status: "published", publishedAt: since, scheduledFor: null, liveCopy: { savedAt: since, editedSince: true } } : method === "GET" ? { counts: {}, content: {} } : null;
    await editor.publish(1, later, null, Promise.resolve(true));
    expect(toasts()).toContain("Scheduled.");
    expect(toasts()).not.toContain("Published.");
    expect([editor.entry, editor.scheduledCopy, editor.unpublishedChanges]).toEqual([{ id: "e1", status: "published", published_at: since, scheduled_for: later }, { savedAt: "2026-12-27T09:00:00.000Z", editedSince: false }, true]);
    await editor.cancelSchedule();
    expect([editor.entry, editor.scheduledCopy, editor.unpublishedChanges]).toEqual([{ id: "e1", status: "published", published_at: since, scheduled_for: null }, null, true]);
  });

  it("name the section the live copy is in when it is unpublished", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    await withDialogs(async () => {
      const editor = Object.assign(Object.create(EditorSession.prototype) as object, { type: "post", entry: { status: "published" }, titleField: { value: "Hello" }, sections: [], draft: { section: "/reviews" }, liveCopy: { path: "/hello", section: "/news" }, address: () => "/hello" }) as unknown as { unpublish: () => Promise<void> };
      const asking = editor.unpublish();
      await vi.waitFor(() => expect(pageBody.textContent).toContain("it leaves the News list"));
      named(pageBody, "Cancel").click();
      await asking;
    });
  });

  it("show their schedule in the Publish step", async () => {
    const { publishPanel } = await import("#admin/components/editor-publish");
    const nothing = () => undefined;
    reply = ({ method, path }) => (method === "GET" && path === "/me" ? { siteTimeZone: "UTC" } : method === "GET" ? { menus: { header: [], footer: [] }, terms: [], settings: {}, content: {}, counts: {} } : null);
    const draft = { title: "Hello", excerpt: "", seo_title: "", seo_description: "", cover_media_id: null, slug: "hello", tags: [], category: null, section: null, sectionChanged: false, pinned: false, fields: {} };
    const element = publishPanel({ entry: { id: "e1", type: "post", status: "published", slug: "hello", public_path: "/hello", published_at: "2026-12-20T09:00:00.000Z", scheduled_for: later }, draft, scheduledCopy: () => null, changed: nothing, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: nothing, sections: [], onClose: nothing } as never) as FakeElement;
    await vi.waitFor(() => expect(named(element, "Cancel schedule")).toBeDefined());
    expect(named(element, "Publish changes")).toBeUndefined();
    expect(element.textContent).toContain("scheduled for");
  });

  it("say so once the post is edited beside the card, and keep a time that is being chosen", async () => {
    const { publishPanel } = await import("#admin/components/editor-publish");
    const nothing = () => undefined;
    reply = ({ method, path }) => (method === "GET" && path === "/me" ? { siteTimeZone: "UTC" } : method === "GET" ? { menus: { header: [], footer: [] }, terms: [], settings: {}, content: {}, counts: {} } : null);
    const { EditorSession } = await import("#admin/components/editor-session");
    let refresh: () => void = nothing;
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { mode: "publish", scheduledCopy: { section: "/journal", savedAt: "2026-12-27T09:00:00.000Z", editedSince: false }, refreshPublish: () => refresh() }) as unknown as { scheduledCopy: object; markEditedSinceScheduled: () => void };
    const draft = { title: "Hello", excerpt: "", seo_title: "", seo_description: "", cover_media_id: null, slug: "hello", tags: [], category: null, section: "/letters", sectionChanged: true, pinned: false, fields: {} };
    const open = (status: string) =>
      publishPanel({ entry: { id: "e1", type: "post", status, slug: "hello", public_path: "/hello", published_at: "2026-12-20T09:00:00.000Z", scheduled_for: later }, draft, scheduledCopy: () => editor.scheduledCopy, changed: nothing, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: (show: () => void) => (refresh = show), sections: [], onClose: nothing } as never) as FakeElement;
    const live = open("published");
    await vi.waitFor(() => expect(live.textContent).toContain("Until then visitors see the version live since"));
    expect(live.textContent).not.toContain("You have edited the post");
    // The section of the copy that waits, not the one chosen since.
    expect(live.textContent).toContain("in Journal.");
    editor.markEditedSinceScheduled();
    await vi.waitFor(() => expect(live.textContent).toContain("You have edited the post"));
    // Taken off the site before it was scheduled: the date it had then is no live date.
    editor.scheduledCopy = { savedAt: "2026-12-27T09:00:00.000Z", editedSince: false };
    const never = open("scheduled");
    await vi.waitFor(() => expect(never.textContent).toContain("Until then it is not on the site."));
    named(never, "Change time").click();
    await vi.waitFor(() => expect(never.textContent).toContain("Schedule “Hello”"));
    editor.markEditedSinceScheduled();
    await pause();
    expect(never.textContent).toContain("Schedule “Hello”");
  });

  it("keep the answer of a cancel that came too late, whatever is edited beside it", async () => {
    const { publishPanel } = await import("#admin/components/editor-publish");
    const { ApiError } = await import("#admin/api");
    const nothing = () => undefined;
    reply = ({ method, path }) => (method === "GET" && path === "/me" ? { siteTimeZone: "UTC" } : method === "GET" ? { menus: { header: [], footer: [] }, terms: [], settings: {}, content: {}, counts: {} } : null);
    const draft = { title: "Hello", excerpt: "", seo_title: "", seo_description: "", cover_media_id: null, slug: "hello", tags: [], category: null, section: null, sectionChanged: false, pinned: false, fields: {} };
    const open = async () => {
      const step = { copy: { savedAt: "2026-12-27T09:00:00.000Z", editedSince: false }, edit: nothing as () => void, fail: nothing as (code: string) => void };
      const cancelSchedule = () => new Promise<void>((_done, reject) => (step.fail = (code) => reject(new ApiError(409, { error: code, code, message: "No." } as never))));
      const card = publishPanel({ entry: { id: "e1", type: "post", status: "published", slug: "hello", public_path: "/hello", published_at: "2026-12-20T09:00:00.000Z", scheduled_for: later }, draft, scheduledCopy: () => step.copy, cancelSchedule, changed: nothing, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: (show: () => void) => (step.edit = show), sections: [], onClose: nothing } as never) as FakeElement;
      await vi.waitFor(() => expect(named(card, "Cancel schedule")).toBeDefined());
      const edit = async () => {
        step.copy = { ...step.copy, editedSince: true };
        step.edit();
        await pause();
      };
      return { card, step, edit };
    };
    const during = await open();
    named(during.card, "Cancel schedule").click();
    await during.edit();
    during.step.fail("already_published");
    await vi.waitFor(() => expect(during.card.textContent).toContain("were already published"));

    const after = await open();
    named(after.card, "Cancel schedule").click();
    after.step.fail("already_published");
    await vi.waitFor(() => expect(after.card.textContent).toContain("were already published"));
    await after.edit();
    expect(named(after.card, "Keep it published")).toBeDefined();

    // Refused for another reason, the schedule still stands, and the card says what the edit meanwhile means.
    const refused = await open();
    named(refused.card, "Cancel schedule").click();
    await refused.edit();
    expect(refused.card.textContent).not.toContain("You have edited the post");
    refused.step.fail("stale_version");
    await vi.waitFor(() => expect(refused.card.textContent).toContain("You have edited the post"));
  });

  it("take the date from the server when the post went live by itself since it was opened", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1", status: "scheduled", published_at: null, scheduled_for: later }, autosave: { unsaved: false, current: "saved" }, showPlace: () => undefined, showSave: () => undefined }) as unknown as { entry: { published_at: string | null }; settle: (result: object, step: string) => void };
    reply = ({ method }) => (method === "GET" ? { counts: {}, content: {} } : null);
    editor.settle({ version: 5, status: "published", publishedAt: "2026-12-27T10:00:00.000Z", scheduledFor: later }, "schedule");
    expect(editor.entry.published_at).toBe("2026-12-27T10:00:00.000Z");
  });
});

describe("the address of an entry in the editor", () => {
  it("is the live one, also for a post that was first published since the editor opened", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const copied: string[] = [];
    vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => void copied.push(text) } });
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1", status: "draft", public_path: "/draft-1a2b", published_at: null, scheduled_for: null }, draft: { slug: "hello" }, liveCopy: null, unpublishedChanges: true, autosave: { unsaved: false, current: "saved" }, showPlace: () => undefined, showSave: () => undefined }) as unknown as { draft: { slug: string }; unpublishedChanges: boolean; copyLink: () => Promise<void>; settle: (result: object, step: string) => void };
    reply = ({ method }) => (method === "GET" ? { counts: {}, content: {} } : null);
    try {
      await editor.copyLink();
      // Gone live by itself and given another time since: what is live has every edit.
      editor.settle({ version: 5, status: "published", publishedAt: "2026-12-27T10:00:00.000Z", scheduledFor: "2027-03-14T08:30:00.000Z", liveCopy: { path: "/hello", savedAt: "2026-12-27T09:00:00.000Z", editedSince: false } }, "schedule");
      expect(editor.unpublishedChanges).toBe(false);
      editor.draft.slug = "hello-again";
      await editor.copyLink();
      expect(copied.map((one) => new URL(one).pathname)).toEqual(["/hello", "/hello"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is the new one once a cancel came too late", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const { ApiError } = await import("#admin/api");
    const body = { error: "conflict", code: "already_published", message: "Too late.", status: "published", publishedAt: "2026-12-27T10:00:00.000Z", scheduledFor: null, liveCopy: { path: "/moved", savedAt: "2026-12-27T09:00:00.000Z", editedSince: false }, scheduledCopy: null };
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { entry: { id: "e1", status: "published", scheduled_for: "2027-03-14T08:30:00.000Z" }, draft: { slug: "moved" }, liveCopy: { path: "/before", savedAt: "2026-12-20T09:00:00.000Z", editedSince: true }, autosave: { unsaved: false, current: "saved", flush: async () => true, during: async () => Promise.reject(new ApiError(409, body)) }, showPlace: () => undefined, showSave: () => undefined }) as unknown as { address: () => string; cancelSchedule: () => Promise<void> };
    reply = ({ method }) => (method === "GET" ? { counts: {}, content: {} } : null);
    await expect(editor.cancelSchedule()).rejects.toThrow("Too late.");
    expect(editor.address()).toBe("/moved");
  });

  it("is the one its menu place and the list of pages go by", async () => {
    const item = { label: "About", url: "/about", children: [] };
    reply = ({ path }) => (path === "/menus" ? { menus: { header: [item], footer: [] } } : path.startsWith("/entries") ? { entries: [{ id: "p1", title: "About", status: "published", public_path: "/about-us", live_path: "/about", tags: [], updated_at: "2026-12-27T00:00:00.000Z" }], total: 1, page: 1, pageSize: 20, counts: {} } : { terms: [], settings: {}, menus: { header: [item], footer: [] }, counts: {}, content: {} });
    sessionModule.session.me = { ...sessionModule.session.me, role: "owner" } as never;
    const pages = (await import("#admin/screens/pages")).default.render(context({})) as FakeElement;
    await vi.waitFor(() => expect(pages.querySelector(".lists-menu")?.textContent).toBe("Header"));
    const { publishPanel } = await import("#admin/components/editor-publish");
    const nothing = () => undefined;
    const draft = { title: "About", excerpt: "", seo_title: "", seo_description: "", cover_media_id: null, slug: "about-us", tags: [], category: null, section: null, sectionChanged: false, pinned: false, fields: {} };
    const step = publishPanel({ entry: { id: "p1", type: "page", status: "published", slug: "about-us", public_path: "/about-us", published_at: null, scheduled_for: null }, address: "/about", draft, scheduledCopy: () => null, changed: nothing, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: nothing, sections: [], onClose: nothing } as never) as FakeElement;
    const inHeader = () => step.querySelectorAll("label").find((one) => one.textContent === "Header menu")?.querySelector("input") as unknown as { checked: boolean } | undefined;
    await vi.waitFor(() => expect(inHeader()).toBeDefined());
    expect(inHeader()!.checked).toBe(true);
  });
});

describe("a list whose last page has become empty", () => {
  it("shows the page before it, for posts and for files", async () => {
    const { entryListScreen } = await import("#admin/components/lists-entries");
    const row = { id: "p1", title: "First light", status: "draft", tags: [] };
    reply = ({ path }) => (!path.startsWith("/entries") ? { terms: [], settings: {} } : { entries: path.includes("page=3") ? [] : [row], total: 20, page: 1, pageSize: 10, counts: {} });
    const config = { type: "note", title: "Notes", many: "notes", one: "note", statuses: [{ value: "all", label: "All" }], filters: false, columns: [{ label: "Title", className: "", cell: (one: typeof row) => Object.assign(new FakeElement("td"), { textContent: one.title }) }], note: "" };
    const list = entryListScreen(config, { ...context({}), query: new URLSearchParams("page=3") }) as FakeElement;
    await vi.waitFor(() => expect(list.textContent).toContain("First light"));
    expect(asked.filter((one) => one.path.startsWith("/entries")).map((one) => /page=\d+/.exec(one.path)?.[0])).toEqual(["page=3", "page=2"]);
    expect(list.textContent).toContain("11–20 of 20");

    asked.length = 0;
    const file = { id: "a", alt: "", url: "/media/a.jpg", folder: "library", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha", trashed_at: null };
    reply = ({ path }) => (/^\/media(\?|$)/.test(path) ? { media: path.includes("page=2") ? [] : [file], total: 40, page: 1, pageSize: 40, folders: [], library: { files: 40, bytes: 1, missingAlt: 0 } } : { usedIn: [] });
    const media = (await import("#admin/screens/media")).default.render({ ...context({}), query: new URLSearchParams("page=2") }) as FakeElement;
    await vi.waitFor(() => expect(media.querySelectorAll(".media-tile")).toHaveLength(1));
    expect(media.textContent).not.toContain("No files here yet");
  });
});

describe("the editor's other steps", () => {
  const make = async (parts: object) => Object.assign(Object.create((await import("#admin/components/editor-session")).EditorSession.prototype) as object, { entry: { id: "e1" }, type: "post", publishOpened: 0, titleField: { value: "Hello" }, ...parts });

  it("leave a view alone that was opened while the way to Revisions was saving", async () => {
    let saved: (isSaved: boolean) => void = () => undefined;
    const shown: string[] = [];
    const editor = (await make({ mode: "edit", autosave: { flush: () => new Promise((resolve) => (saved = resolve)) }, setMode: (mode: string) => shown.push(mode) })) as unknown as { mode: string; openRevisions: () => Promise<void> };
    const opening = editor.openRevisions();
    editor.mode = "publish";
    saved(true);
    await opening;
    expect(shown).toEqual([]);
  });

  it("leave the view alone that the person kept to copy from, when a conflict or Revisions arrives after it", async () => {
    const shown: string[] = [];
    let saved: (isSaved: boolean) => void = () => undefined;
    const editor = (await make({ mode: "publish", autosave: { flush: () => new Promise((resolve) => (saved = resolve)) }, setMode: (mode: string) => shown.push(mode) })) as unknown as { openConflict: () => Promise<void>; openRevisions: () => Promise<void> };
    const opening = [editor.openConflict(), editor.openRevisions()];
    await vi.waitFor(() => expect(waitingFor("/entries/e1/revisions")).toHaveLength(1));
    session.keptToCopy = true;
    try {
      for (const one of [...waitingFor("/entries/e1", "GET")]) one.answer({ entry: { id: "e1", title: "", subtitle: "", body_json: "", updated_at: "2026-12-27T09:00:00.000Z" } });
      waitingFor("/entries/e1/revisions")[0]?.answer({ revisions: [] });
      saved(false);
      await Promise.all(opening);
    } finally {
      session.keptToCopy = false;
    }
    expect(shown).toEqual([]);
    expect(toasts()).toBe("");
  });

  it("do not bin an entry while it is being published, or replace it on a page kept for copying", async () => {
    const applied: unknown[] = [];
    const editor = (await make({ mode: "edit", stepping: true, autosave: { during }, apply: (data: unknown) => applied.push(data) })) as unknown as { trash: () => Promise<void>; reload: () => Promise<void> };
    const made = page.createElement;
    page.createElement = (tag) => {
      const element = made.call(page, tag);
      return tag === "dialog" ? Object.assign(element, { showModal: () => undefined, close: () => undefined }) : element;
    };
    try {
      const binning = editor.trash();
      named(pageBody, "Move to trash").click();
      await binning;
    } finally {
      page.createElement = made;
    }
    expect(waitingFor("/entries/e1", "DELETE")).toEqual([]);
    expect(toasts()).toContain("still on its way");
    const reading = editor.reload();
    session.keptToCopy = true;
    await pause();
    waitingFor("/entries/e1")[0]!.answer({ entry: {} });
    await reading;
    expect(applied).toEqual([]);
  });
});

describe("the Publish step", () => {
  const panel = async (extra: object, button = "Publish page") => {
    const { publishPanel } = await import("#admin/components/editor-publish");
    const draft = { title: "Hello", excerpt: "", seo_title: "", seo_description: "", cover_media_id: null as string | null, slug: "hello", tags: [], category: null, section: null, sectionChanged: false, pinned: false, fields: {} };
    const nothing = () => undefined;
    reply = ({ method, path }) => (method === "GET" && path === "/appearance" ? { menus: { header: [], footer: [] } } : method === "GET" && !path.startsWith("/slug-check") ? { terms: [], settings: {}, content: {}, counts: {} } : null);
    const options = { entry: { id: "e1", type: "page", status: "draft", slug: "hello", public_path: "/hello" }, draft, scheduledCopy: () => null, changed: nothing, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: () => undefined, sections: [], fromMedia: async () => null, upload: async () => null, onClose: nothing, publish: async () => undefined, cancelSchedule: async () => undefined, unpublish: nothing, reload: nothing, onDone: nothing, ...extra };
    const element = publishPanel(options) as FakeElement;
    const again = async () => {
      const next = publishPanel(options) as FakeElement;
      await vi.waitFor(() => expect(named(next, "Publish page")).toBeDefined());
      return next;
    };
    await vi.waitFor(() => expect(named(element, button)).toBeDefined());
    return { element, draft, again };
  };

  it("changes nothing with an address check that ends after another text took the place of its draft", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    let changes = 0;
    const { element, draft } = await panel({ changed: () => (changes += 1) });
    const field = element.querySelectorAll("input").find((one) => one.value === "hello")!;
    input(field, "elsewhere");
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(1));
    const nothing = () => undefined;
    const editor = Object.assign(Object.create(EditorSession.prototype) as object, { draft, autosave: { resume: nothing }, titleField: new FakeElement("textarea"), subtitleField: new FakeElement("textarea"), prose: { load: nothing }, showPlace: nothing }) as unknown as { apply: (data: object, keepChanges: boolean) => void };
    editor.apply({ entry: { id: "e1", version: 4, title: "Theirs", subtitle: "", body_json: "", fields_json: "{}", slug: "hello" }, tags: [], revisionCount: 1 }, false);
    waitingFor("/slug-check")[0]!.answer({ ok: true });
    await pause();
    expect([draft.slug, changes]).toEqual(["hello", 0]);
  });

  it("says what went wrong as a message once it was closed", async () => {
    let refuse: (error: Error) => void = () => undefined;
    const { element } = await panel({ publish: () => new Promise<void>((_resolve, reject) => (refuse = reject)) });
    named(element, "Publish page").click();
    await pause();
    element.querySelector(".ed-pub-error")!.isConnected = false;
    refuse(new api.ApiError(409, { error: "conflict", message: "Someone saved a newer version." }));
    await vi.waitFor(() => expect(toasts()).toContain("Someone saved a newer version."));
  });

  it("takes no input in its fields until what was submitted is out", async () => {
    let finish: () => void = () => undefined;
    const { element } = await panel({ publish: async (_at: null, _date: null, _address: unknown, afterwards: () => Promise<void>) => {
        await new Promise<void>((resolve) => (finish = resolve));
        await afterwards();
      } });
    const excerpt = element.querySelector("textarea")!;
    const isHeld = () => {
      for (let part: Lockable | null = excerpt; part; part = part.parentNode) if (part.inert) return true;
      return false;
    };
    named(element, "Publish page").click();
    expect(isHeld()).toBe(true);
    await pause();
    finish();
    await pause();
    expect(isHeld()).toBe(false);

    // The menu place is stored after the page is out, and is still part of it.
    const box = element.querySelectorAll("input").find((one) => one.getAttribute("type") === "checkbox")!;
    box.checked = true;
    named(element, "Publish page").click();
    await pause();
    finish();
    await vi.waitFor(() => expect(waitingFor("/menus/header", "PUT")).toHaveLength(1));
    expect(isHeld()).toBe(true);
    waitingFor("/menus/header", "PUT")[0]!.answer({ ok: true });
    await pause();
    expect(isHeld()).toBe(false);
  });

  it("takes no other date or time while the one chosen is being stored", async () => {
    const { element } = await panel({ entry: { id: "e1", type: "post", status: "draft", slug: "hello", public_path: "/hello" }, publish: () => new Promise(() => undefined) }, "Schedule");
    named(element, "Schedule").click();
    await vi.waitFor(() => expect(element.querySelector(".ed-sched-card")).not.toBeNull());
    const card = element.querySelector(".ed-sched-card") as Lockable;
    named(card, "Schedule").click();
    expect(card.inert).toBe(true);
  });

  it("stores the menu place as part of the publish, before another step may start", async () => {
    let afterwards: () => Promise<void> = async () => undefined;
    const { element } = await panel({ publish: (_at: null, _date: null, _address: unknown, rest: () => Promise<void>) => ((afterwards = rest), new Promise<void>(() => undefined)) });
    element.querySelectorAll("input").find((one) => one.getAttribute("type") === "checkbox")!.checked = true;
    named(element, "Publish page").click();
    await pause();
    expect(waitingFor("/menus/header", "PUT")).toEqual([]);
    void afterwards();
    await vi.waitFor(() => expect(waitingFor("/menus/header", "PUT")).toHaveLength(1));
  });

  it.each(["before", "during"])("keeps the button under the pointer when the time zone arrives %s publishing", async (moment) => {
    let times = 0;
    let fail: (error: Error) => void = () => undefined;
    let zoneAnswer: Asked | undefined;
    const post = { entry: { id: "e1", type: "post", status: "draft", slug: "hello", public_path: "/hello" }, publish: () => ((times += 1), new Promise<void>((_resolve, reject) => (fail = reject))) };
    const { publishPanel } = await import("#admin/components/editor-publish");
    const { draft } = await panel({});
    const answers = reply;
    reply = (one) => (one.path === "/me" ? ((zoneAnswer = one), null) : answers(one));
    const nothing = () => undefined;
    const element = publishPanel({ draft, scheduledCopy: () => null, changed: nothing, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: nothing, sections: [], onClose: nothing, ...post } as never) as FakeElement;
    await vi.waitFor(() => expect(named(element, "Publish now")).toBeDefined());
    const pressed = named(element, "Publish now");
    if (moment === "during") pressed.click();
    zoneAnswer!.answer({ user: {}, siteTimeZone: "Europe/Paris" });
    await pause();
    expect(named(element, "Publish now")).toBe(pressed);
    named(element, "Publish now").click();
    await vi.waitFor(() => expect(times).toBe(1));
    fail(new Error("down"));
    if (moment === "during") await vi.waitFor(() => expect(named(element, "Publish now")).not.toBe(pressed));
    else await vi.waitFor(() => expect((pressed as FakeElement & { disabled: boolean }).disabled).toBe(false));
    expect(times).toBe(1);
  });

  it("picks Photo when the only picture arrives in the open step, but not over a format chosen there", async () => {
    let hasPhoto = false;
    let refresh: () => void = () => undefined;
    const { element, draft } = await panel({ entry: { id: "e1", type: "post", status: "draft", slug: "hello", public_path: "/hello" }, photosOnly: () => hasPhoto, firstPhoto: () => (hasPhoto ? "/media/one.png" : null), whenBodyChanges: (show: () => void) => (refresh = show) }, "Publish now");
    const { fields } = draft as unknown as { fields: { format?: string } };
    expect(fields.format).toBeUndefined();
    hasPhoto = true;
    refresh();
    expect((draft as unknown as { fields: { format?: string } }).fields.format).toBe("photo");
    expect(element.querySelector(".ed-cover-img")!.getAttribute("src")).toBe("/media/one.png");
    // An uploaded PDF brings text, so this is no photo post after all.
    hasPhoto = false;
    refresh();
    expect((draft as unknown as { fields: { format?: string } }).fields.format).toBeUndefined();
    const choose = (value: string) => {
      const option = element.querySelectorAll("input").find((one) => one.value === value)!;
      for (const one of element.querySelectorAll("input").filter((other) => other.getAttribute("name") === option.getAttribute("name"))) one.checked = one === option;
      option.dispatchEvent(new FakeEvent("change"));
    };
    hasPhoto = true;
    refresh();
    expect((draft as unknown as { fields: { format?: string } }).fields.format).toBe("photo");
    choose("standard");
    choose("photo");
    hasPhoto = false;
    refresh();
    expect((draft as unknown as { fields: { format?: string } }).fields.format).toBe("photo");
    choose("standard");
    hasPhoto = true;
    refresh();
    expect((draft as unknown as { fields: { format?: string } }).fields.format).toBe("standard");
  });

  it("offers no schedule while the post goes out", async () => {
    const { element } = await panel({ entry: { id: "e1", type: "post", status: "draft", slug: "hello", public_path: "/hello" }, publish: () => new Promise(() => undefined) }, "Schedule");
    const schedule = named(element, "Schedule") as Lockable;
    named(element, "Publish now").click();
    schedule.click();
    await pause();
    expect([schedule.inert, element.querySelector(".ed-sched-card")]).toEqual([true, null]);
  });

  it("draws nothing for an earlier opening whose menus arrive late", async () => {
    const { draft } = await panel({});
    reply = () => null;
    const { publishPanel } = await import("#admin/components/editor-publish");
    const options = { entry: { id: "e1", type: "page", status: "draft", slug: "hello", public_path: "/hello" }, draft, scheduledCopy: () => null, changed: () => undefined, canPin: false, canChangeSection: false, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: () => undefined, sections: [], onClose: () => undefined };
    const before = waitingFor("/appearance").length;
    const [earlier, later] = [publishPanel(options as never), publishPanel(options as never)] as unknown as FakeElement[];
    waitingFor("/appearance")[before + 1]!.answer({ menus: { header: [], footer: [] } });
    await vi.waitFor(() => expect(named(later!, "Publish page")).toBeDefined());
    waitingFor("/appearance")[before]!.answer({ menus: { header: [], footer: [] } });
    await pause();
    expect(named(earlier!, "Publish page")).toBeUndefined();
  });

  it("takes the cover on its way when a later choice was cancelled, but not over one made since in a step opened again", async () => {
    const uploads: ((item: object | null) => void)[] = [];
    const { element, draft, again } = await panel({ upload: () => new Promise((resolve) => uploads.push(resolve)) });
    named(element, "Upload an image").click();
    named(element, "Choose from Media").click();
    await pause();
    uploads[0]!(stored("first").media);
    await pause();
    expect(draft.cover_media_id).toBe("first");

    named(element, "Upload an image").click();
    const reopened = await again();
    named(reopened, "Remove cover").click();
    uploads[1]!(stored("old").media);
    await pause();
    expect(draft.cover_media_id).toBeNull();

    named(element, "Upload an image").click();
    const third = await again();
    uploads[2]!(stored("shown").media);
    await pause();
    expect(third.querySelectorAll("img").some((one) => (one as unknown as { src?: string }).src === "/media/shown.png" || one.getAttribute("src") === "/media/shown.png")).toBe(true);
  });

  it("publishes with the address typed last, or not at all when that one cannot be used", async () => {
    const sent: string[] = [];
    const { element, draft, again } = await panel({ publish: async (_at: null, _date: null, usable: Promise<boolean>) => {
      if (!(await usable)) throw new api.ApiError(0, { error: "address", message: "refused" });
      sent.push(draft.slug);
    } });
    const address = (step: FakeElement) => step.querySelector(".ed-slug-input")!;
    input(address(element), "about");
    named(element, "Publish page").click();
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(1));
    expect(sent).toEqual([]);
    waitingFor("/slug-check")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(sent).toEqual(["about"]));

    await pause();
    input(address(element), "taken");
    named(element, "Publish page").click();
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(2));
    waitingFor("/slug-check")[1]!.answer({ ok: false, reason: "Taken." });
    await vi.waitFor(() => expect(element.querySelector(".ed-pub-error")!.textContent).toContain("refused"));
    expect(sent).toEqual(["about"]);

    // A check that did not get through is made again.
    input(address(element), "lamp");
    named(element, "Publish page").click();
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(3));
    waitingFor("/slug-check")[2]!.answer({ error: "down", message: "Not now." }, 503);
    await pause();
    expect(sent).toEqual(["about"]);
    named(element, "Publish page").click();
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(4));
    waitingFor("/slug-check")[3]!.answer({ ok: true });
    await vi.waitFor(() => expect(sent).toEqual(["about", "lamp"]));
    await pause();

    // The step opened again keeps the address typed before and checks it again; the check from before changes nothing.
    input(address(element), "late");
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(5));
    const next = await again();
    waitingFor("/slug-check")[4]!.answer({ ok: true });
    await pause();
    expect([draft.slug, address(next).value]).toEqual(["lamp", "late"]);
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(6));
    named(next, "Publish page").click();
    await pause();
    expect(sent).toEqual(["about", "lamp"]);
    waitingFor("/slug-check")[5]!.answer({ ok: true });
    await vi.waitFor(() => expect(sent).toEqual(["about", "lamp", "late"]));
    // One the server refused is work that is still unsent once the step is closed, and so is a suggestion on its way.
    const { hasTypedAddress } = await import("#admin/components/editor-publish");
    expect(hasTypedAddress(draft)).toBe(false);
    const last = await again();
    input(address(last), "home");
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(7));
    waitingFor("/slug-check")[6]!.answer({ ok: false, reason: "Taken.", suggestion: "home-2" });
    await vi.waitFor(() => expect(named(last, "Use home-2")).toBeDefined());
    const { EditorSession } = await import("#admin/components/editor-session");
    const closed = Object.assign(Object.create(EditorSession.prototype) as object, { ai: null, draft }) as unknown as { holdsUnsent: () => boolean };
    expect(closed.holdsUnsent()).toBe(true);
    named(last, "Use home-2").click();
    const reopened = await again();
    expect(address(reopened).value).toBe("home-2");
    await vi.waitFor(() => expect(waitingFor("/slug-check")).toHaveLength(9));
    waitingFor("/slug-check")[8]!.answer({ ok: true });
    await vi.waitFor(() => expect(closed.holdsUnsent()).toBe(false));
    // Taken by now, so the step opens with the stored one, as it did before anything was typed.
    draft.slug = "stored";
    expect(address(await again()).value).toBe("stored");
  });

  it("keeps the cover removed when an upload chosen before arrives", async () => {
    let arrive: (item: object) => void = () => undefined;
    const { element, draft } = await panel({ upload: () => new Promise((resolve) => (arrive = resolve)) });
    named(element, "Upload an image").click();
    named(element, "Remove cover").click();
    arrive(stored("late").media);
    await pause();
    expect(draft.cover_media_id).toBeNull();
    named(element, "Upload an image").click();
    arrive(stored("wanted").media);
    await pause();
    expect(draft.cover_media_id).toBe("wanted");
  });
});

describe("projects read while a new order is saved", () => {
  it("wait for it, also when it fails, so they come in the order it gave", async () => {
    const { loadAllProjects, saveOrder } = await import("#admin/components/lists-projects");
    const saved = saveOrder([{ id: "a" }]).catch(() => "failed");
    const rows = loadAllProjects();
    await pause();
    expect(asked.map((one) => one.method)).toEqual(["PUT"]);
    asked[0]!.answer({ error: "conflict", message: "Newer version." }, 409);
    expect(await saved).toBe("failed");
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[1]!.answer({ entries: [], total: 0 });
    expect(await rows).toEqual([]);
  });

  it("so does the project opened then", async () => {
    const { saveOrder } = await import("#admin/components/lists-projects");
    const saved = saveOrder([{ id: "p1" }]);
    (await import("#admin/screens/project-editor")).default.render(context({ id: "p1" }));
    await pause();
    expect(waitingFor("/entries/p1")).toEqual([]);
    waitingFor("/entries/order", "PUT")[0]!.answer({ ok: true });
    await saved;
    await vi.waitFor(() => expect(waitingFor("/entries/p1")).toHaveLength(1));
  });
});

describe("the alt text of a file whose list is read again", () => {
  const row = (alt: string) => ({ id: "m1", alt, url: "/media/a.jpg", folder: "library", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" });

  it("is the stored one in the new list too, when another file is shown or the list was asked for before the save", async () => {
    const { mediaDetail, altTurn, takeAlts } = await import("#admin/components/media-detail");
    reply = ({ method }) => (method === "GET" ? { usedIn: [] } : null);
    const field = (mediaDetail(row("Old"), { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    input(field, "New");
    field.dispatchEvent(new FakeEvent("blur"));
    await vi.waitFor(() => expect(waitingFor("/media/m1", "PUT")).toHaveLength(1));
    const askedDuringSave = altTurn();
    const during = row("Old");
    takeAlts([during], askedDuringSave);
    waitingFor("/media/m1", "PUT")[0]!.answer({ ok: true });
    await pause();
    const [late, later] = [row("Old"), row("Changed by someone else")];
    takeAlts([late], askedDuringSave);
    takeAlts([later], altTurn());
    expect([during.alt, late.alt, later.alt]).toEqual(["New", "New", "Changed by someone else"]);
  });

  it("is still unsaved work when it was cleared and the list is drawn again before that is stored", async () => {
    const { mediaDetail } = await import("#admin/components/media-detail");
    const { hasUnsentField } = await import("#admin/idle");
    reply = ({ method }) => (method === "GET" ? { usedIn: [] } : null);
    const draw = () => (mediaDetail({ ...row("Old"), id: "m2" }, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    const field = draw();
    input(field, "");
    field.dispatchEvent(new FakeEvent("blur"));
    const again = draw();
    expect(again.value).toBe("");
    const document = page as unknown as { querySelectorAll?: unknown };
    const before = document.querySelectorAll;
    document.querySelectorAll = () => [again];
    try {
      expect(hasUnsentField()).toBe(true);
      waitingFor("/media/m2", "PUT")[0]!.answer({ ok: true });
      await vi.waitFor(() => expect("unsent" in again.dataset).toBe(false));
    } finally {
      document.querySelectorAll = before;
    }
  });
});

describe("a later step of a save", () => {
  it("asks for no confirmation on the screen that is open by then", async () => {
    const { withRecentSignIn } = await import("#admin/components/reauth");
    const refused = async () => {
      throw new api.ApiError(403, { error: "recent_sign_in", message: "Confirm it's you." });
    };
    reply = ({ path }) => (path === "/me" ? { user: { id: "asha", passkeys: 0 }, signedInAgoMs: 3_600_000 } : null);
    api.pageOwner.id = "asha";
    const stillHere = router.screenGuard();
    router.router.opened += 1;
    expect(await Promise.race([withRecentSignIn(refused, "Turning a service on or off", stillHere), pause(300).then(() => "asked")])).toBeNull();
    api.pageOwner.id = null;
  });

  it("does not check a post's address once the post was left", async () => {
    const { slugField } = await import("#admin/components/editor-publish-fields");
    const root = slugField("e1", "old", "old", "site.example", () => undefined, () => undefined).element as FakeElement;
    input(root.querySelector("input")!, "new");
    router.router.opened += 1;
    await pause(700);
    expect(asked).toEqual([]);
  });
});

describe("a profile photo that is still being read", () => {
  it("is not uploaded once its form was left", async () => {
    let read: (size: object) => void = () => undefined;
    vi.stubGlobal("createImageBitmap", () => new Promise((resolve) => (read = resolve)));
    const profile = { name: "Asha", bio: "", website: "", slug: "asha", path: "https://site.example/author/asha", showBox: true, photo: null, social: {} };
    reply = ({ method, path }) => (method === "GET" && path === "/me/profile" ? { profile } : method === "GET" ? { content: {}, counts: {} } : null);
    const holder = ((await import("#admin/screens/account")).default as unknown as { render: (context: unknown) => FakeElement }).render(context({}));
    await vi.waitFor(() => expect(named(holder, "Upload photo")).toBeDefined());
    const give = picking();
    named(holder, "Upload photo").click();
    await give(0);
    await pause();
    router.router.opened += 1;
    read({ width: 500, height: 500, close: () => undefined });
    await pause();
    expect(waitingFor("/media", "POST")).toEqual([]);
  });
});

describe("the role of someone whose photo is on its way", () => {
  it("can not be changed after Save changes was pressed", async () => {
    const screen = (await import("#admin/screens/user")).default;
    vi.stubGlobal("createImageBitmap", async () => ({ width: 500, height: 500, close: () => undefined }));
    const person = { user: { id: "ben", name: "Ben", email: "ben@site.example", role: "author", created_at: "2026-12-27T00:00:00.000Z", disabled_at: null }, passkeys: [], sessions: 1, codesBlocked: false, profile: { name: "Ben", bio: "", website: "", slug: "ben", path: "https://site.example/author/ben", showBox: true, photo: null, social: {} } };
    reply = ({ method }) => (method === "GET" ? person : null);
    const holder = screen.render(context({ id: "ben" })) as FakeElement;
    await vi.waitFor(() => expect(named(holder, "Upload photo")).toBeDefined());
    const give = picking();
    named(holder, "Upload photo").click();
    await give();
    named(holder, "Save changes").click();
    await pause();
    expect((holder.querySelectorAll(".set-group") as Lockable[]).map((group) => group.inert ?? false)).not.toContain(false);
    waitingFor("/media", "POST")[0]!.answer(stored("photo1"));
    await vi.waitFor(() => expect(waitingFor("/users/ben/profile", "PUT")).toHaveLength(1));
    // One change at a time: the next test starts with none under way.
    waitingFor("/users/ben/profile", "PUT")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(toasts()).toContain("Saved."));
  });
});

describe("a refusal that arrives once its screen was left", () => {
  it("is not written into a form that left the page, so its caller says it", async () => {
    const { showFieldError } = await import("#admin/components/ui");
    const [form, field] = [new FakeElement("form"), new FakeElement("input")];
    form.append(field);
    Object.assign(field, { insertAdjacentElement: (_place: string, message: FakeElement) => form.append(message) });
    const error = new api.ApiError(400, { error: "invalid", message: "Too long.", field: "title" });
    expect(showFieldError(form, error, { title: field })).toBe(true);
    field.isConnected = false;
    expect(showFieldError(form, error, { title: field })).toBe(false);
  });

  it("shows as a message, not above another person", async () => {
    const screen = (await import("#admin/screens/user")).default;
    const person = (id: string, name: string) => ({ user: { id, name, email: `${id}@site.example`, role: "author", created_at: "2026-12-27T00:00:00.000Z", disabled_at: null }, passkeys: [], sessions: 1, codesBlocked: false, profile: { name, bio: "", website: "", slug: id, path: `https://site.example/author/${id}`, showBox: true, photo: null, social: {} } });
    reply = ({ method, path }) => (method !== "GET" ? null : path.includes("cleo") ? person("cleo", "Cleo") : person("ben", "Ben"));
    const open = async (id: string) => {
      const holder = screen.render(context({ id })) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".ppl-problem")).not.toBeNull());
      return holder;
    };
    const ben = await open("ben");
    named(ben, "Log out everywhere").click();
    await vi.waitFor(() => expect(waitingFor("/users/ben", "POST")).toHaveLength(1));
    router.router.opened += 1;
    ben.querySelector(".ppl-problem")!.isConnected = false;
    const cleo = await open("cleo");
    waitingFor("/users/ben", "POST")[0]!.answer({ error: "conflict", message: "Someone else changed Ben." }, 409);
    await vi.waitFor(() => expect(toasts()).toContain("Someone else changed Ben."));
    expect(cleo.querySelector(".ppl-problem")!.textContent).toBe("");
  });
});

describe("a list drawn again while an action on one of its items is under way", () => {
  const noMessages = { messages: [], counts: {}, total: 0, page: 1, pageSize: 20 };
  const buttonOf = (root: FakeElement, label: string) => root.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === label)! as Lockable;
  const rowOf = (control: Lockable) => control.closest("tr") as unknown as Lockable;

  it("holds every place that shows the item's buttons, and no other item", async () => {
    const { itemActions } = await import("#admin/components/item-actions");
    const areas = [0, 1, 2].map(() => new FakeElement("div") as Lockable);
    const run = itemActions("invite/x", areas[0]!, async () => undefined);
    itemActions("invite/x", areas[1]!, async () => undefined);
    itemActions("invite/y", areas[2]!, async () => undefined);
    const document = page as unknown as { querySelectorAll: unknown };
    const before = document.querySelectorAll;
    document.querySelectorAll = () => areas;
    try {
      let finish: () => void = () => undefined;
      const running = run(null, () => new Promise<void>((resolve) => (finish = resolve)));
      expect(areas.map((one) => one.inert ?? false)).toEqual([true, true, false]);
      finish();
      await running;
      expect(areas.map((one) => one.inert ?? false)).toEqual([false, false, false]);
    } finally {
      document.querySelectorAll = before;
    }
  });

  it("reads the list of a screen opened since again before its buttons are free", async () => {
    const { itemActions } = await import("#admin/components/item-actions");
    const [left, open] = [new FakeElement("div") as Lockable, new FakeElement("div") as Lockable];
    let [finish, show]: (() => void)[] = [];
    const reloads: string[] = [];
    const running = itemActions("invite/z", left, async () => reloads.push("left"))(null, () => new Promise<void>((resolve) => (finish = resolve)));
    itemActions("invite/z", new FakeElement("div"), async () => reloads.push("same screen"));
    router.router.opened += 1;
    itemActions("invite/z", open, () => (reloads.push("open"), new Promise<void>((resolve) => (show = resolve))));
    finish!();
    await running;
    await pause();
    expect([reloads, open.inert]).toEqual([["open"], true]);
    show!();
    await pause();
    expect(open.inert).toBe(false);
  });

  it("reads a list again that was asked for before the action was done and drawn after it, once for all its places", async () => {
    const { itemActions } = await import("#admin/components/item-actions");
    let finish: () => void = () => undefined;
    const running = itemActions("invite/w", new FakeElement("div"), async () => undefined)(null, () => new Promise<void>((resolve) => (finish = resolve)));
    router.router.opened += 1;
    finish();
    await running;
    let reads = 0;
    let show: () => void = () => undefined;
    const reload = () => ((reads += 1), new Promise<void>((resolve) => (show = resolve)));
    const areas = [0, 1].map(() => new FakeElement("div") as Lockable);
    for (const area of areas) itemActions("invite/w", area, reload);
    await pause();
    expect([reads, areas.map((one) => one.inert)]).toEqual([1, [true, true]]);
    // Drawn by that read: it is not read a second time.
    const fresh = new FakeElement("div") as Lockable;
    itemActions("invite/w", fresh, reload);
    show();
    await pause();
    expect([reads, areas.map((one) => one.inert), fresh.inert]).toEqual([1, [false, false], false]);
    itemActions("invite/w", new FakeElement("div"), reload);
    await pause();
    expect(reads).toBe(1);
  });

  it("reads the list of the screen that is open when the action ends, not of one left while it waited", async () => {
    const { itemActions } = await import("#admin/components/item-actions");
    let finish: () => void = () => undefined;
    const running = itemActions("invite/v", new FakeElement("div"), async () => undefined)(null, () => new Promise<void>((resolve) => (finish = resolve)));
    const reads: string[] = [];
    for (const name of ["second", "third"]) {
      router.router.opened += 1;
      itemActions("invite/v", new FakeElement("div"), async () => void reads.push(name));
    }
    finish();
    await running;
    await pause();
    expect(reads).toEqual(["third"]);
  });

  it("frees an item on the screen open now when the list of the one it was started on is never read", async () => {
    const { itemActions } = await import("#admin/components/item-actions");
    const { newestLoad } = await import("#admin/components/lists-loading");
    const stalled = newestLoad();
    const running = itemActions("invite/u", new FakeElement("div"), async () => undefined)(null, () => stalled(() => new Promise(() => undefined)));
    router.router.opened += 1;
    for (const cleanup of router.router.cleanups.splice(0)) cleanup();
    const open = new FakeElement("div") as Lockable;
    let reads = 0;
    itemActions("invite/u", open, async () => void (reads += 1));
    await running;
    await pause();
    expect([open.inert, reads]).toEqual([false, 1]);
  });

  it("reads no list for an action that ends after its screen was left, and waits for none", async () => {
    const { newestLoad } = await import("#admin/components/lists-loading");
    const load = newestLoad();
    router.router.opened += 1;
    let reads = 0;
    await load(() => ((reads += 1), new Promise(() => undefined)));
    expect(reads).toBe(0);
  });

  it("waits for the rail's counts or the question of a site version no longer than its screen is open", async () => {
    const version = (generation: number, status: string) => ({ id: `v${generation}`, generation, status, started_at: "2026-12-27T00:00:00.000Z", live_at: "2026-12-27T00:00:05.000Z", error: null, summary: null, by: [] });
    // What changes is never read; everything else is.
    reply = ({ method, path }) => (method !== "GET" || path.endsWith("/diff") ? null : path === "/site-versions" ? { versions: [version(3, "live"), version(2, "replaced")] } : path === "/maintenance" ? { on: false, since: null, publishing: false, recoveryNumber: 1 } : { signedInAgoMs: 0 });
    const { versionsTab } = await import("#admin/components/settings-versions");
    const open = async () => {
      const tab = versionsTab().element as FakeElement;
      const live = () => tab.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === "Make live: v2")!;
      await vi.waitFor(() => expect(live()).toBeDefined());
      return live;
    };
    (await open())().click();
    await vi.waitFor(() => expect(asked.some((one) => one.path.endsWith("/diff"))).toBe(true));
    router.router.opened += 1;
    for (const cleanup of router.router.cleanups.splice(0)) cleanup();
    const live = await open();
    await vi.waitFor(() => expect((live().closest("span") as unknown as Lockable).inert ?? false).toBe(false));
  });

  it("opens no question about a menu item during a save", async () => {
    const { menuList } = await import("#admin/components/appearance-menu-list");
    const { hold } = await import("#admin/holds");
    reply = () => null;
    const tab = new FakeElement("div");
    const list = menuList({ menus: { header: [], footer: [] }, changed: () => undefined }, "header", []) as FakeElement;
    tab.append(list);
    Object.assign(FakeElement.prototype, { selectedOptions: [] });
    await withDialogs(async () => {
      const answer = () => asked.splice(0).forEach((one) => one.answer({ entries: [] }));
      list.querySelector(".ap-add")!.click();
      const free = hold([tab]);
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      answer();
      await pause(20);
      expect(pageBody.querySelectorAll("dialog")).toHaveLength(0);
      free();
      list.querySelector(".ap-add")!.click();
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      answer();
      await vi.waitFor(() => expect(pageBody.querySelectorAll("dialog")).toHaveLength(1));
      named(pageBody, "Cancel").click();
    }).finally(() => Reflect.deleteProperty(FakeElement.prototype, "selectedOptions"));
  });

  it("draws no buttons of a file whose screen was left before its details came", async () => {
    const { mediaDetail } = await import("#admin/components/media-detail");
    reply = () => null;
    const file = { id: "m9", alt: "", url: "/media/a.jpg", folder: "library", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    const [left, open] = [mediaDetail(file, { moved: () => undefined }) as FakeElement, mediaDetail(file, { moved: () => undefined }) as FakeElement];
    waitingFor("/media/m9")[1]!.answer({ usedIn: [] });
    await vi.waitFor(() => expect(named(open, "Move to trash")).toBeDefined());
    router.router.opened += 1;
    waitingFor("/media/m9")[0]!.answer({ usedIn: [] });
    await pause(20);
    expect(named(left, "Move to trash")).toBeUndefined();
  });

  it("says a file is unused anywhere to someone who sees everyone's posts, and in their own to an author", async () => {
    const { mediaDetail } = await import("#admin/components/media-detail");
    const signedIn = session.me;
    const file = { id: "m10", alt: "", url: "/media/b.jpg", folder: "library", filename: "b.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    const unusedFor = async (role: string) => {
      session.me = { ...signedIn, role };
      const panel = mediaDetail(file, { moved: () => undefined }) as FakeElement;
      waitingFor("/media/m10").at(-1)!.answer({ usedIn: [] });
      await vi.waitFor(() => expect(panel.textContent).toContain("Not used in any"));
      return panel.textContent.includes("of yours");
    };
    try {
      expect(await unusedFor("owner")).toBe(false);
      expect(await unusedFor("editor")).toBe(false);
      expect(await unusedFor("author")).toBe(true);
    } finally {
      session.me = signedIn;
    }
  });

  it("draws no list whose screen was left before its answer came", async () => {
    const { newestLoad } = await import("#admin/components/lists-loading");
    const drawn: string[] = [];
    let answer: () => void = () => undefined;
    const load = newestLoad()(async (isNewest) => {
      await new Promise<void>((resolve) => (answer = resolve));
      if (isNewest()) drawn.push("list");
    });
    router.router.opened += 1;
    answer();
    await load;
    expect(drawn).toEqual([]);
    // The two screens that read their first answer apart from the later ones.
    reply = () => null;
    const users = (await import("#admin/screens/users")).default.render(context({}, () => false)) as FakeElement;
    const { entryListScreen } = await import("#admin/components/lists-entries");
    const notes = entryListScreen({ type: "note", title: "Notes", many: "notes", one: "note", statuses: [{ value: "all", label: "All" }], filters: false, columns: [{ label: "Title", className: "", cell: () => Object.assign(new FakeElement("td"), { textContent: "First light" }) }], note: "" }, context({})) as FakeElement;
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(3));
    router.router.opened += 1;
    for (const one of asked) one.answer(one.path === "/users" ? { users: [], invites: [] } : one.path.startsWith("/entries") ? { entries: [{ id: "n1", title: "First light", status: "draft", tags: [] }], total: 1, page: 1, pageSize: 20, counts: {} } : { settings: { security: {} }, terms: [] });
    await pause(20);
    expect([users.textContent.includes("Invite"), notes.textContent.includes("First light")]).toEqual([false, false]);
  });

  it("ends after one more read when each drawing brings a reload of its own", async () => {
    const { itemActions } = await import("#admin/components/item-actions");
    let finish: () => void = () => undefined;
    const running = itemActions("message/w", new FakeElement("div"), async () => undefined)(null, () => new Promise<void>((resolve) => (finish = resolve)));
    router.router.opened += 1;
    let reads = 0;
    let area = new FakeElement("div") as Lockable;
    const draw = () => {
      area = new FakeElement("div") as Lockable;
      itemActions("message/w", area, () => load());
    };
    const load = async () => {
      // Far more than the one it takes, so a loop fails the test and does not hang it.
      if ((reads += 1) > 20) return;
      await pause(1);
      draw();
    };
    draw();
    finish();
    await running;
    await pause(100);
    expect([reads, area.inert]).toEqual([1, false]);
  });

  it("puts no grey shapes of a load that was never answered into what a later one drew", async () => {
    const { loadingAfterDelay } = await import("#admin/components/settings-rows");
    const holder = new FakeElement("div");
    loadingAfterDelay(holder, "Loading", () => new FakeElement("i"));
    const stop = loadingAfterDelay(holder, "Loading", () => new FakeElement("i"));
    stop();
    holder.replaceChildren(new FakeElement("table"));
    await pause(200);
    expect(holder.querySelector("i")).toBeNull();
  });

  it("is done with its loads once the newest is, and draws nothing on a page kept for copying", async () => {
    const { newestLoad } = await import("#admin/components/lists-loading");
    const inOrder = newestLoad();
    const drawn: string[] = [];
    let answerFirst: () => void = () => undefined;
    const first = inOrder(async (isNewest) => {
      await new Promise<void>((resolve) => (answerFirst = resolve));
      if (isNewest()) drawn.push("first");
    });
    await inOrder(async (isNewest) => void (isNewest() && drawn.push("second")));
    expect(await Promise.race([first.then(() => "done"), pause(50).then(() => "waiting")])).toBe("done");
    answerFirst();
    session.keptToCopy = true;
    await inOrder(async (isNewest) => void (isNewest() && drawn.push("kept")));
    expect(drawn).toEqual(["second"]);
  });

  it("keeps a comment locked that a search took away and brought back", async () => {
    const comment = { id: "Ben", entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: "Ben", email: "", body: "Hello", status: "spam", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null };
    reply = ({ method, path }) => (method !== "GET" ? null : path.startsWith("/comments") ? { comments: path.includes("q=") ? [] : [comment], counts: { waiting: 0, approved: 0, spam: 1 }, page: 1, pageSize: 20 } : path.startsWith("/messages") ? noMessages : { counts: {}, content: {} });
    const spam = (await import("#admin/screens/messages")).default.render({ ...context({}), query: new URLSearchParams("folder=spam") }) as FakeElement;
    const card = () => spam.querySelector(".cm-card") as Lockable | null;
    await vi.waitFor(() => expect(card()).not.toBeNull());
    const before = card()!;
    named(before, "Not spam").click();
    const search = spam.querySelector(".msg-search")!;
    input(search, "ridge");
    await vi.waitFor(() => expect(card()).toBeNull(), 2000);
    input(search, "");
    await vi.waitFor(() => expect(card()).not.toBeNull(), 2000);
    named(card()!, "Not spam").click();
    expect([card() === before, card()!.inert, waitingFor("/comments/Ben", "POST").length]).toEqual([false, true, 1]);
    waitingFor("/comments/Ben", "POST")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(card()!.inert).toBe(false));
  });

  it("asks on whether publishing has stopped while the panel is off the page, until the screen is left", async () => {
    reply = ({ method, path }) => (method !== "GET" ? null : path === "/maintenance" ? { on: true, since: null, publishing: true, recoveryNumber: 1 } : path === "/site-versions" ? { versions: [] } : { counts: {}, content: {} });
    const polls: (() => void)[] = [];
    const wait = globalThis.setTimeout;
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => (ms === 3000 ? (polls.push(run), 0) : wait(run, ms))) as never);
    try {
      const tab = (await import("#admin/components/settings-versions")).versionsTab().element as FakeElement;
      await vi.waitFor(() => expect(tab.textContent).toContain("Publishing is stopping"));
      const reads = () => asked.filter((one) => one.path === "/maintenance").length;
      expect([polls.length, reads()]).toEqual([1, 1]);
      for (const part of tab.querySelectorAll("div")) part.isConnected = false;
      polls[0]!();
      await vi.waitFor(() => expect(polls).toHaveLength(2));
      expect(reads()).toBe(2);
      // One that fails keeps the controls and asks on.
      reply = () => null;
      polls[1]!();
      await vi.waitFor(() => expect(reads()).toBe(3));
      waitingFor("/maintenance").at(-1)!.answer({ error: "down", message: "Down." }, 503);
      await vi.waitFor(() => expect(polls).toHaveLength(3));
      expect(named(tab, "Raise recovery number")).toBeDefined();
      // So does the read that follows a change made here.
      await withDialogs(async () => {
        named(tab, "Raise recovery number").click();
        await pause();
        named(pageBody, "Raise recovery number").click();
        await vi.waitFor(() => expect(waitingFor("/maintenance/recovery", "POST")).toHaveLength(1));
      });
      waitingFor("/maintenance/recovery", "POST")[0]!.answer({ on: true, since: null, publishing: true, recoveryNumber: 2 });
      await vi.waitFor(() => expect(reads()).toBe(4));
      waitingFor("/maintenance").at(-1)!.answer({ error: "down", message: "Down." }, 503);
      await vi.waitFor(() => expect(polls).toHaveLength(4));
      expect(named(tab, "Raise recovery number")).toBeDefined();
      router.router.opened += 1;
      polls[3]!();
      await pause();
      expect(reads()).toBe(4);
    } finally {
      timer.mockRestore();
      sessionModule.session.maintenance = null;
    }
  });

  it("asks nothing for a Settings tab that was left while the settings were loading", async () => {
    reply = () => null;
    (await import("#admin/screens/settings")).default.render(context({ tab: "versions" }));
    await vi.waitFor(() => expect(waitingFor("/settings?policy=0")).toHaveLength(1));
    router.router.opened += 1;
    waitingFor("/settings?policy=0")[0]!.answer({ settings: { general: {} }, install: {} });
    await pause();
    expect(asked.map((one) => one.path)).toEqual(["/settings?policy=0"]);
  });

  it("makes one site version live at a time, and raises the recovery number once", async () => {
    const version = (generation: number, status: string) => ({ id: `v${generation}`, generation, status, started_at: "2026-12-27T00:00:00.000Z", live_at: "2026-12-27T00:00:05.000Z", error: null, summary: null, by: [] });
    const change = (title: string, path: string, kind: string) => ({ title, path, change: kind, textFrom: kind === "text" ? "2026-12-20T09:00:00.000Z" : null });
    let recoveryNumber = 1;
    api.pageOwner.id = "asha";
    reply = ({ method, path }) =>
      method !== "GET" ? null : path === "/site-versions" ? { versions: [version(3, "live"), version(2, "replaced"), version(1, "replaced")] } : path === "/maintenance" ? { on: true, since: null, publishing: false, recoveryNumber } : path === "/me" ? { user: { id: api.pageOwner.id, passkeys: 1 }, codesAllowed: false, signedInAgoMs: 0 } : { added: ["/kept-old", "/back"], removed: ["/own-page", "/off"], changed: ["/here", "/"], entries: [change("Off", "/off", "goes"), change("Card", "/card", "goes"), change("Kept", "/kept-old", "text"), change("Back", "/back", "comes"), change("Here", "/here", "text"), change("Project", "/own-page", "text")], menus: [], settings: { lines: ["Site title: “Now” becomes “Then”."], others: ["the site icon", "the intro"] } };
    const tab = (await import("#admin/components/settings-versions")).versionsTab().element as FakeElement;
    const live = (name: string) => tab.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === `Make live: ${name}`)!;
    await vi.waitFor(() => expect(named(tab, "Raise recovery number")).toBeDefined());
    const made = page.createElement;
    page.createElement = (tag) => {
      const element = made.call(page, tag);
      return tag === "dialog" ? Object.assign(element, { showModal: () => undefined, close: () => undefined }) : element;
    };
    try {
      // Both pressed before the question has read what changes.
      live("v2").click();
      live("v1").click();
      await vi.waitFor(() => expect(named(pageBody, "Make v2 live")).toBeDefined());
      await pause();
      expect(pageBody.querySelectorAll("dialog")).toHaveLength(1);
      // An entry that also gets an earlier address back is named by its text, as one that stays at its address.
      const lines = pageBody.querySelectorAll("li").map((line) => line.textContent);
      expect(lines.filter((line) => /goes back to its .* text\.$/.test(line)).map((line) => line.split(" ")[0])).toEqual(["Kept", "Here", "Project"]);
      const drafts = pageBody.querySelectorAll("h3").findIndex((heading) => heading.textContent === "Becomes a draft");
      expect(pageBody.querySelectorAll("ul")[drafts]!.querySelectorAll("li").map((line) => line.textContent)).toEqual(["“Off”", "“Card”"]);
      expect(lines).toEqual(expect.arrayContaining(["Site title: “Now” becomes “Then”.", "The site icon and the intro go back to how they were in v2."]));
      // The home page, and the page a project has no more though it stays in the lists.
      expect(lines).toContain("2 other pages and files change with them, such as lists, tag pages and feeds.");
      expect(lines).toContain("“Back” comes back to the site as it was in v2.");
      // The answer about the sign-in also says how to confirm it is this person.
      expect(sessionModule.session.codesAllowed).toBe(false);
      sessionModule.session.codesAllowed = true;
      named(pageBody, "Make v2 live").click();
      await pause();
      expect(asked.filter((one) => one.path.endsWith("/make-live")).map((one) => one.path)).toEqual(["/site-versions/v2/make-live"]);
      expect((live("v2").closest("span") as unknown as Lockable).inert).toBe(true);
      for (let press = 0; press < 2; press += 1) {
        named(tab, "Raise recovery number").click();
        await pause();
        named(pageBody, "Raise recovery number").click();
        await pause();
      }
      expect(waitingFor("/maintenance/recovery", "POST")).toHaveLength(1);
      recoveryNumber = 2;
      waitingFor("/maintenance/recovery", "POST")[0]!.answer({ on: true, since: null, publishing: false, recoveryNumber });
      await vi.waitFor(() => expect(tab.textContent).toContain("Recovery number: 2"));
      const counted = asked.filter((one) => one.path === "/dashboard").length;
      waitingFor("/site-versions/v2/make-live", "POST")[0]!.answer({ ok: true });
      const recovery = named(tab, "Raise recovery number");
      await vi.waitFor(() => expect(waitingFor("/site-versions")).toHaveLength(3));
      // Posts came back or went to Drafts with it.
      expect(asked.filter((one) => one.path === "/dashboard")).toHaveLength(counted + 1);
      await pause();
      // A maintenance change under way draws the panel it was started from, so that one stays on the page.
      expect(named(tab, "Raise recovery number")).toBe(recovery);
    } finally {
      page.createElement = made;
      sessionModule.session.maintenance = null;
    }
  });

  it("takes one change of an uploaded theme at a time", async () => {
    const version = (id: string) => ({ id, key: `uploaded-t1-${id}`, version: id, author: "Ben", bytes: 10, fileCount: 1, uploadedAt: "2026-12-27T00:00:00.000Z", uploadedBy: "Asha", screenshot: null, scripts: [{ path: "a.js", bytes: 5 }], manifest: { categories: [], modes: ["light"], layouts: [], accents: [], fonts: { heading: [], body: [] } } });
    const theme = (current: string) => ({ themes: [{ id: "t1", name: "Plain", scriptsEnabled: false, current: version(current), versions: [version("v2"), version("v1")] }] });
    let current = "v2";
    reply = ({ method, path }) => (method !== "GET" ? null : path === "/appearance" ? { appearance: { theme: "tideline" } } : theme(current));
    const holder = (await import("#admin/screens/theme-detail")).default.render(context({ id: "t1" }) as never) as Lockable;
    await vi.waitFor(() => expect(buttonOf(holder, "Roll back to v1")).toBeDefined());
    buttonOf(holder, "Roll back to v1").click();
    const scripts = holder.querySelector("input")!;
    scripts.checked = true;
    scripts.dispatchEvent(new FakeEvent("change"));
    await pause();
    expect([holder.inert, waitingFor("/appearance/themes/t1", "PUT").length]).toEqual([true, 0]);
    current = "v1";
    waitingFor("/appearance/themes/t1/rollback", "POST")[0]!.answer(theme("v1"));
    await vi.waitFor(() => expect(buttonOf(holder, "Roll back to v2")).toBeDefined());
    await pause();
    expect(holder.inert).toBe(false);
  });

  it("says nothing when a message opened was deleted meanwhile", async () => {
    const message = { id: "m1", name: "Ben", email: "a@site.example", body: "Hello", status: "new", spam_score: null, created_at: "2026-12-27T00:00:00.000Z" };
    reply = ({ method, path }) => (method !== "GET" ? null : path.startsWith("/comments") ? { comments: [], counts: { waiting: 0, approved: 0, spam: 0 }, page: 1, pageSize: 20 } : path.startsWith("/messages") ? { ...noMessages, messages: [message], total: 1 } : { counts: {}, content: {} });
    const inbox = (await import("#admin/screens/messages")).default.render(context({})) as FakeElement;
    const link = () => inbox.querySelectorAll("a").find((one) => one.getAttribute("data-id") === "m1");
    await vi.waitFor(() => expect(link()).toBeDefined());
    link()!.dispatchEvent(Object.assign(new FakeEvent("click"), { button: 0 }));
    waitingFor("/messages/m1", "PUT")[0]!.answer({ error: "not_found", message: "Not found." }, 404);
    await pause();
    expect(toasts()).toBe("");
  });

  it("keeps that redirect off, and keeps an address typed on a page kept for copying", async () => {
    const redirects = ["/a", "/b"].map((from) => ({ from, to: "/c", source: "manual" }));
    reply = ({ method }) => (method === "GET" ? { redirects, total: 2 } : null);
    const { redirectsGroup } = await import("#admin/components/settings-redirects");
    const group = redirectsGroup() as FakeElement;
    await vi.waitFor(() => expect(buttonOf(group, "Remove redirect from /a")).toBeDefined());
    const first = buttonOf(group, "Remove redirect from /a");
    first.click();
    buttonOf(group, "Remove redirect from /b").click();
    waitingFor("/redirects", "DELETE")[1]!.answer({ ok: true });
    await vi.waitFor(() => expect(buttonOf(group, "Remove redirect from /a")).not.toBe(first));
    const again = buttonOf(group, "Remove redirect from /a");
    again.click();
    expect([rowOf(again).inert, waitingFor("/redirects", "DELETE").length]).toEqual([true, 2]);
    waitingFor("/redirects", "DELETE")[0]!.answer({ ok: true });
    await pause();
    expect(rowOf(again).inert).toBe(false);

    const [from, to] = group.querySelector(".rd-add")!.querySelectorAll("input");
    input(from!, "/old");
    input(to!, "/new");
    named(group, "Add redirect").click();
    input(to!, "/newer");
    waitingFor("/redirects", "POST")[0]!.answer({ ok: true });
    await pause();
    expect([from!.value, to!.value]).toEqual(["", "/newer"]);
  });

  it("keeps a spam comment locked, and leaves the message open that was chosen since", async () => {
    const comment = (id: string) => ({ id, entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: id, email: "", body: "Hello", status: "spam", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null });
    let comments = [comment("Ben"), comment("Cleo")];
    reply = ({ method, path }) => {
      if (method === "POST") return path.includes("Ben") ? null : { ok: true };
      return path.startsWith("/comments") ? { comments, counts: { waiting: 0, approved: 0, spam: comments.length }, page: 1, pageSize: 20 } : path.startsWith("/messages") ? noMessages : null;
    };
    const screen = (await import("#admin/screens/messages")).default;
    const spam = screen.render({ ...context({}), query: new URLSearchParams("folder=spam") }) as FakeElement;
    const cards = () => spam.querySelectorAll(".cm-card") as Lockable[];
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    const [ben, cleo] = cards();
    named(ben!, "Not spam").click();
    comments = [comment("Ben")];
    named(cleo!, "Not spam").click();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect([cards()[0] === ben, ben!.inert]).toEqual([true, true]);
    waitingFor("/comments/Ben", "POST")[0]!.answer({ ok: true });
    await pause();

    const messages = ["m1", "m2"].map((id) => ({ id, name: id, email: "a@site.example", body: `Text of ${id}`, status: "read", spam_score: null, created_at: "2026-12-27T00:00:00.000Z" }));
    reply = ({ method, path }) => (method !== "GET" ? null : path.startsWith("/comments") ? { comments: [], counts: { waiting: 0, approved: 0, spam: 0 }, page: 1, pageSize: 20 } : path.startsWith("/messages") ? { ...noMessages, messages, total: 2 } : null);
    const inbox = screen.render({ ...context({}), query: new URLSearchParams("open=m1") }) as FakeElement;
    await vi.waitFor(() => expect(named(inbox, "Archive")).toBeDefined());
    named(inbox, "Archive").click();
    inbox.querySelectorAll("a").find((one) => one.getAttribute("data-id") === "m2")!.dispatchEvent(Object.assign(new FakeEvent("click"), { button: 0 }));
    expect(inbox.querySelector(".msg-reader")!.textContent).toContain("Text of m2");
    waitingFor("/messages/m1", "PUT")[0]!.answer({ ok: true });
    await pause();
    expect(inbox.querySelector(".msg-reader")!.textContent).toContain("Text of m2");
  });
});

describe("a file chosen in place of another", () => {
  const found = (fileName: string) => ({ fileName, fileBytes: 10, fileLabel: "WordPress export", oldOrigin: null });
  const choose = (root: FakeElement, name: string) => {
    const picker = root.querySelectorAll("input").find((one) => one.getAttribute("type") === "file")!;
    Object.assign(picker, { files: [new File(["x"], name)] });
    picker.dispatchEvent(new FakeEvent("change"));
  };

  it("leaves no way on with the import it replaces, also when it cannot be read", async () => {
    const { uploadScreen } = await import("#admin/components/import-upload");
    const screen = uploadScreen("wordpress", { id: "old", found: found("old.xml") }) as FakeElement;
    const isOff = () => (named(screen, "Continue") as unknown as { disabled: boolean }).disabled;
    expect(isOff()).toBe(false);
    choose(screen, "new.xml");
    expect(isOff()).toBe(true);
    await vi.waitFor(() => expect(waitingFor("/imports", "POST")).toHaveLength(1));
    waitingFor("/imports", "POST")[0]!.answer({ id: "new" });
    await vi.waitFor(() => expect(waitingFor("/imports/old", "DELETE")).toHaveLength(1));
    waitingFor("/imports/old", "DELETE")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(waitingFor("/imports/new")).toHaveLength(1));
    waitingFor("/imports/new")[0]!.answer({ error: "down", message: "Not now." }, 503);
    await pause();
    expect([isOff(), screen.textContent!.includes("old.xml")]).toEqual([true, false]);
    choose(screen, "third.xml");
    await vi.waitFor(() => expect(waitingFor("/imports", "POST")).toHaveLength(2));
    waitingFor("/imports", "POST")[1]!.answer({ error: "too_large", message: "Too large." }, 413);
    await pause();
  });

  it("waits for the install, as the install waits for the check of another zip", async () => {
    const manifest = { name: "Lamp", version: "1.0", author: "Asha", categories: [], modes: ["light"], accents: [], fonts: { heading: [], body: [] }, layouts: [] };
    const check = { passed: true, zipBytes: 1, fileCount: 1, unpackedBytes: 1, rows: [], problems: [], warnings: [], manifest, scripts: [] };
    reply = ({ method, path }) =>
      path.endsWith("/upload-ready") ? { limits: { zipBytes: 1000, extensions: [] } } : method === "GET" && path.endsWith("/check") ? { check, zipName: "lamp.zip", version: { id: "v1", key: "upload-v1", name: "Lamp", version: "1.0", author: "Asha", manifest, scripts: [], screenshot: null, fileCount: 1, bytes: 1, uploadedAt: "", uploadedBy: "" }, newVersionOf: null } : null;
    const screen = (await (await import("#admin/screens/theme-upload")).default.render(context({ version: "v1" }))) as FakeElement;
    const held = () => ["Install", "Choose another zip"].map((name) => (named(screen, name) as Lockable).inert ?? false);
    choose(screen, "bad.zip");
    await vi.waitFor(() => expect(waitingFor("/appearance/themes/check", "POST")).toHaveLength(1));
    expect(held()).toEqual([true, false]);
    waitingFor("/appearance/themes/check", "POST")[0]!.answer({ error: "down", message: "Not now." }, 503);
    await pause();
    named(screen, "Install").click();
    await vi.waitFor(() => expect(waitingFor("/appearance/themes/versions/v1/install", "POST")).toHaveLength(1));
    expect(held()).toEqual([false, true]);
    waitingFor("/appearance/themes/versions/v1/install", "POST")[0]!.answer({ themes: [] });
    await vi.waitFor(() => expect(toasts()).toContain("Lamp installed."));
  });
});

describe("an integration page that arrives after it was left", () => {
  it("is not drawn, so the page open now is still held during a change", async () => {
    const { loadIntegrationPage } = await import("#admin/components/integration-page");
    let built = 0;
    loadIntegrationPage("Akismet", () => ((built += 1), new FakeElement("form")));
    router.router.opened += 1;
    waitingFor("/integrations")[0]!.answer({});
    await pause();
    expect(built).toBe(0);
  });
});

describe("the file open in Media", () => {
  it("stays open when another one arrives or was moved away meanwhile", async () => {
    const file = (id: string) => ({ id, alt: "", url: `/media/${id}.jpg`, folder: "library", filename: `${id}.jpg`, mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha", trashed_at: null });
    let media = [file("a"), file("b")];
    reply = ({ method, path }) => (method !== "GET" ? null : /^\/media(\?|$)/.test(path) ? { media, total: media.length, page: 1, pageSize: 40, folders: [], library: { files: 2, bytes: 1, missingAlt: 0 } } : { usedIn: [] });
    const screen = (await import("#admin/screens/media")).default.render(context({})) as FakeElement;
    await vi.waitFor(() => expect(named(screen, "Move to trash")).toBeDefined());
    const open = () => screen.querySelectorAll(".media-tile").find((one) => one.getAttribute("aria-pressed") === "true")?.dataset.id;
    const pick = (id: string) => screen.querySelectorAll(".media-tile").find((one) => one.dataset.id === id)!.click();
    expect(open()).toBe("a");
    const give = picking();
    named(screen, "Upload").click();
    await give();
    pick("b");
    media = [file("c"), ...media];
    waitingFor("/media", "POST")[0]!.answer(stored("c"));
    await vi.waitFor(() => expect(screen.querySelectorAll(".media-tile").map((one) => one.dataset.id)).toEqual(["c", "a", "b"]));
    expect(open()).toBe("b");
    named(screen, "Move to trash").click();
    pick("a");
    media = [file("c"), file("a")];
    waitingFor("/media/b", "DELETE")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(screen.querySelectorAll(".media-tile")).toHaveLength(2));
    await pause();
    expect(open()).toBe("a");
  });
});

describe("a finished action on one row", () => {
  const labelled = (root: FakeElement, label: string) => root.querySelectorAll("button").find((one) => one.getAttribute("aria-label") === label) as Lockable | undefined;

  it("leaves a typed invite alone, and the list shows what both of two overlapping actions did", async () => {
    const invite = (id: string) => ({ id, email: `${id}@site.example`, role: "author", delivery_status: "failed", expires_at: "", created_at: "" });
    let invites = [invite("ben"), invite("cleo")];
    reply = ({ method, path }) => (method !== "GET" ? null : path === "/users" ? { users: [], invites } : { settings: { security: { requirePasskeys: false, ownerEmailCodes: false } }, counts: {}, content: {}, passkeysForAll: false });
    const screen = (await import("#admin/screens/users")).default.render(context({})) as FakeElement;
    await vi.waitFor(() => expect(labelled(screen, "Resend invite to ben@site.example")).toBeDefined());
    const email = screen.querySelectorAll("input").find((one) => one.getAttribute("type") === "email")!;
    Object.assign(email, { reportValidity: () => true });
    input(email, "dora@site.example");
    labelled(screen, "Resend invite to ben@site.example")!.click();
    labelled(screen, "Cancel invite to cleo@site.example")!.click();
    invites = [invite("ben")];
    waitingFor("/invites/cleo", "DELETE")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(labelled(screen, "Cancel invite to cleo@site.example")).toBeUndefined());
    expect(email.value).toBe("dora@site.example");
    const row = labelled(screen, "Resend invite to ben@site.example")!.closest("tr") as unknown as Lockable;
    expect(row.inert).toBe(true);
    invites = [{ ...invite("ben"), delivery_status: "sent" }];
    waitingFor("/invites/ben/resend", "POST")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(screen.textContent).not.toContain("wasn’t delivered"));
    expect([email.value, screen.querySelectorAll("input").includes(email)]).toEqual(["dora@site.example", true]);

    named(screen, "Send invite").closest("form")!.dispatchEvent(new FakeEvent("submit"));
    await vi.waitFor(() => expect(waitingFor("/users/invite", "POST")).toHaveLength(1));
    waitingFor("/users/invite", "POST")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(email.value).toBe(""));
    const { markEdited, typedOnThisScreen } = await import("#admin/idle");
    markEdited(email);
    expect(typedOnThisScreen()).toBe(true);
    email.value = "eva@site.example";
    await pause();
    named(screen, "Send invite").closest("form")!.dispatchEvent(new FakeEvent("submit"));
    await vi.waitFor(() => expect(waitingFor("/users/invite", "POST")).toHaveLength(2));
    waitingFor("/users/invite", "POST")[1]!.answer({ ok: true });
    await vi.waitFor(() => expect(typedOnThisScreen()).toBe(false));
  });

  it("keeps its buttons off until the new list shows, and signs out two sessions without leaving one listed", async () => {
    const signedIn = (id: string) => ({ id, created_at: "2026-12-27T00:00:00.000Z", last_seen_at: "2026-12-27T00:00:00.000Z", user_agent: id, ip_prefix: "", place: "", method: "passkey", current: false });
    let sessions = [signedIn("s1"), signedIn("s2")];
    let isSlow = false;
    reply = ({ method, path }) => (method !== "GET" || (isSlow && path === "/me/sessions") ? null : path === "/me/passkeys" ? { passkeys: [{ id: "k1", label: "Laptop", created_at: "2026-12-27T00:00:00.000Z", last_used_at: null }] } : path === "/me/sessions" ? { sessions } : { events: [], signIns: [], refused: [], total: 0, counts: {}, content: {} });
    const screen = (await import("#admin/screens/account-security")).default.render(context({})) as FakeElement;
    const buttons = () => screen.querySelectorAll("button").filter((one) => one.textContent === "Sign out") as Lockable[];
    await vi.waitFor(() => expect(buttons()).toHaveLength(2));
    const [first, second] = buttons();
    first!.click();
    second!.click();
    waitingFor("/me/sessions/s1", "DELETE")[0]!.answer({ ok: true });
    // Read before the second one was stored.
    await vi.waitFor(() => expect(buttons()[0]).not.toBe(first));
    isSlow = true;
    sessions = [];
    const reads = waitingFor("/me/sessions").length;
    waitingFor("/me/sessions/s2", "DELETE")[0]!.answer({ ok: true });
    await vi.waitFor(() => expect(waitingFor("/me/sessions")).toHaveLength(reads + 1));
    expect((buttons()[1]!.closest(".set-row") as unknown as Lockable).inert).toBe(true);
    waitingFor("/me/sessions").at(-1)!.answer({ sessions });
    await vi.waitFor(() => expect(buttons()).toHaveLength(0));
  });

  it("asks once about the passkey rule while its question is still reading who has no passkey", async () => {
    const rules = { requirePasskeys: false, ownerEmailCodes: false };
    let isSlow = false;
    reply = ({ method, path }) => (method !== "GET" || isSlow ? null : path === "/users" ? { users: [], invites: [] } : path === "/settings" ? { settings: { security: rules }, inviteEmail: true } : { counts: {}, content: {} });
    api.pageOwner.id = "asha";
    const screen = (await import("#admin/screens/users")).default.render(context({})) as FakeElement;
    const switches = () => screen.querySelectorAll("input").filter((one) => one.dataset.savesAtOnce !== undefined) as (FakeElement & { disabled?: boolean })[];
    await vi.waitFor(() => expect(switches()).toHaveLength(2));
    isSlow = true;
    switches()[0]!.checked = true;
    switches()[0]!.dispatchEvent(new FakeEvent("change"));
    await pause();
    expect(switches().map((one) => Boolean(one.disabled))).toEqual([true, true]);
    waitingFor("/users").at(-1)!.answer({ error: "down", message: "Not now." }, 503);
    await vi.waitFor(() => expect(switches().map((one) => Boolean(one.disabled))).toEqual([false, false]));
  });

  it("holds the reminder's Add a passkey button together with the other one", async () => {
    sessionModule.session.passkeyDeadline = "2026-12-30T00:00:00.000Z";
    vi.stubGlobal("PublicKeyCredential", class {});
    reply = ({ method, path }) => (method !== "GET" ? null : path === "/me/passkeys" ? { passkeys: [] } : path === "/me/sessions" ? { sessions: [] } : { events: [], signIns: [], refused: [], total: 0, counts: {}, content: {} });
    try {
      const screen = (await import("#admin/screens/account-security")).default.render(context({})) as FakeElement;
      const buttons = () => screen.querySelectorAll("button").filter((one) => one.textContent === "Add a passkey");
      await vi.waitFor(() => expect(buttons()).toHaveLength(2));
      expect(buttons().map((one) => one.dataset.item)).toEqual(["passkey/new", "passkey/new"]);
    } finally {
      sessionModule.session.passkeyDeadline = null;
      vi.unstubAllGlobals();
    }
  });

  it("takes someone who removed their last passkey to the step that adds one, from whatever screen they opened since", async () => {
    let passkeys = [{ id: "k1", label: "Laptop", created_at: "2026-12-27T00:00:00.000Z", last_used_at: null }];
    let owes = false;
    reply = ({ method, path }) => (method !== "GET" ? null : path === "/me" ? { user: { ...session.me, passkeys: passkeys.length }, mustAddPasskey: owes, passkeyDeadline: null, passkeysForAll: false, siteTimeZone: "UTC", signsOutInMs: 900_000 } : path === "/me/passkeys" ? { passkeys } : path === "/me/sessions" ? { sessions: [] } : { events: [], signIns: [], refused: [], total: 0, counts: {}, content: {} });
    api.pageOwner.id = "asha";
    const screen = (await import("#admin/screens/account-security")).default.render(context({})) as FakeElement;
    await vi.waitFor(() => expect(labelled(screen, "Remove passkey Laptop")).toBeDefined());
    try {
      await withDialogs(async () => {
        labelled(screen, "Remove passkey Laptop")!.click();
        named(pageBody, "Remove").click();
        await vi.waitFor(() => expect(waitingFor("/me/passkeys/k1", "DELETE")).toHaveLength(1));
      });
      [passkeys, owes] = [[], true];
      const reads = waitingFor("/me/sessions").length;
      router.router.opened += 1;
      waitingFor("/me/passkeys/k1", "DELETE")[0]!.answer({ ok: true });
      await vi.waitFor(() => expect(addresses.at(-1)).toContain("/passkey?next=%2Fmessages"));
      expect(waitingFor("/me/sessions")).toHaveLength(reads);
    } finally {
      sessionModule.session.mustAddPasskey = false;
    }
  });

  it("leaves what was found for another address when an erase is done", async () => {
    const { eraseSection } = await import("#admin/components/messages-erase");
    const section = eraseSection(() => undefined) as FakeElement;
    const address = section.querySelector("input")!;
    Object.assign(address, { checkValidity: () => true });
    const find = async (email: string) => {
      input(address, email);
      named(section, "Find").click();
      waitingFor("/erase/preview", "POST").at(-1)!.answer({ comments: 1, messages: 0 });
      await vi.waitFor(() => expect(section.querySelector(".cm-erase-result")!.textContent).toContain(email));
    };
    await find("ben@site.example");
    await withDialogs(async () => {
      named(section, "Erase 1 item and the address").click();
      named(pageBody, "Erase").click();
      await vi.waitFor(() => expect(asked.filter((one) => one.path === "/erase")).toHaveLength(1));
    });
    await find("cleo@site.example");
    asked.find((one) => one.path === "/erase")!.answer({ ok: true });
    await vi.waitFor(() => expect(toasts()).toContain("Erased the data from ben@site.example."));
    expect([section.querySelector(".cm-erase-result")!.hidden, address.value]).toEqual([false, "cleo@site.example"]);
  });

  it("leaves the address typed to erase someone's data, and a comment asked about stays the one shown", async () => {
    const comment = (id: string) => ({ id, entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: id, email: "", body: "Hello", status: "waiting", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null });
    const comments = [comment("Ben"), comment("Cleo")];
    reply = ({ method, path }) => (method === "POST" ? { ok: true } : method === "DELETE" ? null : path.startsWith("/comments") ? { comments, counts: { waiting: 2, approved: 0, spam: 0 }, page: 1, pageSize: 20 } : { messages: [], counts: {}, total: 0, page: 1, pageSize: 20 });
    const screen = (await import("#admin/screens/messages")).default.render({ ...context({}), query: new URLSearchParams("folder=comments") }) as FakeElement;
    const cards = () => screen.querySelectorAll(".cm-card") as Lockable[];
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    const address = screen.querySelectorAll("input").find((one) => one.getAttribute("type") === "email")!;
    input(address, "dora@site.example");
    await withDialogs(async () => {
      const [ben, cleo] = cards();
      named(ben!, "Delete").click();
      named(cleo!, "Approve").click();
      await vi.waitFor(() => expect(cards()[1]).not.toBe(cleo));
      expect(cards()[0]).toBe(ben);
      named(pageBody, "Delete").click();
      await vi.waitFor(() => expect(waitingFor("/comments/Ben", "DELETE")).toHaveLength(1));
      expect(cards()[0]!.inert).toBe(true);
    });
    expect([address.value, screen.querySelectorAll("input").includes(address)]).toEqual(["dora@site.example", true]);
  });

  it("opens no question about a person while another change of them is under way", async () => {
    const user = { id: "ben", email: "ben@site.example", name: "Ben", role: "author", created_at: "2026-12-27T00:00:00.000Z", disabled_at: null };
    const profile = { name: "Ben", bio: "", website: "", slug: "ben", path: "https://site.example/author/ben", showBox: true, photo: null, social: {} };
    reply = ({ method, path }) => (method !== "GET" ? null : path === "/users/ben" ? { user, passkeys: [], sessions: 1, codesBlocked: false } : path === "/users/ben/profile" ? { profile } : { events: [], signIns: [], refused: [], counts: {}, content: {} });
    const screen = (await import("#admin/screens/user")).default.render(context({ id: "ben" })) as FakeElement;
    await vi.waitFor(() => expect(named(screen, "Disable")).toBeDefined());
    await withDialogs(async () => {
      named(screen, "Log out everywhere").click();
      named(screen, "Disable").click();
      await pause();
      expect(pageBody.querySelector("dialog")).toBeNull();
    });
  });
});

describe("the alt text of a file", () => {
  it("keeps the focus when it is typed while the list with a new upload is read", async () => {
    const file = (id: string) => ({ id, alt: "", url: `/media/${id}.jpg`, folder: "library", filename: `${id}.jpg`, mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha", trashed_at: null });
    const list = (ids: string[]) => ({ media: ids.map(file), total: ids.length, page: 1, pageSize: 40, folders: [], library: { files: 2, bytes: 1, missingAlt: 0 } });
    let isSlow = false;
    const isList = (path: string) => /^\/media(\?|$)/.test(path);
    reply = ({ method, path }) => (method !== "GET" || (isSlow && isList(path)) ? null : isList(path) ? list(["a", "b"]) : { usedIn: [] });
    const screen = (await import("#admin/screens/media")).default.render(context({})) as FakeElement;
    await vi.waitFor(() => expect(screen.querySelector(".media-alt")).not.toBeNull());
    const open = () => screen.querySelectorAll(".media-tile").find((one) => one.getAttribute("aria-pressed") === "true")?.dataset.id;
    const give = picking();
    named(screen, "Upload").click();
    await give();
    isSlow = true;
    waitingFor("/media", "POST")[0]!.answer(stored("c"));
    await pause();
    const document = page as unknown as { activeElement: FakeElement | null };
    Object.assign(FakeElement.prototype, { setSelectionRange: () => undefined });
    document.activeElement = screen.querySelector(".media-alt");
    try {
      waitingFor("/media").filter((one) => isList(one.path)).at(-1)!.answer(list(["c", "a", "b"]));
      await vi.waitFor(() => expect(screen.querySelectorAll(".media-tile").map((one) => one.dataset.id)).toEqual(["c", "a", "b"]));
      expect(open()).toBe("a");
      // The next upload moves the open file to the next page.
      const box = (document.activeElement = screen.querySelector(".media-alt"));
      const lists = () => waitingFor("/media").filter((one) => isList(one.path));
      const again = picking();
      named(screen, "Upload").click();
      await again();
      waitingFor("/media", "POST")[1]!.answer(stored("d"));
      await vi.waitFor(() => expect(lists()).toHaveLength(3));
      lists()[2]!.answer(list(["d", "c"]));
      await vi.waitFor(() => expect(screen.querySelectorAll(".media-tile").map((one) => one.dataset.id)).toEqual(["d", "c"]));
      expect(screen.querySelector(".media-alt")).toBe(box);
    } finally {
      document.activeElement = null;
      Reflect.deleteProperty(FakeElement.prototype, "setSelectionRange");
    }
  });
});

describe("asking for a sign-in code", () => {
  it("does not take someone to the code screen who signed in with a passkey meanwhile", async () => {
    let resets = 0;
    Object.assign(session, { me: null, config: { siteOrigin: "https://site.example", siteTitle: "Site", codesAvailable: true, turnstileSiteKey: "key" } });
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    Object.assign(globalThis, { turnstile: { render: (_box: unknown, options: { callback?: (token: string) => void }) => (options.callback?.("token"), "w1"), getResponse: () => "token", reset: () => (resets += 1), remove: () => undefined } });
    Object.assign(page, { head: { appendChild: (script: { onload: () => void }) => script.onload() } });
    try {
      const screen = (await (await import("#admin/screens/signin")).default.render(context({}))) as FakeElement;
      await pause();
      const email = screen.querySelectorAll("input")[0]!;
      Object.assign(email, { reportValidity: () => true });
      input(email, "asha@site.example");
      screen.querySelector("form")!.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => expect(waitingFor("/auth/code", "POST")).toHaveLength(1));
      router.router.opened += 1;
      waitingFor("/auth/code", "POST")[0]!.answer({ ok: true });
      await pause();
      expect(addresses.filter((one) => one.includes("/login/code"))).toEqual([]);
      screen.querySelector("form")!.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => expect(waitingFor("/auth/code", "POST")).toHaveLength(2));
      router.router.opened += 1;
      waitingFor("/auth/code", "POST")[1]!.answer({ error: "down", message: "Not now." }, 503);
      await pause();
      expect(resets).toBe(0);
    } finally {
      Reflect.deleteProperty(globalThis, "turnstile");
      Reflect.deleteProperty(page, "head");
    }
  });
});
