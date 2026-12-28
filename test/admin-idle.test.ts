// The idle watch at work (admin/src/idle.ts): what counts as someone being there while the server
// cannot be asked, and what a page tells the server about whose it is.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

const MINUTE = 60_000;
installFakeDocument();
class FakeSelect extends FakeElement {}
Object.assign(globalThis, { Element: FakeElement, HTMLInputElement: FakeElement, HTMLSelectElement: FakeSelect });

type Answer = "offline" | "ended" | "open";
let answer: Answer = "open";
let clock = Date.now();
let requests: Headers[] = [];
let refused = 0;
let abandoned = 0;
let others = 0;
let release: (() => void) | null = null;
let hold = false;
const real = { now: Date.now, fetch: globalThis.fetch, setInterval: globalThis.setInterval };

let idle: typeof import("#admin/idle");
/** Whether a page counted as unattended before anyone had touched it. */
let wasAwayAtOpening = true;
let session: { me: unknown; signsOutAt: number; keptToCopy: boolean };
let api: typeof import("#admin/api");

beforeAll(async () => {
  Date.now = () => clock;
  globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
  globalThis.fetch = (async (_url: string, options: RequestInit) => {
    requests.push(new Headers(options.headers));
    if (hold)
      await new Promise<void>((resolve, reject) => {
        release = resolve;
        options.signal?.addEventListener("abort", () => reject(options.signal?.reason));
      });
    if (answer === "offline") throw new TypeError("offline");
    return answer === "ended" ? Response.json({ error: "unauthorized", message: "Sign in" }, { status: 401 }) : Response.json({ user: { id: "asha", passkeys }, codesAllowed, signsOutInMs: 15 * MINUTE });
  }) as typeof fetch;
  [idle, api] = await Promise.all([import("#admin/idle"), import("#admin/api")]);
  wasAwayAtOpening = idle.isAway();
  session = ((await import("#admin/session")) as unknown as { session: typeof session }).session;
  api.apiConfig.onSignedOut = () => void (refused += 1);
  api.apiConfig.onOtherPerson = () => void (others += 1);
  Object.assign((globalThis as unknown as { document: object }).document, { visibilityState: "visible" });
  idle.watchIdle(() => void (abandoned += 1));
});
afterAll(() => {
  Date.now = real.now;
  Object.assign(globalThis, { fetch: real.fetch, setInterval: real.setInterval });
});

const root = () => (globalThis as unknown as { document: { documentElement: { dispatchEvent: (event: FakeEvent) => void } } }).document.documentElement;
const event = async (type: string) => {
  root().dispatchEvent(new FakeEvent(type));
  await new Promise((resolve) => setTimeout(resolve));
};

let passkeys = 0;
let codesAllowed = true;

beforeEach(async () => {
  answer = "open";
  passkeys = 0;
  codesAllowed = true;
  // An answer, whatever it says, ends what an earlier test left open: the server being out of reach.
  await idle.whoNow();
  session.me = { id: "asha" };
  session.signsOutAt = clock + 15 * MINUTE;
  await event("keydown");
  clock += 20 * MINUTE;
  requests = [];
  refused = 0;
  abandoned = 0;
  others = 0;
  session.keptToCopy = false;
});

describe("how the person can confirm it's them", () => {
  it("is taken from every answer about them, as another tab may have changed it", async () => {
    const ways = session as unknown as { me: { passkeys?: number }; codesAllowed: boolean };
    const { pageOwner } = await import("#admin/api");
    pageOwner.id = "asha";
    passkeys = 1;
    codesAllowed = false;
    await idle.whoNow();
    expect([ways.me.passkeys, ways.codesAllowed]).toEqual([1, false]);
    passkeys = 0;
    codesAllowed = true;
    await event("keydown");
    expect([ways.me.passkeys, ways.codesAllowed]).toEqual([0, true]);
  });
});

