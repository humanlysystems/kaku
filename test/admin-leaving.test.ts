// Leaving the admin (admin/src/shell.ts, router.ts, session.ts, api.ts): log out, the way to the sign-in
// screen, and reading who is signed in while the session cookie is being replaced.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

const { body } = installFakeDocument();
const addresses: string[] = [];
let reloads = 0;
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: () => null, querySelectorAll: () => [], activeElement: null });
Object.assign(globalThis, {
  HTMLElement: FakeElement,
  history: { state: null, pushState: (_state: unknown, _title: string, url: string) => addresses.push(url), replaceState: (_state: unknown, _title: string, url: string) => addresses.push(url) },
  location: { pathname: "/ctrl/messages", search: "?q=visitor@site.example", reload: () => (reloads += 1) },
  BroadcastChannel: class {
    postMessage(): void {}
  },
});

let answers: (() => Response | Promise<Response>)[] = [];
let sent: string[] = [];
const refusal = () => Response.json({ error: "unauthorized", message: "Sign in to continue." }, { status: 401 });
const me = (id: string, more: object = {}) => () => Response.json({ user: { id, passkeys: 0 }, signsOutInMs: 900_000, ...more });

let api: typeof import("#admin/api");
let router: typeof import("#admin/router");
let shell: typeof import("#admin/shell");
let reauth: typeof import("#admin/components/reauth");
let loadMe: (typeof import("#admin/session"))["loadMe"];
let session: { me: { id: string } | null; keptToCopy: boolean; codesAllowed: boolean };
const told: string[] = [];

const answering = (async (url: string) => {
  sent.push(url.replace("/ctrl/api", ""));
  return (answers.shift() ?? me("asha"))();
}) as typeof fetch;

beforeAll(async () => {
  globalThis.fetch = answering;
  [api, router, shell, reauth] = await Promise.all([import("#admin/api"), import("#admin/router"), import("#admin/shell"), import("#admin/components/reauth")]);
  const sessionModule = await import("#admin/session");
  loadMe = sessionModule.loadMe;
  session = sessionModule.session as unknown as typeof session;
  api.apiConfig.onSignedOut = () => void told.push("signed-out");
  api.apiConfig.onOtherPerson = (path?: string) => void told.push(path && path !== "/" ? `other ${path}` : "other");
  router.router.clear = () => void told.push("cleared");
});

beforeEach(() => {
  answers = [];
  sent = [];
  told.length = addresses.length = reloads = 0;
  session.me = { id: "asha" };
  session.keptToCopy = false;
  api.pageOwner.id = "asha";
});

describe("log out", () => {
  it("ends the session on the server from a page kept for copying too", async () => {
    session.me = null;
    session.keptToCopy = true;
    answers = [() => Response.json({ ok: true })];
    await shell.logOut();
    expect(sent).toEqual(["/auth/logout"]);
    expect(addresses).toEqual(["/ctrl/login"]);
  });

  it("starts the page afresh when the browser's session is someone else's", async () => {
    for (const person of [{ id: "asha" }, null]) {
      session.me = person;
      answers = [refusal];
      await shell.logOut();
    }
    expect(told).toEqual(["other", "other"]);
    expect(addresses).toEqual([]);
  });
});

describe("a page kept for copying", () => {
  it("sends no change, also once its person has signed in from another tab, but reads and logs out", async () => {
    session.me = null;
    session.keptToCopy = true;
    const changes = [
      () => api.api.put("/settings", {}),
      () => api.api.post("/entries", {}),
      () => api.api.delete("/entries/1"),
      () => api.api.upload("/media", new ArrayBuffer(1)),
      () => api.api.form("/import", new FormData()),
    ];
    for (const change of changes) await expect(change()).rejects.toMatchObject({ status: 401, message: "Sign in to continue." });
    expect(sent).toEqual([]);
    // Each one still has the page ask who is signed in, as a refusal by the server does.
    expect(told).toEqual(changes.map(() => "signed-out"));
    await api.api.get("/media");
    await api.api.post("/auth/logout");
    // Left for the sign-in screen: a save still waiting stops without an answer, but an emailed link works.
    session.keptToCopy = false;
    let answered = false;
    void api.api.put("/settings", {}).finally(() => (answered = true)).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    await api.api.post("/account/email/confirm", { token: "x" });
    session.me = { id: "asha" };
    await api.api.put("/settings", {});
    expect(sent).toEqual(["/media", "/auth/logout", "/account/email/confirm", "/settings"]);
  });
});