describe("coming back after the time ran out", () => {
  it("counts the absence from the opening of the page, so the first typing on it is asked about", () => {
    expect(wasAwayAtOpening).toBe(false);
  });

  it("does not take whoever wakes the computer for the person who left", async () => {
    answer = "ended";
    await event("pointerdown");
    expect(refused).toBe(1);
    expect(idle.isAway()).toBe(true);
  });

  it("counts typing as presence while the server cannot be reached, so that work is asked about", async () => {
    answer = "offline";
    await event("keydown");
    expect(idle.isAway()).toBe(true);
    await event("input");
    expect(idle.isAway()).toBe(false);
    expect(idle.typedOnThisScreen()).toBe(true);
    const sent = requests.length;
    for (let key = 0; key < 10; key += 1) await event("input");
    expect(requests.length).toBe(sent);
    clock += 40_000;
    answer = "ended";
    await event("input");
    expect(refused).toBe(1);
    expect(idle.isAway()).toBe(false);
  });

  it("counts typing that went on while the first question was still out", async () => {
    answer = "offline";
    hold = true;
    await event("input");
    clock += 5000;
    await event("input");
    hold = false;
    expect(idle.isAway()).toBe(true);
    release?.();
    await new Promise((resolve) => setTimeout(resolve));
    expect(idle.isAway()).toBe(false);
  });

  it("counts a note typed while the server says the session was kept open elsewhere", async () => {
    hold = true;
    await event("input");
    clock += 2000;
    await event("input");
    hold = false;
    release?.();
    await new Promise((resolve) => setTimeout(resolve));
    expect(idle.isAway()).toBe(false);
  });

  it("counts whoever types while another tab replaces the session cookie", async () => {
    answer = "ended";
    api.pageOwner.id = "asha";
    await event("input");
    expect(idle.isAway()).toBe(true);
    answer = "open";
    expect(await idle.whoNow()).toBe("same");
    expect(idle.isAway()).toBe(false);
    api.pageOwner.id = null;
  });

  it("counts typing when the question after a refusal goes unanswered, so that work is asked about", async () => {
    answer = "ended";
    await event("input");
    expect(idle.isAway()).toBe(true);
    answer = "offline";
    expect(await idle.whoNow()).toBe("unknown");
    expect(idle.isAway()).toBe(false);
  });

  it("does not count a click when that question goes unanswered", async () => {
    answer = "ended";
    await event("pointerdown");
    answer = "offline";
    expect(await idle.whoNow()).toBe("unknown");
    expect(idle.isAway()).toBe(true);
  });

  it("leaves a page kept for copying when someone else signs in on the browser", async () => {
    await event("pointerdown");
    session.me = null;
    session.keptToCopy = true;
    api.pageOwner.id = "asha";
    await event("visibilitychange");
    expect(others).toBe(0);
    api.pageOwner.id = "ben";
    await event("visibilitychange");
    expect(others).toBe(1);
    // The sign-in screen belongs to nobody, so it is left alone.
    session.keptToCopy = false;
    await event("visibilitychange");
    expect(others).toBe(1);
    api.pageOwner.id = null;
  });

  it("counts what someone does inside a theme preview's frame, also where only its scrolling can be seen", async () => {
    let tick: () => void = () => undefined;
    let stopped = 0;
    const [set, clear] = [globalThis.setInterval, globalThis.clearInterval];
    globalThis.setInterval = ((run: () => void) => ((tick = run), 7)) as unknown as typeof setInterval;
    globalThis.clearInterval = ((timer: number) => void (stopped = timer)) as unknown as typeof clearInterval;
    try {
      const inside = new FakeElement("html");
      const frame = Object.assign(new FakeElement("iframe"), { contentDocument: inside, contentWindow: { scrollY: 0 } });
      const stop = idle.watchFrame(frame);
      const settle = () => new Promise((resolve) => setTimeout(resolve));
      for (const act of [() => frame.dispatchEvent(new FakeEvent("load")), () => inside.dispatchEvent(new FakeEvent("wheel")), () => ((frame.contentWindow.scrollY += 200), tick())]) {
        clock += 6 * MINUTE;
        expect(idle.isAway()).toBe(true);
        act();
        await settle();
        expect(idle.isAway()).toBe(false);
      }
      // A page nobody scrolls is nobody's.
      clock += 6 * MINUTE;
      tick();
      await settle();
      expect(idle.isAway()).toBe(true);
      // A search typed on the previewed site is not work of the admin's.
      const work = idle.workSoFar();
      inside.dispatchEvent(new FakeEvent("input"));
      await settle();
      expect(idle.workSoFar()).toBe(work);
      stop();
      expect(stopped).toBe(7);
    } finally {
      Object.assign(globalThis, { setInterval: set, clearInterval: clear });
    }
  });

  it("clears a page kept for copying at the first input after its time", async () => {
    session.me = null;
    session.keptToCopy = true;
    await event("pointerdown");
    expect(abandoned).toBe(1);
    await event("pointerdown");
    expect(abandoned).toBe(1);
  });

  it("leaves a page nobody was signed in on, such as the not-found page, alone", async () => {
    session.me = null;
    await event("pointerdown");
    clock += 20 * MINUTE;
    await event("visibilitychange");
    expect(abandoned).toBe(0);
  });

  it("does not trust the time it knows, as an owner may have shortened the limit meanwhile", async () => {
    session.signsOutAt = clock + 40 * MINUTE;
    answer = "ended";
    await event("pointerdown");
    expect(refused).toBe(1);
    expect(idle.isAway()).toBe(true);
  });

  it("reports whoever comes back at once, as the limit may be seconds away", async () => {
    await event("pointerdown");
    expect(requests.map((headers) => headers.has("X-Kaku-Background"))).toEqual([false]);
    expect(idle.isAway()).toBe(false);
  });

  it("reports them too when they come back while the page is already asking", async () => {
    hold = true;
    await event("visibilitychange");
    await event("pointerdown");
    hold = false;
    release?.();
    await new Promise((resolve) => setTimeout(resolve));
    expect(requests.map((headers) => headers.has("X-Kaku-Background"))).toEqual([true, false]);
  });

  it("reports what someone did while a slow answer was on its way", async () => {
    await event("keydown");
    clock += 61_000;
    const { lastActivity } = api;
    hold = true;
    const sentAt = clock;
    const slow = api.api.get("/posts");
    const finishSlow = release!;
    clock += 5000;
    const quick = api.api.get("/pages");
    release!();
    await quick;
    expect(lastActivity.reportedAt).toBe(sentAt + 5000);
    clock += 45_000;
    hold = false;
    finishSlow();
    await slow;
    // The answers came back in the other order, which takes nothing back.
    expect(lastActivity.reportedAt).toBe(sentAt + 5000);
    clock += 20_000;
    requests = [];
    await event("keydown");
    expect(requests.map((headers) => headers.has("X-Kaku-Background"))).toEqual([false]);
  });

  it("does not count a click while the server cannot be reached", async () => {
    answer = "offline";
    await event("pointerdown");
    await event("pointerdown");
    expect(idle.isAway()).toBe(true);
    expect(requests.length).toBe(1);
  });
});