describe("a change under way when its page is left", () => {
  const settled = (change: Promise<unknown>) => {
    let state = "waiting";
    change.then(() => (state = "answered"), () => (state = "refused"));
    return () => state;
  };
  const turn = () => new Promise((resolve) => setTimeout(resolve, 10));

  it("says nothing any more, whether it was stored, refused or cut off", async () => {
    const ends = [() => Response.json({ ok: true }), refusal, () => Promise.reject(new TypeError("Failed to fetch"))];
    for (const end of ends) {
      session.me = { id: "asha" };
      let finish: () => void = () => undefined;
      answers = [() => new Promise<void>((resolve) => (finish = resolve)).then(end)];
      const state = settled(api.api.upload("/media", new ArrayBuffer(1)));
      session.me = null;
      finish();
      await turn();
      expect(state()).toBe("waiting");
    }
    expect(sent).toEqual(["/media", "/media", "/media"]);
  });

  it("goes for what a screen was still reading too, but not for the sign-in screens or who is signed in", async () => {
    const states: string[] = [];
    for (const [path, options, leavesFirst] of [["/entries/p1", {}, false], ["/entries/p1", {}, true], ["/auth/config", {}, true], ["/me", { quiet: true }, true]] as const) {
      session.me = leavesFirst ? null : { id: "asha" };
      let finish: () => void = () => undefined;
      answers = [() => new Promise<void>((resolve) => (finish = resolve)).then(() => Response.json({ ok: true }))];
      const state = settled(api.api.get(path, options));
      await turn();
      session.me = null;
      finish();
      await turn();
      states.push(state());
    }
    expect(states).toEqual(["waiting", "waiting", "answered", "answered"]);
  });

  it("is not sent when the session ended while it waited for another tab, and lets that wait go", async () => {
    let grant: () => void = () => undefined;
    let isHeld = true;
    const locks = { request: (_name: string, _options: object, run: () => Promise<unknown>) => new Promise<void>((resolve) => (grant = resolve)).then(run).finally(() => (isHeld = false)) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
      const state = settled(api.api.post("/me/sessions/end-others"));
      session.me = null;
      grant();
      await turn();
      expect([sent, state(), isHeld]).toEqual([[], "waiting", false]);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("holds other tabs up for less time than they wait", async () => {
    const limits: number[] = [];
    const locks = { request: (_name: string, _options: object, run: () => Promise<unknown>) => run() };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limits.push(ms), new AbortController().signal));
    try {
      answers = [() => Response.json({ ok: true })];
      await api.api.post("/me/sessions/end-others");
      const [wait, request] = limits;
      expect([limits.length, request! < wait!]).toEqual([2, true]);
    } finally {
      timeout.mockRestore();
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("asks no emailed code of someone who may not use one when the check before the dialog fails", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    try {
      answers = [me("asha", { user: { id: "asha", passkeys: 1 }, codesAllowed: false }), () => Response.json({ error: "down", message: "Down." }, { status: 503 })];
      await loadMe();
      const step = reauth.withRecentSignIn(async () => {
        throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
      });
      const choice = (name: string) => body.querySelectorAll("button").find((one) => one.textContent === name);
      await vi.waitFor(() => expect(choice("Use your passkey")).toBeDefined());
      expect(choice("Email me a code")).toBeUndefined();
      choice("Cancel")!.click();
      expect(await step).toBeNull();
    } finally {
      session.codesAllowed = true;
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });
});

describe("an uploaded theme's scripts switch", () => {
  it("is no unsaved work, as it saves when it changes and goes back when that fails", async () => {
    const { default: screen } = await import("#admin/screens/theme-detail");
    const { isNoWork } = await import("#admin/idle");
    const version = { id: "v1", key: "uploaded-t1-v1", version: "1.0", author: "Ben", bytes: 10, fileCount: 1, uploadedAt: "2026-12-27T00:00:00.000Z", uploadedBy: "Asha", screenshot: null, scripts: [{ path: "a.js", bytes: 5 }], manifest: { categories: [], modes: ["light"], layouts: [], accents: [], fonts: { heading: [], body: [] } } };
    session.me = { id: "asha", role: "owner" } as { id: string };
    answers = [() => Response.json({ themes: [{ id: "t1", name: "Plain", scriptsEnabled: false, current: version, versions: [version] }] }), () => Response.json({ appearance: { theme: "tideline" } })];
    const holder = screen.render({ params: { id: "t1" }, isCurrent: () => true, onLeave: () => undefined }) as FakeElement;
    await vi.waitFor(() => expect(holder.querySelector("input")).not.toBeNull());
    Object.assign(globalThis, { HTMLInputElement: FakeElement });
    try {
      expect(isNoWork(holder.querySelector("input"))).toBe(true);
    } finally {
      Reflect.deleteProperty(globalThis, "HTMLInputElement");
    }
  });
});

describe("an export that was asked for", () => {
  it("is downloaded by the browser once the server allows it, and not after the page was left", async () => {
    const { exportLink } = await import("#admin/components/export-everything");
    const append = body.appendChild.bind(body);
    let followed: string[] = [];
    body.appendChild = ((node: FakeElement) => {
      if (node.getAttribute("href")) node.click = () => void followed.push(node.getAttribute("href")!);
      return append(node);
    }) as typeof body.appendChild;
    try {
      for (const leaves of [false, true]) {
        for (const old of body.querySelectorAll(".toast")) old.remove();
        followed = [];
        const asked: string[] = [];
        const finishes: (() => void)[] = [];
        globalThis.fetch = ((url: string) => (asked.push(url), new Promise<Response>((resolve) => finishes.push(() => resolve(Response.json({ ok: true })))))) as typeof fetch;
        // Opening Tools again draws a new link, which can start a second export beside the first.
        for (const link of [exportLink(), exportLink()] as FakeElement[]) link.click();
        expect(asked).toEqual(["/ctrl/api/export/check", "/ctrl/api/export/check"]);
        if (leaves) {
          session.me = null;
          router.endKept();
        }
        for (const finish of finishes) finish();
        await new Promise((resolve) => setTimeout(resolve, 20));
        // The two messages are the ones that say it started.
        expect([followed, body.querySelectorAll(".toast").length]).toEqual([leaves ? [] : ["/ctrl/api/export", "/ctrl/api/export"], 2]);
      }
    } finally {
      body.appendChild = append;
      globalThis.fetch = answering;
    }
  });
});

describe("going to the sign-in screen", () => {
  it("keeps the screen to come back to, but not what was searched for", () => {
    expect(router.signInPath()).toBe("/login?next=%2Fmessages");
  });

  it("clears the page before the sign-in screen's code has loaded, and reloads if it cannot load", async () => {
    let fail: (error: Error) => void = () => undefined;
    router.route("/messages", () => new Promise((_resolve, reject) => (fail = reject)));
    session.keptToCopy = true;
    const going = router.leaveForSignIn("/messages");
    expect(told).toEqual(["cleared"]);
    expect(session.me).toBeNull();
    expect(session.keptToCopy).toBe(false);
    fail(new TypeError("Failed to fetch dynamically imported module"));
    await going;
    expect(reloads).toBe(1);
  });
});

describe("confirming a new sign-in email", () => {
  it("goes to Your account of whoever is signed in by then, on a fresh page", async () => {
    const screen = (await import("#admin/screens/confirm-email")).default;
    const { location } = globalThis as unknown as { location: { hash?: string } };
    const handOver = api.apiConfig.onOtherPerson;
    const paths: (string | undefined)[] = [];
    api.apiConfig.onOtherPerson = (path?: string) => void paths.push(path);
    location.hash = `#${"a".repeat(32)}`;
    session.me = { id: "asha" };
    api.pageOwner.id = "asha";
    answers = [() => Response.json({ email: "ben@site.example", signedIn: true }), me("ben")];
    try {
      const card = screen.render() as FakeElement;
      card.querySelector("form")!.dispatchEvent(new FakeEvent("submit"));
      await vi.waitFor(() => expect(paths).toEqual(["/account"]));
      expect(sent).toEqual(["/account/email/confirm", "/me"]);
    } finally {
      api.apiConfig.onOtherPerson = handOver;
      delete location.hash;
    }
  });
});

describe("opening another screen", () => {
  it("starts at its top, but a filter, a replaced address, and Back or Forward leave the scroll position alone", async () => {
    const scrolls: number[][] = [];
    type Move = (state: unknown, title: string, url: string) => void;
    const { location: place, history: moves } = globalThis as unknown as { location: { pathname: string }; history: { pushState: Move; replaceState: Move } };
    const before = place.pathname;
    const { pushState, replaceState } = moves;
    vi.stubGlobal("window", { scrollTo: (...to: number[]) => void scrolls.push(to) });
    moves.pushState = moves.replaceState = (_state, _title, url) => void (place.pathname = url.split("?")[0]!);
    for (const path of ["/scroll-a", "/scroll-b"]) router.route(path, async () => ({ default: { render: () => new FakeElement("p") } }));
    try {
      await router.navigate("/scroll-a");
      expect(scrolls).toEqual([[0, 0]]);
      await router.navigate("/scroll-a?q=boat");
      await router.navigate("/scroll-b", { replace: true });
      await router.render();
      expect(scrolls).toHaveLength(1);
    } finally {
      place.pathname = before;
      Object.assign(moves, { pushState, replaceState });
      router.router.current = null;
      vi.unstubAllGlobals();
    }
  });
});

describe("someone else signed in from another tab", () => {
  it("ends the first person's page before the browser starts loading the next one", async () => {
    const { toast } = await import("#admin/components/ui");
    const page = (globalThis as unknown as { document: { title: string; querySelectorAll: (selector: string) => FakeElement[] } }).document;
    const { querySelectorAll } = page;
    page.querySelectorAll = (selector) => body.querySelectorAll(selector);
    page.title = "An unpublished draft · Kaku";
    toast("Sent to visitor@site.example.");
    const { location: place } = globalThis as unknown as { location: { replace?: (url: string) => void } };
    const person = session.me;
    const steps: string[] = [];
    const opened = router.router.opened;
    const forget = () => void steps.push("forgot");
    router.router.forgetters.push(forget);
    router.router.cleanups.push(() => void steps.push("cleaned"));
    router.router.current = { render: () => ({}) };
    place.replace = (url) => void steps.push(`${url} ${String(session.me)} ${String(router.router.current)} ${router.router.opened > opened}`);
    told.length = 0;
    try {
      Object.assign(session, { me: { id: "asha" }, keptToCopy: false });
      router.leaveForOtherPerson("/posts");
      expect(told).toEqual(["cleared"]);
      expect([page.title, body.querySelectorAll(".toast").length]).toEqual(["Admin", 0]);
      expect(steps).toEqual(["cleaned", "forgot", "/ctrl/posts null null true"]);
    } finally {
      page.querySelectorAll = querySelectorAll;
      router.router.forgetters.splice(router.router.forgetters.indexOf(forget), 1);
      delete place.replace;
      session.me = person;
    }
  });
});

describe("work kept outside the screens", () => {
  it("goes when nobody is signed in any more and a public screen opens, not while the person is at work", () => {
    let forgotten = 0;
    router.router.forgetters.push(() => (forgotten += 1));
    const person = session.me;
    try {
      Object.assign(session, { me: { id: "asha" }, keptToCopy: false });
      router.endKept();
      expect(forgotten).toBe(0);
      Object.assign(session, { me: null, keptToCopy: true });
      router.endKept();
      expect([forgotten, session.keptToCopy]).toEqual([1, false]);
    } finally {
      router.router.forgetters.pop();
      session.me = person;
    }
  });
});

describe("a search typed just before the screen is left", () => {
  it("is not run any more, as it would write itself into the next screen's address", async () => {
    const { afterTypingPause } = await import("#admin/components/lists-search");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let searches = 0;
      const typed = afterTypingPause(() => (searches += 1));
      typed();
      typed();
      await vi.advanceTimersByTimeAsync(1000);
      expect(searches).toBe(1);
      typed();
      router.router.opened += 1;
      await vi.advanceTimersByTimeAsync(1000);
      expect(searches).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("reading the signed-in person again on an open page", () => {
  it("tries once more, as the refused cookie may have been replaced meanwhile", async () => {
    answers = [refusal, me("asha")];
    expect((await loadMe())?.id).toBe("asha");
    expect(told).toEqual([]);
  });

  it("hands an ended session to the usual question and keeps naming the page's person", async () => {
    answers = [refusal, refusal];
    await expect(loadMe()).rejects.toThrow();
    expect(told).toEqual(["signed-out"]);
    expect(session.me?.id).toBe("asha");
    expect(api.pageOwner.id).toBe("asha");
  });

  it("starts afresh for someone else who signs in here, so nothing the first person left running goes on as theirs", async () => {
    session.me = null;
    answers = [me("ben")];
    void loadMe("/posts");
    await new Promise((resolve) => setTimeout(resolve));
    expect(told).toEqual(["other /posts"]);
    expect(session.me).toBeNull();
    expect(api.pageOwner.id).toBe("asha");
    // A refused sign-in forgets nothing either.
    answers = [refusal];
    expect(await loadMe("/posts")).toBeNull();
    expect(api.pageOwner.id).toBe("asha");
  });

  it("starts afresh when the same person signs in again after their session ended, but not when it is still open", async () => {
    answers = [me("asha")];
    expect((await loadMe("/account"))?.id).toBe("asha");
    expect(told).toEqual([]);
    session.me = null;
    answers = [me("asha")];
    void loadMe("/posts");
    await new Promise((resolve) => setTimeout(resolve));
    expect(told).toEqual(["other /posts"]);
    // Nothing goes out under the new session until the fresh page has loaded.
    expect(session.me).toBeNull();
    // The first sign-in on a page has nothing left from before.
    told.length = 0;
    api.pageOwner.id = null;
    answers = [me("asha")];
    expect((await loadMe("/posts"))?.id).toBe("asha");
    expect(told).toEqual([]);
  });

  it("leaves an ended page ended when a read that is no sign-in is answered after its person signed in again", async () => {
    answers = [me("asha")];
    await loadMe("/account");
    session.me = null;
    session.keptToCopy = true;
    try {
      answers = [me("asha")];
      expect(await loadMe()).toBeNull();
      expect([session.me, session.keptToCopy, told]).toEqual([null, true, []]);
    } finally {
      session.keptToCopy = false;
    }
  });

  it("returns nobody at the start, when no session is expected", async () => {
    session.me = null;
    answers = [refusal];
    expect(await loadMe()).toBeNull();
    expect(told).toEqual([]);
  });
});

describe("the counts on the rail", () => {
  it("keep the newest answer when an earlier one arrives after it", async () => {
    const { loadCounts, session: whole } = (await import("#admin/session")) as unknown as { loadCounts: () => Promise<unknown>; session: { counts: { messages: number } } };
    const arrive: ((messages: number) => void)[] = [];
    const counted = () => new Promise<Response>((resolve) => arrive.push((messages) => resolve(Response.json({ content: { post: 0, note: 0, page: 0, project: 0 }, media: 0, counts: { messages: { new: messages } } }))));
    answers = [counted, counted];
    const both = [loadCounts(), loadCounts()];
    arrive[1]!(1);
    await both[1];
    arrive[0]!(2);
    await both[0];
    expect(whole.counts.messages).toBe(1);
  });
});

describe("the address field of a post", () => {
  it("marks what was typed as not taken in until the server says it is free", async () => {
    const { slugField } = await import("#admin/components/editor-publish-fields");
    const taken: string[] = [];
    const input = (slugField("1", "old", "old", "site.example", (slug) => taken.push(slug), () => undefined).element as FakeElement).querySelector("input")!;
    const type = async (value: string) => {
      input.value = value;
      input.dispatchEvent(new FakeEvent("input"));
      const before = "unsent" in input.dataset;
      await new Promise((resolve) => setTimeout(resolve, 700));
      return [before, "unsent" in input.dataset];
    };
    answers = [refusal];
    expect(await type("new")).toEqual([true, true]);
    answers = [() => Response.json({ ok: true })];
    expect(await type("newer")).toEqual([true, false]);
    expect(taken).toEqual(["newer"]);
    // An answer about the address before this one does not count for it.
    let answerEarlier: (response: Response) => void = () => undefined;
    answers = [() => new Promise((resolve) => (answerEarlier = resolve)), refusal];
    await type("first");
    input.value = "second";
    input.dispatchEvent(new FakeEvent("input"));
    answerEarlier(Response.json({ ok: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(["unsent" in input.dataset, taken]).toEqual([true, ["newer"]]);
  });
});

describe("the date a post is published on", () => {
  const unsent = (element: unknown) => (element as FakeElement).querySelectorAll("input").some((input) => "unsent" in input.dataset);
  const zone = { zone: "UTC", isSite: true };

  it("counts as work until it is published or put back", async () => {
    const { publishedDateField, publishTimeField } = await import("#admin/components/editor-publish-when");
    const published = publishedDateField("2026-03-14T08:30:00.000Z", zone, "/a").element as FakeElement;
    const date = published.querySelectorAll("input")[0]!;
    const seen = [unsent(published)];
    for (const value of ["2026-03-15", "2026-03-14"]) {
      date.value = value;
      date.dispatchEvent(new FakeEvent("input"));
      seen.push(unsent(published));
    }
    expect(seen).toEqual([false, true, false]);
    // A changed time counts by itself, also while the date is empty for its replacement.
    const clock = published.querySelectorAll("input")[1]!;
    clock.value = "09:15";
    date.value = "";
    date.dispatchEvent(new FakeEvent("input"));
    expect("unsent" in clock.dataset).toBe(true);
    const time = publishTimeField(zone, () => undefined).element as FakeElement;
    const [now, set] = time.querySelectorAll("input");
    const choose = (picked: FakeElement) => {
      for (const one of [now!, set!]) one.checked = one === picked;
      picked.dispatchEvent(new FakeEvent("change"));
      return unsent(time);
    };
    expect([unsent(time), choose(set!), choose(now!)]).toEqual([false, true, false]);
  });
});

describe("the card of a scheduled post", () => {
  it("takes one action at a time, as a second one would take in what is typed meanwhile", async () => {
    const { scheduledCard } = await import("#admin/components/editor-schedule");
    let finish: () => void = () => undefined;
    const waits = () => new Promise<void>((resolve) => (finish = resolve));
    const card = scheduledCard({ title: "Post", scheduledFor: "2027-03-14T08:30:00.000Z", zone: { zone: "UTC", isSite: true }, sectionName: "", liveSince: null, editedSince: null, onAgain: waits, onChangeTime: () => undefined, onPublishNow: waits, onCancelSchedule: waits, onUnpublish: () => undefined, onKeepPublished: async () => undefined }) as FakeElement & { inert?: boolean };
    for (const name of ["Schedule again with edits", "Publish now", "Cancel schedule"]) {
      card.querySelectorAll("button").find((one) => one.textContent === name)!.click();
      expect(card.inert).toBe(true);
      finish();
      await vi.waitFor(() => expect(card.inert).toBe(false));
    }
  });
});

describe("choices the server gets only with Schedule or Publish", () => {
  const isUnsent = (element: unknown) => (element as FakeElement).querySelectorAll("input").some((input) => "unsent" in input.dataset);

  it("count as work: the time of a schedule and a page's place in the menus", async () => {
    const { chooseTimeCard } = await import("#admin/components/editor-schedule");
    const card = chooseTimeCard({ title: "Schedule", zone: { zone: "UTC", isSite: true }, initial: "2027-03-14T08:30:00.000Z", onSchedule: async () => undefined, onCancel: () => undefined }) as FakeElement;
    const time = card.querySelectorAll("input")[1]!;
    const seen = [isUnsent(card)];
    for (const value of ["09:00", "08:30"]) {
      time.value = value;
      time.dispatchEvent(new FakeEvent("input"));
      seen.push(isUnsent(card));
    }
    expect(seen).toEqual([false, true, false]);

    const { menuPlaceField } = await import("#admin/components/editor-page-menus");
    const place = menuPlaceField({ header: [], footer: [] }, "/about").element as FakeElement;
    const header = place.querySelectorAll("input")[0]!;
    const places = [isUnsent(place)];
    for (const checked of [true, false]) {
      header.checked = checked;
      header.dispatchEvent(new FakeEvent("change"));
      places.push(isUnsent(place));
    }
    expect(places).toEqual([false, true, false]);
  });

  it("count as work: a project link without a usable address", async () => {
    const { hasUnsavedLink } = await import("#admin/components/lists-project-form");
    expect([[], [{ label: "", url: "" }], [{ label: "Code", url: "https://a.example" }], [{ label: "Code", url: "" }], [{ label: "", url: "javascript:x" }]].map(hasUnsavedLink)).toEqual([false, false, false, true, true]);
  });
});

describe("work the screen's own save leaves out", () => {
  it("keeps both addresses of a redirect marked until Add redirect sends them", async () => {
    const { redirectsGroup } = await import("#admin/components/settings-redirects");
    answers = [() => Response.json({ redirects: [], total: 0, pageSize: 50 })];
    const inputs = (redirectsGroup() as FakeElement).querySelectorAll("input");
    expect(inputs.map((input) => "unsent" in input.dataset)).toEqual([false, true, true]);
  });

  it("asks the project that is open, not one that finished loading after it was left", async () => {
    vi.stubGlobal("window", globalThis);
    const screen = (await import("#admin/screens/project-editor")).default;
    const whole = session as unknown as { me: object };
    whole.me = { id: "asha", role: "owner" };
    const entry = { id: "p1", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: JSON.stringify({ links: [{ label: "Code", url: "" }] }) };
    const seen: boolean[] = [];
    for (const current of [false, true]) {
      const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
      answers = Array.from({ length: 8 }, () => () => all.clone());
      let asked = false;
      const cleanups: (() => void)[] = [];
      screen.render({ params: { id: "p1" }, query: new URLSearchParams(), onLeave: (cleanup) => void cleanups.push(cleanup), isCurrent: () => ((asked = true), current) });
      await vi.waitFor(() => expect(asked).toBe(true));
      seen.push(screen.holdsUnsent!());
      for (const cleanup of cleanups) cleanup();
    }
    vi.unstubAllGlobals();
    expect(seen).toEqual([false, true]);
  });
});

describe("a form that is drawn again after its save", () => {
  type Lockable = FakeElement & { inert?: boolean };
  const settled: (() => void)[] = [];
  const later = (body: object, status = 200) => () => new Promise<Response>((resolve) => settled.push(() => resolve(Response.json(body, { status }))));
  const context = (params: Record<string, string>, cleanups: (() => void)[]) => ({ params, query: new URLSearchParams(), onLeave: (cleanup: () => void) => void cleanups.push(cleanup), isCurrent: () => true });
  const named = (root: FakeElement, name: string) => root.querySelectorAll("button").find((one) => one.textContent === name)!;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    settled.length = 0;
    Object.assign(session, { me: { id: "asha", role: "owner", name: "Asha", email: "asha@site.example" }, config: { siteOrigin: "https://site.example" } });
  });
  afterEach(() => {
    Object.assign(session, { config: null });
    vi.unstubAllGlobals();
  });

  it("stays locked until the last of two saves at once is done", async () => {
    const { whileLocked } = await import("#admin/components/settings-rows");
    const part = new FakeElement("section") as Lockable;
    const finish: (() => void)[] = [];
    const saves = [0, 1].map(() => whileLocked([part], () => new Promise<void>((resolve) => finish.push(resolve))));
    finish[0]!();
    await saves[0];
    expect(part.inert).toBe(true);
    finish[1]!();
    await saves[1];
    expect(part.inert).toBe(false);
  });

  it("takes no next redirect until the one sent is stored", async () => {
    const { redirectsGroup } = await import("#admin/components/settings-redirects");
    answers = [() => Response.json({ redirects: [], total: 0, pageSize: 50 }), later({ ok: true }), () => Response.json({ redirects: [], total: 0, pageSize: 50 })];
    const root = redirectsGroup() as FakeElement;
    const fields = (root.querySelector(".rd-add") as FakeElement).querySelectorAll(".fld") as Lockable[];
    expect(fields).toHaveLength(2);
    await pause();
    named(root, "Add redirect").click();
    await vi.waitFor(() => expect(settled).toHaveLength(1));
    expect(fields.map((one) => one.inert)).toEqual([true, true]);
    settled[0]!();
    await vi.waitFor(() => expect(fields.map((one) => one.inert)).toEqual([false, false]));
  });

  it("takes no edits of a project from Publish until it is out, and saves the next one with the new version", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const entry = { id: "p1", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    const bodies: { version: number }[] = [];
    let finish: () => void = () => undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return (bodies.push(JSON.parse(String(init.body)) as { version: number }), Response.json({ version: 3, updatedAt: entry.updated_at }));
      if (!url.endsWith("/publish")) return all.clone();
      return new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ version: 2, status: "published" }))));
    }) as typeof fetch;
    const cleanups: (() => void)[] = [];
    (globalThis as unknown as { document: { title: string } }).document.title = "Projects · Kaku";
    try {
      const holder = screen.render(context({ id: "p1" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      const body = holder.querySelector(".pe-body") as Lockable;
      const name = body.querySelectorAll("input").find((one) => one.value === "Lamp")!;
      named(holder, "Publish").click();
      await pause();
      expect(body.inert).toBe(true);
      // A change that was already on its way, such as a picture still uploading.
      name.value = "Lantern";
      name.dispatchEvent(new FakeEvent("input"));
      // Long enough for the autosave to be due while the publish is still out.
      await new Promise((resolve) => setTimeout(resolve, 2100));
      expect(bodies).toEqual([]);
      // The person is on another screen by then, so nothing is drawn again here.
      router.router.opened += 1;
      finish();
      await vi.waitFor(() => expect(bodies.map((one) => one.version)).toEqual([2]));
      await vi.waitFor(() => expect(body.inert).toBe(false));
    } finally {
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("sends no project edit typed just before it was left, and says nothing about it on the sign-in screen", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const entry = { id: "p1", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    let puts = 0;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => (init?.method === "PUT" ? ((puts += 1), Response.json({ version: 2, updatedAt: entry.updated_at })) : all.clone())) as typeof fetch;
    (globalThis as unknown as { document: { title: string } }).document.title = "Projects · Kaku";
    const cleanups: (() => void)[] = [];
    const toasts = () => body.querySelectorAll(".toast").length;
    try {
      const holder = screen.render(context({ id: "p1" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      Object.assign(session, { me: null, keptToCopy: true });
      const name = holder.querySelectorAll("input").find((one) => one.value === "Lamp")!;
      name.value = "Lantern";
      name.dispatchEvent(new FakeEvent("input"));
      session.keptToCopy = false;
      // Messages of earlier tests, which go on their own while this one waits.
      for (const old of body.querySelectorAll(".toast")) old.remove();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect([puts, toasts()]).toEqual([0, 0]);
    } finally {
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("keeps a project's form for copying when a newer version turns up after the session ended", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const entry = { id: "p9", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    let refuse: (() => void) | null = null;
    globalThis.fetch = (async (_url: string, init?: RequestInit) =>
      init?.method === "PUT" ? new Promise<Response>((resolve) => (refuse = () => resolve(Response.json({ error: "conflict", message: "Newer version.", code: "stale_version" }, { status: 409 })))) : all.clone()) as typeof fetch;
    (globalThis as unknown as { document: { title: string } }).document.title = "Projects · Kaku";
    const cleanups: (() => void)[] = [];
    try {
      const holder = screen.render(context({ id: "p9" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      const name = holder.querySelectorAll("input").find((one) => one.value === "Lamp")!;
      name.value = "Lantern";
      name.dispatchEvent(new FakeEvent("input"));
      await vi.waitFor(() => expect(refuse).not.toBeNull(), 3000);
      addresses.length = 0;
      Object.assign(session, { me: null, keptToCopy: true });
      refuse!();
      await vi.waitFor(() => expect(holder.textContent).toContain("Not saved"));
      expect(addresses).toEqual([]);
      expect(screen.leaveWarning!()).not.toBeNull();
    } finally {
      for (const cleanup of cleanups) cleanup();
      session.keptToCopy = false;
      globalThis.fetch = answering;
    }
  });

  it("does not go back to a project that was left when a newer version of it turns up, nor drops the warning of the one open now", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const entry = (id: string) => ({ id, title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" });
    const refusals: (() => void)[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return new Promise<Response>((resolve) => refusals.push(() => resolve(Response.json({ error: "conflict", message: "Newer version.", code: "stale_version" }, { status: 409 }))));
      const one = entry(url.includes("q2") ? "q2" : "q1");
      return Response.json({ entry: one, tags: [], entries: [one], total: 1, sections: [], kinds: [], terms: [] });
    }) as typeof fetch;
    (globalThis as unknown as { document: { title: string } }).document.title = "Projects · Kaku";
    const cleanups: (() => void)[] = [];
    let open = "";
    const change = async (id: string) => {
      open = id;
      const holder = screen.render({ ...context({ id }, cleanups), isCurrent: () => open === id }) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      const name = holder.querySelectorAll("input").find((one) => one.value === "Lamp")!;
      name.value = "Lantern";
      name.dispatchEvent(new FakeEvent("input"));
    };
    try {
      await change("q1");
      await vi.waitFor(() => expect(refusals).toHaveLength(1), 3000);
      await change("q2");
      addresses.length = 0;
      refusals[0]!();
      await pause();
      expect(addresses).toEqual([]);
      expect(screen.leaveWarning!()).not.toBeNull();
      // Its own save goes out here, not during the next test.
      await vi.waitFor(() => expect(refusals).toHaveLength(2), 3000);
    } finally {
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("publishes a project whose save failed once, when Publish saves it after all", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const entry = { id: "p1", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    const steps: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return (steps.push("save"), steps.length === 1 ? Response.json({ error: "down", message: "Not now." }, { status: 503 }) : Response.json({ version: 2, updatedAt: entry.updated_at }));
      if (!url.endsWith("/publish")) return all.clone();
      return (steps.push("publish"), Response.json({ version: 3, status: "published" }));
    }) as typeof fetch;
    const cleanups: (() => void)[] = [];
    (globalThis as unknown as { document: { title: string } }).document.title = "Projects · Kaku";
    try {
      const holder = screen.render(context({ id: "p1" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      const name = holder.querySelectorAll("input").find((one) => one.value === "Lamp")!;
      name.value = "Lantern";
      name.dispatchEvent(new FakeEvent("input"));
      await vi.waitFor(() => expect(holder.textContent).toContain("Not saved"), 3000);
      router.router.opened += 1;
      named(holder, "Publish").click();
      await vi.waitFor(() => expect(steps).toEqual(["save", "save", "publish"]));
      expect(holder.textContent).not.toContain("Not saved");
    } finally {
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("publishes a project with the icon that was still uploading, and saves nothing after that", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const page = (globalThis as unknown as { document: { title: string; createElement: (tag: string) => FakeElement } }).document;
    const entry = { id: "p2", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    const steps: string[] = [];
    let uploaded: () => void = () => undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/media?")) return new Promise<Response>((resolve) => (uploaded = () => resolve(Response.json({ media: { id: "icon1", url: "/media/icon.png", variants: [], mime: "image/png", width: 256, height: 256 } }))));
      if (init?.method === "PUT") return (steps.push(`save ${(JSON.parse(String(init.body)) as { fields: { iconMediaId: string | null } }).fields.iconMediaId}`), Response.json({ version: 2, updatedAt: entry.updated_at }));
      if (url.endsWith("/publish")) return (steps.push("publish"), Response.json({ version: 3, status: "published" }));
      return all.clone();
    }) as typeof fetch;
    const cleanups: (() => void)[] = [];
    page.title = "Projects · Kaku";
    const create = page.createElement;
    let picker: FakeElement | null = null;
    page.createElement = (tag) => {
      const made = create(tag);
      if (tag === "input") picker = made;
      return made;
    };
    try {
      const holder = screen.render(context({ id: "p2" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      named(holder, "Change icon").click();
      Object.assign(picker!, { files: [new File(["x"], "icon.png", { type: "image/png" })] });
      picker!.dispatchEvent(new FakeEvent("change"));
      await pause();
      named(holder, "Publish").click();
      await pause();
      expect(steps).toEqual([]);
      router.router.opened += 1;
      uploaded();
      await vi.waitFor(() => expect(steps).toContain("publish"));
      await new Promise((resolve) => setTimeout(resolve, 2100));
      expect(steps).toEqual(["save icon1", "publish"]);
    } finally {
      page.createElement = create;
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("neither saves nor publishes a project left for the sign-in screen while its icon was uploading", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const page = (globalThis as unknown as { document: { title: string; createElement: (tag: string) => FakeElement } }).document;
    const entry = { id: "p5", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    const steps: string[] = [];
    let uploaded: () => void = () => undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/media?")) return new Promise<Response>((resolve) => (uploaded = () => resolve(Response.json({ media: { id: "icon1", url: "/media/icon.png", variants: [], mime: "image/png", width: 256, height: 256 } }))));
      if (init?.method === "PUT" || url.endsWith("/publish")) steps.push(url);
      return all.clone();
    }) as typeof fetch;
    const cleanups: (() => void)[] = [];
    page.title = "Projects · Kaku";
    const create = page.createElement;
    let picker: FakeElement | null = null;
    page.createElement = (tag) => {
      const made = create(tag);
      if (tag === "input") picker = made;
      return made;
    };
    try {
      const holder = screen.render(context({ id: "p5" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      named(holder, "Change icon").click();
      Object.assign(picker!, { files: [new File(["x"], "icon.png", { type: "image/png" })] });
      picker!.dispatchEvent(new FakeEvent("change"));
      await pause();
      named(holder, "Publish").click();
      session.me = null;
      for (const old of body.querySelectorAll(".toast")) old.remove();
      uploaded();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect([steps, body.querySelectorAll(".toast").length]).toEqual([[], 0]);
    } finally {
      page.createElement = create;
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("does not publish a project when the icon it waited for failed to upload", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const page = (globalThis as unknown as { document: { title: string; createElement: (tag: string) => FakeElement } }).document;
    const entry = { id: "p3", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: "{}" };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    const steps: string[] = [];
    let fail: () => void = () => undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/media?")) return new Promise<Response>((resolve) => (fail = () => resolve(Response.json({ error: "down" }, { status: 503 }))));
      if (init?.method === "PUT" || url.endsWith("/publish")) steps.push(url);
      return all.clone();
    }) as typeof fetch;
    const cleanups: (() => void)[] = [];
    page.title = "Projects · Kaku";
    const create = page.createElement;
    let picker: FakeElement | null = null;
    page.createElement = (tag) => {
      const made = create(tag);
      if (tag === "input") picker = made;
      return made;
    };
    try {
      const holder = screen.render(context({ id: "p3" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-body")).not.toBeNull());
      const body = holder.querySelector(".pe-body") as Lockable;
      named(holder, "Change icon").click();
      Object.assign(picker!, { files: [new File(["x"], "icon.png", { type: "image/png" })] });
      picker!.dispatchEvent(new FakeEvent("change"));
      await pause();
      named(holder, "Publish").click();
      await pause();
      expect(body.inert).toBe(true);
      fail();
      await vi.waitFor(() => expect(body.inert).toBe(false));
      expect(steps).toEqual([]);
    } finally {
      page.createElement = create;
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("leaves a project without an icon when Remove is pressed during the upload of a new one", async () => {
    const screen = (await import("#admin/screens/project-editor")).default;
    const page = (globalThis as unknown as { document: { title: string; createElement: (tag: string) => FakeElement } }).document;
    const entry = { id: "p4", title: "Lamp", slug: "lamp", status: "draft", version: 1, updated_at: "2026-12-27T00:00:00.000Z", menu_order: 0, fields_json: JSON.stringify({ iconMediaId: "old" }), icon: { url: "/media/old.png" } };
    const all = Response.json({ entry, tags: [], entries: [entry], total: 1, sections: [], kinds: [], terms: [] });
    const icons: (string | null)[] = [];
    let uploaded: () => void = () => undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.includes("/media?")) return new Promise<Response>((resolve) => (uploaded = () => resolve(Response.json({ media: { id: "new", url: "/media/new.png", variants: [], mime: "image/png", width: 256, height: 256 } }))));
      if (init?.method === "PUT") return (icons.push((JSON.parse(String(init.body)) as { fields: { iconMediaId: string | null } }).fields.iconMediaId), Response.json({ version: icons.length + 1, updatedAt: entry.updated_at }));
      return all.clone();
    }) as typeof fetch;
    const cleanups: (() => void)[] = [];
    page.title = "Projects · Kaku";
    const create = page.createElement;
    let picker: FakeElement | null = null;
    page.createElement = (tag) => {
      const made = create(tag);
      if (tag === "input") picker = made;
      return made;
    };
    try {
      const holder = screen.render(context({ id: "p4" }, cleanups)) as FakeElement;
      await vi.waitFor(() => expect(holder.querySelector(".pe-icon-actions")).not.toBeNull());
      const actions = holder.querySelector(".pe-icon-actions")!;
      named(actions, "Change icon").click();
      Object.assign(picker!, { files: [new File(["x"], "icon.png", { type: "image/png" })] });
      picker!.dispatchEvent(new FakeEvent("change"));
      await pause();
      named(actions, "Remove").click();
      uploaded();
      await vi.waitFor(() => expect(icons).toHaveLength(1), { timeout: 3000 });
      await pause();
      expect(icons).toEqual([null]);
      expect(holder.querySelectorAll("button").some((one) => one.textContent === "Remove")).toBe(false);
    } finally {
      page.createElement = create;
      for (const cleanup of cleanups) cleanup();
      globalThis.fetch = answering;
    }
  });

  it("reports the Appearance draft kept behind a theme preview or another screen, for a session that ends there", async () => {
    const [{ openDraft }, { typedUnwarned }] = await Promise.all([import("#admin/components/appearance-state"), import("#admin/idle")]);
    const page = (globalThis as unknown as { document: { querySelectorAll?: unknown } }).document;
    const [select, current] = [page.querySelectorAll, router.router.current];
    page.querySelectorAll = () => [];
    router.router.current = { render: () => ({}) };
    expect(typedUnwarned()).toBe(false);
    openDraft.store = { dirty: () => true } as never;
    try {
      expect(typedUnwarned()).toBe(true);
      // Given up with the page, so the next sign-in starts from what is stored.
      for (const forget of router.router.forgetters) forget();
      expect(openDraft.store).toBeNull();
      expect(typedUnwarned()).toBe(false);
    } finally {
      openDraft.store = null;
      page.querySelectorAll = select;
      router.router.current = current;
    }
  });

  it("takes no second reply until the comments are drawn again", async () => {
    const { commentCard } = await import("#admin/components/messages-comments");
    let drawn: () => void = () => undefined;
    const comment = { id: "c1", entryId: "e1", entryType: "post", entryTitle: "Post", entryPath: "/post", parentId: null, name: "Ben", email: "", body: "Hello", status: "waiting", createdAt: "2026-12-27T00:00:00.000Z", byUser: false, firstFromPerson: false, spamScore: null };
    const card = commentCard(comment as never, () => new Promise<void>((resolve) => (drawn = resolve))) as Lockable;
    named(card, "Reply").click();
    card.querySelector("textarea")!.value = "Thanks";
    card.querySelector("form")!.dispatchEvent(new FakeEvent("submit"));
    await vi.waitFor(() => expect(sent).toEqual(["/comments/c1/reply"]));
    await pause();
    expect(card.inert).toBe(true);
    drawn();
    await vi.waitFor(() => expect(card.inert).toBe(false));
  });

  it("takes no edits of Appearance during a save, also on a tab opened meanwhile", async () => {
    const screen = (await import("#admin/screens/appearance")).default;
    const appearance = { theme: "minimal", mode: "auto", accent: "#C2410C", headingFont: "Charter", bodyFont: "Charter", textSize: "medium", roundedImages: false, menuPlacement: "top", footerText: "", showCredit: true, showSocial: true, textAlign: "left", photos: { fullScreen: true, frame: "none", frameColour: "white", polaroidCaption: true } };
    const stored = { appearance, sections: [], menus: { header: [], footer: [] }, menuLinks: [], socialNetworks: [], fonts: [], themes: [], stage: "live" };
    const loaded = Response.json(stored);
    let finish: () => void = () => undefined;
    let puts = 0;
    globalThis.fetch = (async (_url: string, init?: RequestInit) =>
      init?.method === "PUT" ? (puts += 1) && new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ error: "server", message: "Not now." }, { status: 503 })))) : loaded.clone()) as typeof fetch;
    try {
      const { openDraft } = await import("#admin/components/appearance-state");
      openDraft.store = null;
      const holder = screen.render(context({ tab: "menus" }, [])) as FakeElement;
      await vi.waitFor(() => expect(openDraft.store).not.toBeNull());
      await pause();
      // The Style tab needs a real browser for its preview, so the change goes to the draft it edits.
      openDraft.store!.appearance.accent = "#1D4ED8";
      openDraft.store!.changed();
      const parts = (root: FakeElement) => [named(root, "Save changes"), ...root.children.slice(1)] as Lockable[];
      const locks = (root: FakeElement) => parts(root).map((one) => Boolean(one.inert));
      expect(locks(holder)).toEqual([false, false, false]);
      named(holder, "Save changes").click();
      await pause();
      expect(locks(holder)).toEqual([true, true, true]);
      const other = screen.render(context({ tab: "menus" }, [])) as FakeElement;
      expect(locks(other)).toEqual([true, true, true]);
      // Use <theme> in the preview waits in the address: what is saved replaces the draft.
      addresses.length = 0;
      screen.render({ ...context({ tab: "menus" }, []), query: new URLSearchParams("use=journal") });
      expect([openDraft.store!.appearance.theme, addresses]).toEqual(["minimal", []]);
      // Someone who stayed to copy after their session ended still gets to the draft, from a preview and on every tab.
      const person = session.me;
      const { showsKeptWork } = await import("#admin/router");
      expect(showsKeptWork(screen)).toBe(false);
      Object.assign(session, { me: null, keptToCopy: true });
      expect([showsKeptWork(screen), showsKeptWork({})]).toEqual([true, false]);
      const kept = screen.render(context({ tab: "menus" }, [])) as FakeElement;
      expect(kept.querySelectorAll("button").some((one) => one.textContent === "Save changes")).toBe(true);
      Object.assign(session, { me: person, keptToCopy: false });
      finish();
      await vi.waitFor(() => expect(locks(kept)).toEqual([false, false, false]));
      // Kept for copying only: the server would take a save again once the person has signed in from another tab.
      const before = puts;
      Object.assign(session, { me: null, keptToCopy: true });
      named(kept, "Save changes").click();
      await pause();
      expect([puts, Boolean(kept.children[1] && (kept.children[1] as Lockable).inert)]).toEqual([before, false]);
      Object.assign(session, { me: person, keptToCopy: false });
      named(kept, "Save changes").click();
      await vi.waitFor(() => expect(puts).toBe(before + 1));
      finish();
      await vi.waitFor(() => expect(locks(kept)).toEqual([false, false, false]));
    } finally {
      globalThis.fetch = answering;
    }
  });
});

describe("an answer that comes after its screen was left", () => {
  it("asks for no email change once the person has left Your account during the profile save", async () => {
    vi.stubGlobal("window", globalThis);
    const screen = (await import("#admin/screens/account")).default;
    Object.assign(session, { me: { id: "asha", role: "owner", name: "Asha", email: "asha@site.example" }, config: { siteOrigin: "https://site.example" } });
    const profile = { name: "Asha", bio: "", website: "", slug: "asha", path: "https://site.example/author/asha", showBox: true, photo: null, social: {} };
    try {
      for (const leaves of [true, false]) {
        const requests: string[] = [];
        let finish: () => void = () => undefined;
        globalThis.fetch = (async (url: string, init?: RequestInit) => {
          if (init?.method && init.method !== "GET") requests.push(`${init.method} ${url.replace("/ctrl/api", "")}`);
          if (init?.method === "PUT") return new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ ok: true }))));
          if (url.endsWith("/account/email")) return Response.json({ error: "bad", message: "No.", field: "email" }, { status: 400 });
          return Response.json({ profile, content: {}, counts: {} });
        }) as typeof fetch;
        const holder = screen.render({ query: new URLSearchParams(), isCurrent: () => true, onLeave: () => undefined, params: {} }) as FakeElement;
        await vi.waitFor(() => expect(holder.querySelectorAll("input").some((one) => one.value === "Asha")).toBe(true));
        const fill = (from: string, to: string) => {
          const field = holder.querySelectorAll("input").find((one) => one.value === from)!;
          field.value = to;
          field.dispatchEvent(new FakeEvent("input"));
        };
        fill("Asha", "Asha K");
        fill("asha@site.example", "new@site.example");
        holder.querySelectorAll("button").find((one) => one.textContent === "Save changes")!.click();
        await vi.waitFor(() => expect(requests).toEqual(["PUT /me/profile"]));
        if (leaves) router.router.opened += 1;
        finish();
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(requests).toEqual(leaves ? ["PUT /me/profile"] : ["PUT /me/profile", "POST /account/email"]);
        Object.assign(session.me!, { name: "Asha" });
      }
    } finally {
      globalThis.fetch = answering;
      Object.assign(session, { config: null });
      vi.unstubAllGlobals();
    }
  });

  it("leaves the warning of the person open now alone", async () => {
    vi.stubGlobal("window", globalThis);
    const screen = (await import("#admin/screens/user")).default;
    Object.assign(session, { me: { id: "asha", role: "owner" }, config: { siteOrigin: "https://site.example" } });
    const ben = () => Response.json({ user: { id: "ben", name: "Ben", email: "ben@site.example", role: "author", created_at: "2026-12-27T00:00:00.000Z", disabled_at: null }, passkeys: [], sessions: 0, codesBlocked: false, profile: { name: "Ben", bio: "", website: "", slug: "ben", path: "https://site.example/author/ben", showBox: true, photo: null, social: {} } });
    const drawn: boolean[] = [];
    for (const current of [false, true]) {
      answers = [ben, ben];
      let checked = false;
      const holder = screen.render({ params: { id: "ben" }, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => ((checked = true), current) }) as FakeElement;
      await vi.waitFor(() => expect(checked).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      drawn.push(holder.querySelector("select") !== null);
    }
    Object.assign(session, { config: null });
    expect(drawn).toEqual([false, true]);
    vi.unstubAllGlobals();
  });
});

describe("a slow answer to what a screen asked", () => {
  const owner = { id: "asha", role: "owner" };

  it("leaves the address alone when a theme's check fails after Upload theme was left", async () => {
    const screen = (await import("#admin/screens/theme-upload")).default;
    Object.assign(session, { me: owner });
    const seen: number[] = [];
    for (const current of [true, false]) {
      addresses.length = 0;
      let isOpen = true;
      globalThis.fetch = (async (url: string) => {
        if (!url.endsWith("/check")) return Response.json({ limits: { zipBytes: 1000, extensions: [] } });
        isOpen = current;
        return Response.json({ error: "not_found", message: "Gone." }, { status: 404 });
      }) as typeof fetch;
      try {
        await screen.render({ params: { version: "v1" }, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => isOpen });
      } finally {
        globalThis.fetch = answering;
      }
      seen.push(addresses.length);
    }
    expect(seen).toEqual([1, 0]);
  });

  it("does not put an earlier search of the messages over a later one", async () => {
    const screen = (await import("#admin/screens/messages")).default;
    Object.assign(session, { me: owner });
    const lists: { url: string; finish: (names: string[]) => void }[] = [];
    globalThis.fetch = (async (url: string) => {
      if (url.includes("/comments")) return Response.json({ comments: [], counts: { waiting: 0, approved: 0, spam: 0 }, page: 1, pageSize: 20 });
      return new Promise<Response>((resolve) => lists.push({ url, finish: (names) => resolve(Response.json({ messages: names.map((name) => ({ id: name, name, email: "a@site.example", body: "Hi", status: "read", created_at: "2026-12-27T00:00:00.000Z" })), counts: {}, total: names.length, page: 1, pageSize: 20 })) }));
    }) as typeof fetch;
    try {
      const holder = screen.render({ params: {}, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => true }) as FakeElement;
      const search = holder.querySelector(".msg-search")!;
      search.value = "zoe";
      search.dispatchEvent(new FakeEvent("input"));
      await vi.waitFor(() => expect(lists).toHaveLength(2));
      lists[1]!.finish([]);
      await vi.waitFor(() => expect(holder.textContent).toContain("No matches"));
      lists[0]!.finish(["Ola"]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(holder.textContent).toContain("“zoe”");
      expect(holder.textContent).not.toContain("Ola");
    } finally {
      globalThis.fetch = answering;
    }
  });
});

describe("a save still on its way", () => {
  const ben = { user: { id: "ben", name: "Ben", email: "ben@site.example", role: "author", created_at: "2026-12-27T00:00:00.000Z", disabled_at: null }, passkeys: [], sessions: 1, codesBlocked: false, profile: { name: "Ben", bio: "", website: "", slug: "ben", path: "https://site.example/author/ben", showBox: true, photo: null, social: {} } };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  const settled: (() => void)[] = [];
  const later = (body: object = {}, status = 200) => () => new Promise<Response>((resolve) => settled.push(() => resolve(Response.json(body, { status }))));
  const context = { params: { id: "ben" }, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => true };
  const named = (root: FakeElement, name: string) => root.querySelectorAll("button").find((one) => one.textContent === name)!;
  const openBen = async () => {
    const screen = (await import("#admin/screens/user")).default;
    answers = [() => Response.json(ben), () => Response.json(ben)];
    const holder = screen.render(context) as FakeElement;
    await vi.waitFor(() => expect(holder.querySelector("select")).not.toBeNull());
    sent = [];
    return holder;
  };

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    settled.length = 0;
    Object.assign(session, { me: { id: "asha", role: "owner", name: "Asha", email: "asha@site.example" }, config: { siteOrigin: "https://site.example" } });
  });
  afterEach(() => {
    Object.assign(session, { config: null });
    vi.unstubAllGlobals();
  });

  it("does not take the person back from the screen they went to", async () => {
    const go = router.navigateFromHere();
    router.router.opened += 1;
    await go("/account/security");
    expect(addresses).toEqual([]);
  });

  it("does not draw the screen again when the session ended during the wait and the person stayed to copy", async () => {
    const person = session.me;
    const open = router.router.current;
    const goes: number[] = [];
    // The form of the test before this one, which would ask its own question.
    router.router.current = null;
    try {
      for (const ended of [false, true]) {
        addresses.length = 0;
        Object.assign(session, { me: { id: "asha" }, keptToCopy: false });
        const go = router.navigateFromHere();
        if (ended) Object.assign(session, { me: null, keptToCopy: true });
        // Only the address counts here: the route is not loaded in this file, so drawing it may not finish.
        void go("/account/security").catch(() => undefined);
        await pause();
        goes.push(addresses.length);
      }
      expect(goes).toEqual([1, 0]);
    } finally {
      router.router.current = open;
      Object.assign(session, { me: person, keptToCopy: false });
    }
  });

  it("locks a person's form, and sends no role picked after Save changes", async () => {
    const holder = await openBen();
    const name = holder.querySelectorAll("input").find((one) => one.value === "Ben")!;
    name.value = "Benjamin";
    answers = [later()];
    named(holder, "Save changes").click();
    await vi.waitFor(() => expect(settled).toHaveLength(1));
    const locked = () => holder.querySelectorAll(".set-group").map((one) => (one as FakeElement & { inert?: boolean }).inert);
    expect(new Set(locked())).toEqual(new Set([true]));
    const role = holder.querySelector("select")!;
    role.value = "editor";
    role.dispatchEvent(new FakeEvent("change"));
    settled[0]!();
    await pause();
    expect(new Set(locked())).toEqual(new Set([false]));
    expect(sent.filter((path) => path === "/users/ben")).toEqual([]);
  });

  it("keeps a person's form locked when Save changes is pressed again while the last sign-in is looked up", async () => {
    const holder = await openBen();
    const role = holder.querySelector("select")!;
    role.value = "editor";
    role.dispatchEvent(new FakeEvent("change"));
    answers = [() => Response.json({ error: "recent_sign_in", message: "Sign in again." }, { status: 403 }), later({}, 503)];
    named(holder, "Save changes").click();
    await vi.waitFor(() => expect(settled).toHaveLength(1));
    const before = [...sent];
    named(holder, "Save changes").click();
    await pause();
    expect(sent).toEqual(before);
    expect(holder.querySelectorAll(".set-group").every((one) => (one as FakeElement & { inert?: boolean }).inert)).toBe(true);
    router.router.opened += 1;
    settled[0]!();
    await pause();
  });

  it("counts a stored profile as saved when the role change after it is refused", async () => {
    const screen = (await import("#admin/screens/user")).default;
    const holder = await openBen();
    holder.querySelectorAll("input").find((one) => one.value === "Ben")!.value = "Benjamin";
    const role = holder.querySelector("select")!;
    const pick = (value: string) => {
      role.value = value;
      role.dispatchEvent(new FakeEvent("change"));
    };
    pick("editor");
    answers = [() => Response.json({ ok: true }), () => Response.json({ error: "conflict", message: "Not now." }, { status: 409 })];
    named(holder, "Save changes").click();
    await vi.waitFor(() => expect(sent).toEqual(["/users/ben/profile", "/users/ben"]));
    await pause();
    expect(screen.leaveWarning!()).not.toBeNull();
    pick("author");
    expect(screen.leaveWarning!()).toBeNull();
    holder.querySelectorAll("input").find((one) => one.value === "Benjamin")!.value = "Ben";
    expect(screen.leaveWarning!()).not.toBeNull();
  });

  it("starts a change once while the last sign-in is looked up", async () => {
    const holder = await openBen();
    answers = [() => Response.json({ error: "recent_sign_in", message: "Sign in again." }, { status: 403 }), later({}, 503)];
    named(holder, "Log out everywhere").click();
    await vi.waitFor(() => expect(settled).toHaveLength(1));
    const before = [...sent];
    named(holder, "Log out everywhere").click();
    await pause();
    expect(sent).toEqual(before);
    // The person moves on, which ends the step; the next person's buttons work at once.
    router.router.opened += 1;
    answers = [later({}, 503)];
    named(holder, "Log out everywhere").click();
    await vi.waitFor(() => expect(settled).toHaveLength(2));
    settled[0]!();
    settled[1]!();
    await pause();
  });

  it("sends an emptied sign-in address, so the server can say what is wrong with it", async () => {
    const screen = (await import("#admin/screens/account")).default;
    answers = [() => Response.json(ben)];
    const holder = screen.render({ ...context, params: {} }) as FakeElement;
    await vi.waitFor(() => expect(named(holder, "Save changes")).toBeDefined());
    const email = holder.querySelectorAll("input").find((one) => one.value === "asha@site.example")!;
    email.value = "";
    email.dispatchEvent(new FakeEvent("input"));
    sent = [];
    answers = [() => Response.json({ error: "bad_request", message: "Enter an email address.", field: "email" }, { status: 400 })];
    named(holder, "Save changes").click();
    await vi.waitFor(() => expect(sent).toEqual(["/account/email"]));
    await pause();
    expect(holder.querySelector(".field-error")?.textContent ?? email.getAttribute("aria-invalid")).toBeTruthy();
  });

  it("signs the browser out after its own sessions ended, also when another screen is open by then", async () => {
    Object.assign(session, { me: { id: "ben", role: "owner" } });
    const holder = await openBen();
    answers = [later()];
    named(holder, "Log out everywhere").click();
    await vi.waitFor(() => expect(settled).toHaveLength(1));
    router.router.opened += 1;
    settled[0]!();
    await vi.waitFor(() => expect(session.me).toBeNull());
  });

  it("leaves the screen opened since alone when a session in the list was over already", async () => {
    const screen = (await import("#admin/screens/account-security")).default;
    const other = { id: "s2", created_at: "2026-12-27T00:00:00.000Z", last_seen_at: "2026-12-27T00:00:00.000Z", user_agent: "", ip_prefix: "", place: "", method: "code", current: false };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") return later({ error: "not_found", message: "Over." }, 404)();
      return Response.json({ passkeys: [], sessions: [other], signIns: [], refused: [], events: [], entries: [] });
    }) as typeof fetch;
    try {
      const holder = screen.render(context) as FakeElement;
      await vi.waitFor(() => expect(named(holder, "Sign out")).toBeDefined());
      named(holder, "Sign out").click();
      await vi.waitFor(() => expect(settled).toHaveLength(1));
      router.router.opened += 1;
      addresses.length = 0;
      settled[0]!();
      await pause();
      expect(addresses).toEqual([]);
    } finally {
      globalThis.fetch = answering;
    }
  });
});

describe("typing in the editor while the entry is published or unpublished", () => {
  it("saves it after the step, with the version the step gave", async () => {
    const { Autosave } = await import("#admin/components/editor-autosave");
    const nothing = () => undefined;
    const saves: unknown[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      saves.push(JSON.parse(String(init?.body)));
      return Response.json({ version: 9, updatedAt: "" });
    }) as typeof fetch;
    try {
      const autosave = new Autosave({ entryId: "post", version: 4, collect: () => ({ title: "Later" }), onState: nothing, onSaved: nothing, onConflict: nothing, onError: nothing });
      let finish: () => void = nothing;
      const step = autosave.during(() => new Promise<{ version: number }>((resolve) => (finish = () => resolve({ version: 5 }))));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      autosave.changed();
      // Longer than the pause after which typing is saved.
      await vi.advanceTimersByTimeAsync(3000);
      vi.useRealTimers();
      const flushed = autosave.flush();
      expect(saves).toEqual([]);
      finish();
      await step;
      expect(autosave.unsaved).toBe(true);
      expect(await flushed).toBe(true);
      expect(saves).toEqual([{ title: "Later", version: 5 }]);
      expect(autosave.version).toBe(9);
    } finally {
      vi.useRealTimers();
      globalThis.fetch = answering;
    }
  });
});

describe("an editor that was left", () => {
  it("leaves the tab's title and the scroll position to the next screen when it was still loading again", async () => {
    const { EditorSession } = await import("#admin/components/editor-session");
    const page = (globalThis as unknown as { document: { title: string; removeEventListener?: () => void } }).document;
    let scrolls = 0;
    vi.stubGlobal("window", { scrollTo: () => (scrolls += 1) });
    // Only the parts the steps after a reload touch: a whole editor needs a real page.
    const editor = Object.assign(Object.create(EditorSession.prototype) as InstanceType<typeof EditorSession>, {
      entry: { id: "p1" }, fieldSizes: { disconnect: () => undefined }, publishClosed: () => undefined, autosave: { dispose: () => undefined, during: (step: (version: number) => Promise<unknown>) => step(1) }, prose: { destroy: () => undefined }, bar: { closeMenu: () => undefined }, titleField: { value: "Secret draft" },
    });
    try {
      page.title = "Posts · Kaku";
      answers = [() => Response.json({ entry: { id: "p1" } })];
      const again = editor.reload();
      editor.dispose();
      await again;
      (editor as unknown as { setMode: (mode: string) => void }).setMode("edit");
      expect([page.title, scrolls]).toEqual(["Posts · Kaku", 0]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends nothing typed during a publish once the changes were given up", async () => {
    const { Autosave } = await import("#admin/components/editor-autosave");
    const nothing = () => undefined;
    let saves = 0;
    globalThis.fetch = (async () => (saves++, Response.json({ version: 9, updatedAt: "" }))) as unknown as typeof fetch;
    try {
      const autosave = new Autosave({ entryId: "post", version: 4, collect: () => ({ title: "Given up" }), onState: nothing, onSaved: nothing, onConflict: nothing, onError: nothing });
      let finish: () => void = nothing;
      const step = autosave.during(() => new Promise<{ version: number }>((resolve) => (finish = () => resolve({ version: 5 }))));
      autosave.changed();
      autosave.dispose();
      finish();
      await step;
      expect(await autosave.flush()).toBe(false);
      expect(saves).toBe(0);
    } finally {
      globalThis.fetch = answering;
    }
  });
});

describe("the alt text of a file", () => {
  /** Changes the text as a person does; a box left as it was sends no input event. */
  const typeInto = (field: FakeElement, text: string) => {
    if (field.value === text) return;
    field.value = text;
    field.dispatchEvent(new FakeEvent("input"));
  };

  it("leaves a save to the media screen that is open when the list of one left before arrives", async () => {
    vi.stubGlobal("window", globalThis);
    const screen = (await import("#admin/screens/media")).default;
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const listing = (alt: string) => Response.json({
      media: [{ id: "m9", alt, url: "/media/a.jpg", folder: "library", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" }],
      total: 1, page: 1, pageSize: 50, folders: [], library: { files: 1, bytes: 10, missingAlt: 0 },
    });
    const lists: ((answer: Response) => void)[] = [];
    let finish: (() => void) | null = null;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ ok: true }))));
      return url.includes("/media/m9") ? Response.json({ usedIn: [] }) : new Promise<Response>((resolve) => lists.push(resolve));
    }) as typeof fetch;
    let open = 0;
    const show = () => {
      const turn = ++open;
      return screen.render({ params: {}, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => turn === open }) as FakeElement;
    };
    try {
      show();
      const holder = show();
      await vi.waitFor(() => expect(lists).toHaveLength(2));
      lists[1]!(listing("A"));
      await vi.waitFor(() => expect(holder.querySelector("textarea")).not.toBeNull());
      const field = holder.querySelector("textarea")!;
      typeInto(field, "B");
      field.dispatchEvent(new FakeEvent("blur"));
      await vi.waitFor(() => expect(finish).not.toBeNull());
      lists[0]!(listing("A"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      finish!();
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The open library draws the file again from its own list.
      holder.querySelector(".media-tile")!.click();
      expect(holder.querySelector("textarea")!.value).toBe("B");
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("keeps a list read again during a save in step, and marks text that failed as unsaved when it is shown again", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const row = () => ({ id: "m3", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" });
    const stored: string[] = [];
    let finish: (status: number) => void = () => undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      stored.push((JSON.parse(String(init.body)) as { alt: string }).alt);
      return new Promise<Response>((resolve) => (finish = (status) => resolve(Response.json({ ok: true }, { status }))));
    }) as typeof fetch;
    const openPanel = (item: object) => (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    const leave = (field: FakeElement, text: string) => {
      typeInto(field, text);
      field.dispatchEvent(new FakeEvent("blur"));
    };
    const isUnsent = (field: FakeElement) => (field as unknown as { dataset: Record<string, string> }).dataset.unsent !== undefined;
    try {
      leave(openPanel(row()), "B");
      const fresh = row();
      const again = openPanel(fresh);
      expect(isUnsent(again)).toBe(true);
      finish(200);
      await vi.waitFor(() => expect(fresh.alt).toBe("B"));
      expect(isUnsent(again)).toBe(false);
      leave(again, "A");
      finish(503);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const restored = openPanel(fresh);
      expect([restored.value, isUnsent(restored)]).toEqual(["A", true]);
      leave(restored, "A");
      await vi.waitFor(() => expect(stored).toHaveLength(3));
      finish(200);
      await vi.waitFor(() => expect(isUnsent(restored)).toBe(false));
      expect(stored).toEqual(["B", "A", "A"]);
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("does not send failed text again over someone else's newer text until it is edited", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const row = (alt: string) => ({ id: "m5", alt, url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" });
    const stored: string[] = [];
    let status = 503;
    let onServer = "A";
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      const { alt, was } = JSON.parse(String(init.body)) as { alt: string; was?: string[] };
      if (was && !was.includes(onServer)) return Response.json({ error: "conflict", message: "Changed." }, { status: 409 });
      stored.push(alt);
      return Response.json({ ok: true }, { status });
    }) as typeof fetch;
    const openPanel = (item: object) => (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    const leave = (field: FakeElement, text: string) => {
      typeInto(field, text);
      field.dispatchEvent(new FakeEvent("blur"));
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    try {
      leave(openPanel(row("A")), "Mine");
      await settle();
      status = 200;
      onServer = "Theirs";
      const again = openPanel(row("Theirs"));
      expect(again.value).toBe("Mine");
      leave(again, "Mine");
      await settle();
      expect(stored).toEqual(["Mine"]);
      leave(again, "Mine, edited");
      await settle();
      expect(stored).toEqual(["Mine", "Mine, edited"]);

      // The newer text can also arrive while the save that fails is still on its way.
      stored.length = 0;
      status = 503;
      leave(openPanel({ ...row("A"), id: "m6" }), "Mine");
      const early = openPanel({ ...row("Theirs"), id: "m6" });
      await settle();
      leave(early, "Mine");
      await settle();
      expect(stored).toEqual(["Mine"]);

      // The list may still hold the old text, so the server refuses the failed text when it goes out again.
      stored.length = 0;
      onServer = "A";
      const old = { ...row("A"), id: "m7" };
      leave(openPanel(old), "Mine");
      await settle();
      status = 200;
      onServer = "Theirs";
      const restored = openPanel(old);
      leave(restored, "Mine");
      await settle();
      expect(stored).toEqual(["Mine"]);
      leave(restored, "Mine, edited");
      await settle();
      expect(stored).toEqual(["Mine", "Mine, edited"]);
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("goes by the server, not by an older list, once a save whose answer was lost is followed by a failed one", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const item = { id: "m9", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    const requests: { alt: string; was?: string[] }[] = [];
    let status = 503;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      requests.push(JSON.parse(String(init.body)) as { alt: string; was?: string[] });
      return Response.json({ ok: true }, { status });
    }) as typeof fetch;
    const openPanel = () => (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    const isUnsent = (field: FakeElement) => (field as unknown as { dataset: Record<string, string> }).dataset.unsent !== undefined;
    const leave = async (field: FakeElement, text: string) => {
      typeInto(field, text);
      field.dispatchEvent(new FakeEvent("blur"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    try {
      // The server may hold B by now, while the list still says A.
      const field = openPanel();
      await leave(field, "B");
      await leave(field, "A");
      const again = openPanel();
      expect([again.value, isUnsent(again)]).toEqual(["A", true]);
      status = 200;
      await leave(again, "A");
      expect(requests.at(-1)).toEqual({ alt: "A", was: ["A", "B"] });
      expect(isUnsent(again)).toBe(false);

      // Trying one text again and again keeps the others the server may hold.
      status = 503;
      await leave(again, "B");
      for (let tries = 0; tries < 12; tries += 1) await leave(again, "C");
      expect(requests.at(-1)!.was).toEqual(["A", "B", "C"]);

      // A text sent again is as recent as the last time: K drops C, sent longest ago, not B.
      for (const text of "DEFGHIJBKK") await leave(again, text);
      expect(requests.at(-1)!.was).toEqual(["A", "D", "E", "F", "G", "H", "I", "J", "B", "K"]);

      // However often it fails, a retry names no more texts than the server takes, and always the first.
      status = 503;
      for (const text of "DEFGHIJKLM") await leave(again, text);
      await leave(again, "M");
      expect(requests.at(-1)!.was).toHaveLength(10);
      expect(requests.at(-1)!.was![0]).toBe("A");
      status = 200;
      await leave(again, "M");
      expect(item.alt).toBe("M");
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("forgets failed text once the session is over and the page is given up", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const item = { id: "m8", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    let puts = 0;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      puts += 1;
      return Response.json({ error: "down" }, { status: 503 });
    }) as typeof fetch;
    const openPanel = () => (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    try {
      const field = openPanel();
      typeInto(field, "Mine");
      field.dispatchEvent(new FakeEvent("blur"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(openPanel().value).toBe("Mine");
      // Not awaited: the sign-in screen never loads here, and the work goes with the page, before that.
      void router.leaveForSignIn("/login");
      // The field of the screen that went hands its text over as it goes.
      field.dispatchEvent(new FakeEvent("blur"));
      expect(puts).toBe(1);
      (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
      expect(openPanel().value).toBe("A");
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("stores the newest text last when the file is left and opened again during a save", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const item = { id: "m2", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    const stored: string[] = [];
    let finish: () => void = () => undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      stored.push((JSON.parse(String(init.body)) as { alt: string }).alt);
      return new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ ok: true }))));
    }) as typeof fetch;
    const openPanel = () => (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    const leave = (field: FakeElement, text: string) => {
      typeInto(field, text);
      field.dispatchEvent(new FakeEvent("blur"));
    };
    try {
      const first = openPanel();
      leave(first, "B");
      leave(first, "C");
      const again = openPanel();
      expect(again.value).toBe("C");
      leave(again, "D");
      finish();
      await vi.waitFor(() => expect(stored).toHaveLength(2));
      finish();
      await vi.waitFor(() => expect(item.alt).toBe("D"));
      expect(stored).toEqual(["B", "D"]);
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("stores what was typed while a save that then failed was on its way", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const item = { id: "m1", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    let fail: () => void = () => undefined;
    answers = [() => Response.json({ usedIn: [] }), () => new Promise((resolve) => (fail = () => resolve(Response.json({ error: "down" }, { status: 503 })))), () => Response.json({ ok: true })];
    const field = (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    for (const text of ["B", "C"]) {
      typeInto(field, text);
      field.dispatchEvent(new FakeEvent("blur"));
      await vi.waitFor(() => expect(sent).toHaveLength(2));
    }
    fail();
    await vi.waitFor(() => expect(item.alt).toBe("C"));
    vi.unstubAllGlobals();
  });

  it("counts as saved when only a space was typed at the end while the save was on its way", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    const { markEdited, typedOnThisScreen } = await import("#admin/idle");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    let finish: (() => void) | undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      return new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ ok: true }))));
    }) as typeof fetch;
    try {
      const item = { id: "m-space", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
      const field = (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
      // The idle watch sees the input first, on its way down to the field.
      const type = (text: string) => {
        markEdited(field);
        typeInto(field, text);
      };
      type("Boats");
      field.dispatchEvent(new FakeEvent("blur"));
      await vi.waitFor(() => expect(finish).toBeDefined());
      type("Boats ");
      expect(typedOnThisScreen()).toBe(true);
      finish!();
      await vi.waitFor(() => expect(typedOnThisScreen()).toBe(false));
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("stores the text put back while an earlier save was on its way", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const stored: string[] = [];
    const finish: (() => void)[] = [];
    const before = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      stored.push((JSON.parse(String(init.body)) as { alt: string }).alt);
      return new Promise<Response>((resolve) => finish.push(() => resolve(Response.json({ ok: true }))));
    }) as typeof fetch;
    try {
      const item = { id: "m1", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
      const field = (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
      const leave = (text: string) => {
        typeInto(field, text);
        field.dispatchEvent(new FakeEvent("blur"));
      };
      leave("B");
      await vi.waitFor(() => expect(finish).toHaveLength(1));
      leave("A");
      // It waits for the first save, so the two cannot reach the server the other way round.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stored).toEqual(["B"]);
      finish[0]!();
      await vi.waitFor(() => expect(finish).toHaveLength(2));
      finish[1]!();
      expect(stored).toEqual(["B", "A"]);
    } finally {
      globalThis.fetch = before;
      vi.unstubAllGlobals();
    }
  });

  it("keeps text typed just before the panel is drawn again, and never sends the older text over it", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const row = () => ({ id: "m10", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" });
    const stored: string[] = [];
    let finish: () => void = () => undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      stored.push((JSON.parse(String(init.body)) as { alt: string }).alt);
      return new Promise<Response>((resolve) => (finish = () => resolve(Response.json({ ok: true }))));
    }) as typeof fetch;
    const openPanel = (item: object) => (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
    const isUnsent = (field: FakeElement) => (field as unknown as { dataset: Record<string, string> }).dataset.unsent !== undefined;
    try {
      // Nothing is on its way yet.
      typeInto(openPanel(row()), "B");
      const second = openPanel(row());
      expect([second.value, isUnsent(second)]).toEqual(["B", true]);
      second.dispatchEvent(new FakeEvent("blur"));
      expect(stored).toEqual(["B"]);

      // B is on its way while C is typed, and is stored before the typing pauses.
      typeInto(second, "C");
      const item = row();
      const third = openPanel(item);
      expect(third.value).toBe("C");
      finish();
      await vi.waitFor(() => expect(item.alt).toBe("B"));
      expect(isUnsent(third)).toBe(true);
      await vi.waitFor(() => expect(stored).toEqual(["B", "C"]), { timeout: 2000 });
      finish();
      await vi.waitFor(() => expect(item.alt).toBe("C"));
      expect(isUnsent(third)).toBe(false);
      third.dispatchEvent(new FakeEvent("blur"));
      expect(stored).toEqual(["B", "C"]);
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });

  it("names all ten texts the server may hold when the first one is put back", async () => {
    vi.stubGlobal("window", globalThis);
    const { mediaDetail } = await import("#admin/components/media-detail");
    (session as unknown as { me: object }).me = { id: "asha", role: "owner" };
    const item = { id: "m11", alt: "A", url: "/media/a.jpg", folder: "2026", filename: "a.jpg", mime: "image/jpeg", variants: [], bytes: 10, width: 1, height: 1, uploaded_by: "asha" };
    let last: { alt: string; was?: string[] } = { alt: "" };
    let status = 503;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json({ usedIn: [] });
      last = JSON.parse(String(init.body)) as typeof last;
      return Response.json({ ok: true }, { status });
    }) as typeof fetch;
    try {
      const field = (mediaDetail(item, { moved: () => undefined }) as FakeElement).querySelector("textarea")!;
      const leave = async (text: string) => {
        typeInto(field, text);
        field.dispatchEvent(new FakeEvent("blur"));
        await new Promise((resolve) => setTimeout(resolve, 5));
      };
      for (const text of "BCDEFGHIJA") await leave(text);
      status = 200;
      await leave("A");
      expect(last).toEqual({ alt: "A", was: [..."ABCDEFGHIJ"] });
    } finally {
      globalThis.fetch = answering;
      vi.unstubAllGlobals();
    }
  });
});

describe("saving Settings › Security", () => {
  it("keeps a limit chosen while the save was on its way", async () => {
    const { securityTab } = await import("#admin/components/settings-security");
    const initial = { adminPath: "/ctrl", ownerEmailCodes: false, requirePasskeys: false, newDeviceEmail: false, sessionIdleMinutes: 15, sessionMaxHours: 24 };
    const tab = securityTab({ ...initial });
    const [idle, longest] = (tab.element as FakeElement).querySelectorAll("select");
    let store: (response: Response) => void = () => undefined;
    answers = [() => new Promise((resolve) => (store = resolve))];
    idle!.value = "30";
    const saving = tab.save(new FakeElement("button"));
    await vi.waitFor(() => expect(sent).toContain("/settings/security"));
    idle!.value = "60";
    // Another owner's change to the longest session comes back with this save.
    store(Response.json({ settings: { ...initial, sessionIdleMinutes: 30, sessionMaxHours: 72 } }));
    expect(await saving).toBe(true);
    expect([idle!.value, longest!.value]).toEqual(["60", "72"]);
  });

  it("brings the owners' codes back when the passkey rule is turned on during a save and off after it", async () => {
    const { securityTab } = await import("#admin/components/settings-security");
    const initial = { adminPath: "/ctrl", ownerEmailCodes: true, requirePasskeys: false, newDeviceEmail: false, sessionIdleMinutes: 15, sessionMaxHours: 24 };
    for (const storedCodes of [true, false]) {
      sent.length = 0;
      const tab = securityTab({ ...initial });
      const [idle] = (tab.element as FakeElement).querySelectorAll("select");
      const [, rule, codes] = (tab.element as FakeElement).querySelectorAll("input") as (FakeElement & { checked: boolean })[];
      const flip = (on: boolean) => {
        rule!.checked = on;
        rule!.dispatchEvent(new FakeEvent("change"));
      };
      let store: (response: Response) => void = () => undefined;
      answers = [() => new Promise((resolve) => (store = resolve))];
      idle!.value = "30";
      const saving = tab.save(new FakeElement("button"));
      await vi.waitFor(() => expect(sent).toContain("/settings/security"));
      flip(true);
      // The second time another owner has turned the codes off meanwhile.
      store(Response.json({ settings: { ...initial, sessionIdleMinutes: 30, ownerEmailCodes: storedCodes } }));
      expect(await saving).toBe(true);
      expect([rule!.checked, codes!.checked]).toEqual([true, false]);
      flip(false);
      expect(codes!.checked).toBe(storedCodes);
    }
  });

  it("compares a limit chosen during the save with the one the person saw, not with someone else's", async () => {
    const { securityTab } = await import("#admin/components/settings-security");
    const initial = { adminPath: "/ctrl", ownerEmailCodes: false, requirePasskeys: false, newDeviceEmail: false, sessionIdleMinutes: 15, sessionMaxHours: 24 };
    const bodies: { was: object }[] = [];
    let store: (response: Response) => void = () => undefined;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Promise.resolve(me("asha")());
      bodies.push(JSON.parse(String(init.body)) as { was: object });
      return new Promise<Response>((resolve) => (store = resolve));
    }) as typeof fetch;
    try {
      const tab = securityTab({ ...initial });
      const [idle, longest] = (tab.element as FakeElement).querySelectorAll("select");
      const answer = () => store(Response.json({ settings: { ...initial, sessionIdleMinutes: 30, sessionMaxHours: 72 } }));
      idle!.value = "30";
      const first = tab.save(new FakeElement("button"));
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      longest!.value = "12";
      answer();
      await first;
      const second = tab.save(new FakeElement("button"));
      await vi.waitFor(() => expect(bodies).toHaveLength(2));
      answer();
      await second;
      expect(bodies[1]!.was).toEqual({ sessionMaxHours: 24 });
    } finally {
      globalThis.fetch = answering;
    }
  });
});

describe("asking who is signed in while the cookie is being replaced", () => {
  it("gives up on an answer that hangs before the other tabs stop waiting for the lock", async () => {
    const limits: number[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => (limits.push(ms), timeout.call(AbortSignal, ms));
    try {
      await loadMe();
    } finally {
      AbortSignal.timeout = timeout;
    }
    expect(limits).toEqual([8000]);
  });

  it("waits for the new cookie to arrive", async () => {
    // One tab's confirmation and another tab's question share the browser's locks. Taken in turn here.
    let last: Promise<unknown> = Promise.resolve();
    const modes: string[] = [];
    const locks = { request: (_name: string, options: { mode: string }, run: () => Promise<unknown>) => (modes.push(options.mode), (last = last.then(run, run))) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
      let confirmed: (response: Response) => void = () => undefined;
      answers = [() => new Promise((resolve) => (confirmed = resolve))];
      const confirming = api.api.post("/me/reauth/code/verify", { code: "123456" });
      const asking = api.api.get("/me", { quiet: true });
      await new Promise((resolve) => setTimeout(resolve));
      expect(sent).toEqual(["/me/reauth/code/verify"]);
      confirmed(Response.json({ ok: true }));
      await Promise.all([confirming, asking]);
      expect(sent).toEqual(["/me/reauth/code/verify", "/me"]);
      expect(modes).toEqual(["exclusive", "shared"]);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("sends no log-out while another tab's confirmation hangs, as that one could sign the browser in again", async () => {
    const locks = { request: () => Promise.reject(new DOMException("The wait is over.", "TimeoutError")) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
      await expect(api.api.post("/auth/logout")).rejects.toThrow();
      expect(sent).toEqual([]);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });
});

describe("a form that needs a recent sign-in", () => {
  it("opens without a question for the server's whole ten minutes", async () => {
    const form = new FakeElement("form") as FakeElement & { inert?: boolean };
    answers = [me("asha", { signedInAgoMs: 9.9 * 60_000 })];
    await reauth.confirmBeforeEditing(form, "Changing this", "/settings");
    expect(form.inert).toBe(false);
    expect(body.querySelector("dialog")).toBeNull();
  });

  it("runs a refused step again, without a question, when another tab has confirmed meanwhile", async () => {
    answers = [me("asha", { signedInAgoMs: 1000 })];
    let tries = 0;
    const step = async () => {
      if ((tries += 1) === 1) throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
      return "saved";
    };
    expect(await reauth.withRecentSignIn(step)).toEqual({ value: "saved" });
    expect(tries).toBe(2);
    expect(body.querySelector("dialog")).toBeNull();
  });

  it("asks nothing when the person has left the screen by the time the second try is refused too", async () => {
    const { opened } = router.router;
    answers = [me("asha", { signedInAgoMs: 1000 })];
    let tries = 0;
    const step = async () => {
      if ((tries += 1) === 2) router.router.opened += 1;
      throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
    };
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    try {
      expect(await Promise.race([reauth.withRecentSignIn(step), new Promise((resolve) => setTimeout(() => resolve("asked"), 100))])).toBeNull();
      expect([tries, body.querySelector("dialog")]).toEqual([2, null]);
    } finally {
      router.router.opened = opened;
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("does not send a confirmation that was given up while it waited for another tab", async () => {
    const closed = new AbortController();
    let grant: () => void = () => undefined;
    const locks = { request: (_name: string, _options: object, run: () => Promise<unknown>) => new Promise<void>((resolve) => (grant = resolve)).then(run) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
      const confirming = api.api.post("/me/reauth/code/verify", { code: "123456" }, { unless: closed.signal });
      closed.abort();
      grant();
      await expect(confirming).rejects.toThrow();
      expect(sent).toEqual([]);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("stops waiting for another tab once it is given up, also in Safari before 17.4, which has no AbortSignal.any", async () => {
    const closed = new AbortController();
    const locks = { request: (_name: string, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
    try {
      const confirming = api.api.post("/me/reauth/code/verify", { code: "123456" }, { unless: closed.signal });
      closed.abort(new Error("closed"));
      await expect(confirming).rejects.toThrow("closed");
      expect(sent).toEqual([]);
    } finally {
      Object.defineProperty(AbortSignal, "any", any);
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("takes one way of confirming at a time, and forgets a passkey still waiting when the dialog closes", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    let options: (response: Response) => void = () => undefined;
    let prompts = 0;
    Object.defineProperty(navigator, "credentials", { value: { get: async () => ((prompts += 1), null) }, configurable: true });
    answers = [me("asha", { user: { id: "asha", passkeys: 1 }, signedInAgoMs: 60 * 60_000 }), () => new Promise((resolve) => (options = resolve))];
    try {
      const step = reauth.withRecentSignIn(async () => {
        throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
      });
      await vi.waitFor(() => expect(body.querySelectorAll("dialog").length).toBe(1));
      const named = (name: string) => body.querySelectorAll("button").find((one) => one.textContent === name)!;
      const [passkey, code] = [named("Use your passkey"), named("Email me a code")];
      passkey.click();
      expect([passkey.disabled, code.disabled]).toEqual([true, true]);
      await vi.waitFor(() => expect(sent).toContain("/auth/passkey/options"));
      named("Cancel").click();
      expect(await step).toBeNull();
      options(Response.json({ challenge: "AAAA" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(prompts).toBe(0);
      expect(sent).not.toContain("/auth/passkey/verify");
    } finally {
      Reflect.deleteProperty(navigator, "credentials");
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("says that the server cannot be reached when nobody answers after a passkey was accepted", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    const bytes = new ArrayBuffer(1);
    const passkey = { id: "key", response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null } };
    Object.defineProperty(navigator, "credentials", { value: { get: async () => passkey }, configurable: true });
    const offline = () => Promise.reject(new TypeError("Failed to fetch"));
    session.me = { id: "asha", passkeys: 1 } as unknown as { id: string };
    answers = [me("asha", { user: { id: "asha", passkeys: 1 }, signedInAgoMs: 60 * 60_000 }), () => Response.json({ challenge: "AAAA" }), () => Response.json({ ok: true }), offline];
    try {
      const step = reauth.withRecentSignIn(async () => {
        throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
      });
      await vi.waitFor(() => expect(body.querySelectorAll("dialog").length).toBe(1));
      const named = (name: string) => body.querySelectorAll("button").find((one) => one.textContent === name)!;
      named("Use your passkey").click();
      await vi.waitFor(() => expect(body.querySelector(".reauth-status")!.textContent).toBe("The server could not be reached. Try again."));
      named("Cancel").click();
      expect(await step).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, "credentials");
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("offers no emailed code to someone who may not use one, and asks once for two steps started together", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    const who = (extra: object) => me("asha", { user: { id: "asha", passkeys: 1 }, signedInAgoMs: 60 * 60_000, ...extra });
    const refused = async () => {
      throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
    };
    const names = () => body.querySelectorAll("dialog").map((dialog) => dialog.querySelectorAll("button").filter((one) => !one.closest("[hidden]")).map((one) => one.textContent).filter((name) => name === "Use your passkey" || name === "Email me a code"));
    try {
      answers = [who({ codesAllowed: false }), who({ codesAllowed: false })];
      const steps = [reauth.withRecentSignIn(refused), reauth.withRecentSignIn(refused)];
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(names()).toEqual([["Use your passkey"]]);
      body.querySelectorAll("button").find((one) => one.textContent === "Cancel")!.click();
      expect(await Promise.all(steps)).toEqual([null, null]);

      answers = [who({ codesAllowed: true })];
      const next = reauth.withRecentSignIn(refused);
      await vi.waitFor(() => expect(names()).toEqual([["Use your passkey", "Email me a code"]]));
      body.querySelectorAll("button").find((one) => one.textContent === "Cancel")!.click();
      expect(await next).toBeNull();
    } finally {
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("waits for a code already on its way when the dialog is opened again, as a second one would cancel it", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    const who = me("asha", { user: { id: "asha", passkeys: 0 }, signedInAgoMs: 60 * 60_000, codesAllowed: true });
    const refused = async () => {
      throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
    };
    const named = (name: string) => body.querySelectorAll("button").find((one) => one.textContent === name)!;
    let answer: (response: Response) => void = () => undefined;
    try {
      answers = [who, () => new Promise((resolve) => (answer = resolve)), who];
      const first = reauth.withRecentSignIn(refused);
      await vi.waitFor(() => expect(named("Email me a code")).toBeDefined());
      named("Email me a code").click();
      await vi.waitFor(() => expect(sent.filter((path) => path === "/me/reauth/code")).toHaveLength(1));
      named("Cancel").click();
      expect(await first).toBeNull();
      const second = reauth.withRecentSignIn(refused);
      await vi.waitFor(() => expect(named("Email me a code")).toBeDefined());
      named("Email me a code").click();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent.filter((path) => path === "/me/reauth/code")).toHaveLength(1);
      answer(Response.json({ sentTo: "a•••@site.example" }));
      await vi.waitFor(() => expect(body.textContent).toContain("We sent a 6-digit code to a•••@site.example."));
      named("Cancel").click();
      expect(await second).toBeNull();
    } finally {
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("says how long ago the last sign-in was, in hours from the first hour on", () => {
    const said = (minutes: number) => reauth.lastSignInText(minutes * 60_000);
    expect([42, 1, 60, 18 * 60].map(said)).toEqual(["42 minutes", "1 minute", "1 hour", "18 hours"].map((ago) => ` Your last one was ${ago} ago.`));
    expect(reauth.lastSignInText(null)).toBe("");
  });

  it("asks once more when another tab's confirmation replaced the cookie, instead of asking the person again", async () => {
    const form = new FakeElement("form") as FakeElement & { inert?: boolean };
    answers = [refusal, me("asha", { signedInAgoMs: 1000 })];
    await reauth.confirmBeforeEditing(form, "Changing this", "/settings");
    expect(form.inert).toBe(false);
    expect(body.querySelector("dialog")).toBeNull();
    expect(told).toEqual([]);
  });

  it("stays closed while nobody can say whether the session ended, and asks once it goes on", async () => {
    const unreachable = () => Response.json({ error: "down" }, { status: 503 });
    const form = new FakeElement("form") as FakeElement & { inert?: boolean };
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    answers = [refusal, refusal, unreachable];
    void reauth.confirmBeforeEditing(form, "Changing this", "/settings");
    await vi.waitFor(() => expect(body.querySelector("dialog")).not.toBeNull());
    expect(form.inert).toBe(true);
    body.querySelector("dialog")!.dispatchEvent(new FakeEvent("cancel"));
    Reflect.deleteProperty(FakeElement.prototype, "showModal");
    Reflect.deleteProperty(FakeElement.prototype, "close");

    const [ended, open] = [new FakeElement("form"), new FakeElement("form")] as (FakeElement & { inert?: boolean })[];
    const signedOut = api.apiConfig.onSignedOut;
    api.apiConfig.onSignedOut = () => void (session.me = null);
    try {
      answers = [refusal, refusal];
      await reauth.confirmBeforeEditing(ended, "Changing this", "/settings");
      // The person signs in again from another tab while it is still being decided whether this page stays.
      let decided: () => void = () => undefined;
      api.apiConfig.onSignedOut = () => new Promise<void>((resolve) => (decided = resolve));
      session.me = { id: "asha" };
      answers = [refusal, refusal];
      const confirming = reauth.confirmBeforeEditing(open, "Changing this", "/settings");
      await vi.waitFor(() => expect(sent.slice(-2)).toEqual(["/me", "/me"]));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(answers).toEqual([]);
      expect(open!.inert).toBe(true);
      answers = [me("asha"), me("asha", { signedInAgoMs: 1000 })];
      decided();
      await confirming;
    } finally {
      api.apiConfig.onSignedOut = signedOut;
    }
    expect([ended!.inert, open!.inert]).toEqual([true, false]);
  });

  it("keeps a form closed that nobody confirmed for, also once the person stays to copy other work", async () => {
    const { freeHolds } = await import("#admin/holds");
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    const form = new FakeElement("form") as FakeElement & { inert?: boolean };
    try {
      answers = [me("asha", { signedInAgoMs: 60 * 60_000 })];
      const asking = reauth.confirmBeforeEditing(form, "Changing this", "/settings");
      await vi.waitFor(() => expect(body.querySelector("dialog")).not.toBeNull());
      Object.assign(session, { me: null, keptToCopy: true });
      freeHolds();
      body.querySelector("dialog")!.dispatchEvent(new FakeEvent("cancel"));
      await asking;
      expect(form.inert).toBe(true);
    } finally {
      session.keptToCopy = false;
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("gives up a code request that is never answered, so another one can be made", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    const refused = async () => {
      throw new api.ApiError(403, { error: "recent_sign_in", message: "Sign in again." });
    };
    const named = (name: string) => body.querySelectorAll("button").find((one) => one.textContent === name)!;
    const outOfTime = new AbortController();
    const limits: number[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => (limits.push(ms), outOfTime.signal);
    try {
      answers = [me("asha", { user: { id: "asha", passkeys: 0 }, signedInAgoMs: 60 * 60_000, codesAllowed: true }), () => new Promise((_resolve, reject) => outOfTime.signal.addEventListener("abort", () => reject(outOfTime.signal.reason as Error)))];
      const asking = reauth.withRecentSignIn(refused);
      await vi.waitFor(() => expect(named("Email me a code")).toBeDefined());
      limits.length = 0;
      named("Email me a code").click();
      await vi.waitFor(() => expect(sent.filter((path) => path === "/me/reauth/code")).toHaveLength(1));
      expect(limits).toEqual([20_000]);
      outOfTime.abort();
      AbortSignal.timeout = timeout;
      await new Promise((resolve) => setTimeout(resolve, 20));
      answers = [() => Response.json({ sentTo: "a•••@site.example" })];
      named("Email me a code").click();
      await vi.waitFor(() => expect(body.textContent).toContain("We sent a 6-digit code to a•••@site.example."));
      named("Cancel").click();
      expect(await asking).toBeNull();
    } finally {
      AbortSignal.timeout = timeout;
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("gives up a colour choice that is never answered, as the next one waits for it", async () => {
    const { saveColours } = await import("#admin/components/colour-switch");
    const limits: number[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => (limits.push(ms), timeout.call(AbortSignal, ms));
    try {
      await saveColours("dark");
      expect([sent, limits]).toEqual([["/me"], [20_000]]);
    } finally {
      AbortSignal.timeout = timeout;
    }
  });

  it("goes nowhere when it is cancelled on a page kept for copying, as that would drop the kept work", async () => {
    Object.assign(FakeElement.prototype, { showModal: () => undefined, close: () => undefined });
    try {
      for (const isOver of [true, false]) {
        addresses.length = 0;
        session.me = { id: "asha" };
        answers = [me("asha", { signedInAgoMs: 3_600_000 })];
        const asking = reauth.confirmBeforeEditing(new FakeElement("form"), "Changing this", "/settings");
        await vi.waitFor(() => expect(body.querySelector("dialog")).not.toBeNull());
        if (isOver) Object.assign(session, { me: null, keptToCopy: true });
        body.querySelector("dialog")!.dispatchEvent(new FakeEvent("cancel"));
        await asking;
        expect(addresses).toEqual(isOver ? [] : ["/ctrl/settings"]);
        session.keptToCopy = false;
      }
    } finally {
      Reflect.deleteProperty(FakeElement.prototype, "showModal");
      Reflect.deleteProperty(FakeElement.prototype, "close");
    }
  });

  it("hands the page on when someone else has signed in by the time it was to stay", async () => {
    const signedOut = api.apiConfig.onSignedOut;
    api.apiConfig.onSignedOut = () => undefined;
    try {
      answers = [refusal, refusal, me("ben")];
      await reauth.confirmBeforeEditing(new FakeElement("form"), "Changing this", "/settings");
      expect(told).toEqual(["other"]);
    } finally {
      api.apiConfig.onSignedOut = signedOut;
    }
  });

  it("opens no question over a page whose session is over or belongs to someone else", async () => {
    const signedOut = api.apiConfig.onSignedOut;
    api.apiConfig.onSignedOut = () => void (told.push("signed-out"), (session.me = null));
    try {
      for (const [replies, outcome] of [[[refusal, refusal], "signed-out"], [[me("ben", { signedInAgoMs: 1000 }), me("ben")], "other"]] as const) {
        told.length = 0;
        session.me = { id: "asha" };
        answers = [...replies];
        await reauth.confirmBeforeEditing(new FakeElement("form"), "Changing this", "/settings");
        expect(told).toEqual([outcome]);
        expect(body.querySelector("dialog")).toBeNull();
      }
    } finally {
      api.apiConfig.onSignedOut = signedOut;
    }
  });
});