describe("a question that hangs", () => {
  it("fails after a while, so the next one goes out", async () => {
    const timeouts: AbortController[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = () => {
      const controller = new AbortController();
      timeouts.push(controller);
      return controller.signal;
    };
    try {
      hold = true;
      await event("pointerdown");
      clock += MINUTE;
      await event("pointerdown");
      expect(requests.length).toBe(1);
      timeouts[0]?.abort(new DOMException("Out of time.", "TimeoutError"));
      await new Promise((resolve) => setTimeout(resolve));
      hold = false;
      await event("pointerdown");
      expect(requests.length).toBeGreaterThan(1);
      expect(idle.isAway()).toBe(false);
    } finally {
      hold = false;
      AbortSignal.timeout = timeout;
    }
  });
});

describe("what counts as unsaved work", () => {
  // The fake document has no bubbling, so the event goes to the root with its field named.
  const typeIn = (autocomplete: string) => root().dispatchEvent(new FakeEvent("input", { target: Object.assign(new FakeElement("input"), { autocomplete }) }));

  it("leaves out a code from an email, and work that has been saved", () => {
    idle.markSaved();
    typeIn("one-time-code");
    expect(idle.typedOnThisScreen()).toBe(false);
    typeIn("off");
    expect(idle.typedOnThisScreen()).toBe(true);
    idle.markSaved();
    expect(idle.typedOnThisScreen()).toBe(false);
  });

  it("leaves out a select that only changes what a list shows", () => {
    const choose = (dataset: Record<string, string>) => {
      const select = new FakeSelect("select");
      Object.assign(select.dataset, dataset);
      root().dispatchEvent(new FakeEvent("input", { target: select }));
    };
    idle.markSaved();
    choose({ viewOnly: "" });
    expect(idle.typedOnThisScreen()).toBe(false);
    choose({});
    expect(idle.typedOnThisScreen()).toBe(true);
  });

  it("leaves out the address looked up in Erase a person's data", async () => {
    const { eraseSection } = await import("#admin/components/messages-erase");
    const input = (eraseSection(() => undefined) as FakeElement).querySelector("input")!;
    idle.markSaved();
    root().dispatchEvent(new FakeEvent("input", { target: input }));
    expect(idle.typedOnThisScreen()).toBe(false);
    delete (input as unknown as { dataset: Record<string, string> }).dataset.viewOnly;
    root().dispatchEvent(new FakeEvent("input", { target: input }));
    expect(idle.typedOnThisScreen()).toBe(true);
    idle.markSaved();
  });

  it("counts a question not yet sent on a screen that knows only its own work", async () => {
    const { router } = await import("#admin/router");
    const field = new FakeElement("textarea");
    const page = (globalThis as unknown as { document: Record<string, unknown> }).document;
    const before = { current: router.current, querySelector: page.querySelector, querySelectorAll: page.querySelectorAll };
    router.current = { render: () => field, leaveWarning: () => null } as unknown as typeof router.current;
    Object.assign(page, { querySelector: () => null, querySelectorAll: (selector: string) => (selector === "[data-unsent]" ? [field] : []) });
    try {
      typeIn("off");
      expect(idle.typedUnwarned()).toBe(false);
      field.value = "Write an opening about the sea";
      expect(idle.typedUnwarned()).toBe(true);
      field.value = "";
      // What is out of the page meanwhile, the screen reports itself.
      Object.assign(router.current!, { holdsUnsent: () => true });
      idle.markSaved();
      expect(idle.typedUnwarned()).toBe(true);
      Object.assign(router.current!, { holdsUnsent: () => false });
      field.value = "left in a closed form";
      field.hidden = true;
      expect(idle.typedUnwarned()).toBe(false);
      // A saved title is no work because a dialog is open over it; what was typed in the dialog is.
      const [title, reply, dialog] = [new FakeElement("textarea"), new FakeElement("textarea"), new FakeElement("dialog")];
      dialog.setAttribute("open", "");
      dialog.append(reply);
      root().dispatchEvent(new FakeEvent("input", { target: title }));
      expect(idle.typedUnwarned()).toBe(false);
      root().dispatchEvent(new FakeEvent("input", { target: reply }));
      expect(idle.typedUnwarned()).toBe(true);
    } finally {
      router.current = before.current;
      Object.assign(page, { querySelector: before.querySelector, querySelectorAll: before.querySelectorAll });
    }
  });

  it("forgets a field that has left the page, such as a reply that was sent", () => {
    const [reply, other] = [new FakeElement("textarea"), new FakeElement("textarea")];
    idle.markSaved();
    for (const field of [reply, other]) root().dispatchEvent(new FakeEvent("input", { target: field }));
    reply.isConnected = false;
    expect(idle.typedOnThisScreen()).toBe(true);
    other.isConnected = false;
    expect(idle.typedOnThisScreen()).toBe(false);
  });

  it("leaves out a switch that saves as it changes", () => {
    const field = new FakeElement("input");
    field.dataset.savesAtOnce = "";
    idle.markSaved();
    root().dispatchEvent(new FakeEvent("input", { target: field }));
    expect(idle.typedOnThisScreen()).toBe(false);
  });

  it("forgets one field whose text was given up, and nothing else", () => {
    idle.markSaved();
    const [link, reply] = [new FakeElement("input"), new FakeElement("textarea")];
    for (const field of [link, reply]) root().dispatchEvent(new FakeEvent("input", { target: Object.assign(field, { isConnected: true }) }));
    idle.forgetField(link);
    expect(idle.typedOnThisScreen()).toBe(true);
    idle.forgetField(reply);
    expect(idle.typedOnThisScreen()).toBe(false);
  });

  it("leaves out a file picked, which is read at once", () => {
    idle.markSaved();
    const picker = Object.assign(new FakeElement("input"), { type: "file" });
    root().dispatchEvent(new FakeEvent("input", { target: picker }));
    expect(idle.typedOnThisScreen()).toBe(false);
  });

  it("keeps what was typed after a save began", () => {
    typeIn("off");
    const saved = idle.workSoFar();
    typeIn("off");
    idle.markSaved(saved);
    expect(idle.typedOnThisScreen()).toBe(true);
    idle.markSaved(idle.workSoFar());
    expect(idle.typedOnThisScreen()).toBe(false);
  });

  it("notices a paste or a toolbar change in the post editor, which fires no input event", async () => {
    const { Autosave } = await import("#admin/components/editor-autosave");
    const nothing = () => undefined;
    const autosave = new Autosave({ entryId: "post", version: 1, collect: () => ({}), onState: nothing, onSaved: nothing, onConflict: nothing, onError: nothing });
    autosave.changed();
    expect(idle.lastEditAt()).toBe(clock);
    autosave.dispose();
  });

  it("notices a choice made with a button on the Appearance tabs", async () => {
    const { AppearanceStore } = await import("#admin/components/appearance-state");
    clock += MINUTE;
    AppearanceStore.prototype.changed.call({ tellListeners: () => undefined });
    expect(idle.lastEditAt()).toBe(clock);
  });
});

describe("what a page says about itself", () => {
  it("names the person it belongs to on every request", async () => {
    api.pageOwner.id = "asha";
    await event("pointerdown");
    expect(requests.at(-1)?.get("X-Kaku-Person")).toBe("asha");
    api.pageOwner.id = null;
  });
});
