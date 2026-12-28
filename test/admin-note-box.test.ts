// The quick box on the Notes screen (admin/src/components/note-box.ts) while a save is on its way. The text
// editor needs a browser, so a plain stand-in holds the text here.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

const { body } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: () => body, querySelectorAll: () => [], activeElement: null });
Object.assign(globalThis, { HTMLElement: FakeElement, window: globalThis });
const page = (globalThis as unknown as { document: { createElement: (tag: string) => FakeElement } }).document;

const writing = { text: "", element: new FakeElement("div") as FakeElement & { inert?: boolean } };
vi.mock("../admin/src/components/note-editor", () => ({
  createNoteEditor: () => ({
    element: writing.element,
    body: () => writing.text,
    length: () => writing.text.length,
    isEmpty: () => writing.text === "",
    problem: () => null,
    load: (text: string) => (writing.text = text),
    focus: () => undefined,
  }),
}));

let sent: string[] = [];
let settle: ((response: Response) => void)[] = [];
const named = (root: FakeElement, name: string) => root.querySelectorAll("button").find((one) => one.textContent === name)!;

async function openBox() {
  const { noteBox } = await import("#admin/components/note-box");
  const box = noteBox({ onChanged: () => undefined });
  writing.text = "The first line";
  return { box, element: box.element as FakeElement };
}

beforeEach(() => {
  sent = [];
  settle = [];
  writing.text = "";
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${url.replace(/^.*\/api/, "")}`;
    // Tags, the site's zone and the rail's counts are not what is tested.
    if (!request.includes("/entries")) return Response.json({ tags: [], terms: [], counts: {}, content: {} });
    sent.push(request);
    return new Promise<Response>((resolve) => settle.push(resolve));
  }) as typeof fetch;
});

describe("the list of notes", () => {
  it("opens no note while it is deleted, and deletes none while it is opened", async () => {
    Object.assign(globalThis, { location: { pathname: "/ctrl/notes", search: "", origin: "https://site.example" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined } });
    const made = page.createElement;
    page.createElement = (tag) => {
      const element = made.call(page, tag);
      return tag === "dialog" ? Object.assign(element, { showModal: () => undefined, close: () => undefined }) : element;
    };
    const note = { id: "n1", label: "Harbour", type: "note", status: "draft", public_path: "/notes/1", pinned: 0, tags: [], updated_at: "2026-12-27T00:00:00.000Z", published_at: null, scheduled_for: null };
    const { session } = await import("#admin/session");
    session.me = { role: "owner" };
    Object.assign(FakeElement.prototype, { scrollIntoView: () => undefined });
    const screen = (await import("#admin/screens/notes")).default.render({ params: {}, query: new URLSearchParams(), onLeave: () => undefined, isCurrent: () => true }) as FakeElement;
    try {
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      settle[0]!(Response.json({ entries: [note], counts: { draft: 1 }, total: 1 }));
      await vi.waitFor(() => expect(named(screen, "Delete")).toBeDefined());
      const [title, edit] = screen.querySelectorAll("a").filter((one) => one.getAttribute("href")?.includes("edit=n1"));
      const press = (link: FakeElement) => link.dispatchEvent(Object.assign(new FakeEvent("click"), { button: 0 }));
      const cells = [title!.closest("th"), edit!.closest("td")] as (FakeElement & { inert?: boolean })[];
      Object.assign(page, { querySelectorAll: () => cells });
      press(edit!);
      await vi.waitFor(() => expect(sent.at(-1)).toBe("GET /entries/n1"));
      expect(cells.map((cell) => cell.inert)).toEqual([true, true]);
      named(screen, "Delete").click();
      expect(named(body, "Delete")).toBeUndefined();
      settle[1]!(Response.json({ entry: { id: "n1", version: 1, status: "draft", pinned: 0, published_at: null, scheduled_for: null, body_json: "Text" }, tags: [] }));
      await vi.waitFor(() => expect(writing.text).toBe("Text"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      named(screen, "Delete").click();
      named(body, "Delete").click();
      // The list says draft, but the note has gone live since: it comes off the site first.
      await vi.waitFor(() => expect(sent).toHaveLength(3));
      settle[2]!(Response.json({ entry: { version: 4, status: "published" } }));
      // The first question did not say so, so it is asked again.
      await vi.waitFor(() => expect(body.textContent).toContain("The note comes off the site and goes to the bin."));
      expect(sent).toHaveLength(3);
      named(body, "Delete").click();
      await vi.waitFor(() => expect(sent.at(-1)).toBe("POST /entries/n1/unpublish"));
      settle[3]!(Response.json({ version: 5 }));
      await vi.waitFor(() => expect(sent.at(-1)).toBe("DELETE /entries/n1"));
      press(title!);
      press(edit!);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toHaveLength(5);
      settle[4]!(Response.json({ ok: true }));
      // The list is read again, and is not left on its way for the next test.
      await vi.waitFor(() => expect(sent).toHaveLength(6));
      settle[5]!(Response.json({ entries: [], counts: {}, total: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      session.me = null;
      Object.assign(page, { querySelectorAll: () => [] });
      Reflect.deleteProperty(FakeElement.prototype, "scrollIntoView");
      page.createElement = made;
    }
  });
});

describe("a note opened while another is on its way", () => {
  it("ends the wait for the first one, which may never be read", async () => {
    Object.assign(FakeElement.prototype, { scrollIntoView: () => undefined });
    try {
      const { box } = await openBox();
      const first = box.edit("n1");
      const second = box.edit("n2");
      await first;
      await vi.waitFor(() => expect(sent).toContain("GET /entries/n2"));
      settle[sent.indexOf("GET /entries/n2")]!(Response.json({ entry: { id: "n2", version: 1, status: "draft", pinned: 0, published_at: null, scheduled_for: null, body_json: "Second" }, tags: [] }));
      await second;
      expect(writing.text).toBe("Second");
    } finally {
      Reflect.deleteProperty(FakeElement.prototype, "scrollIntoView");
    }
  });
});

describe("a note opened from a link", () => {
  it("cannot be deleted from the list while it is on its way", async () => {
    Object.assign(globalThis, { location: { pathname: "/ctrl/notes", search: "?edit=n2", origin: "https://site.example" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined } });
    const note = { id: "n2", label: "Harbour", type: "note", status: "draft", public_path: "/notes/2", pinned: 0, tags: [], updated_at: "2026-12-27T00:00:00.000Z", published_at: null, scheduled_for: null };
    const { session } = await import("#admin/session");
    session.me = { role: "owner" };
    Object.assign(FakeElement.prototype, { scrollIntoView: () => undefined });
    try {
      const screen = (await import("#admin/screens/notes")).default.render({ params: {}, query: new URLSearchParams("edit=n2"), onLeave: () => undefined, isCurrent: () => true }) as FakeElement;
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      const opening = sent.indexOf("GET /entries/n2");
      settle[1 - opening]!(Response.json({ entries: [note], counts: { draft: 1 }, total: 1 }));
      await vi.waitFor(() => expect(named(screen, "Delete")).toBeDefined());
      const cell = named(screen, "Delete").closest("td") as FakeElement & { inert?: boolean };
      expect(cell.inert).toBe(true);
      settle[opening]!(Response.json({ entry: { id: "n2", version: 1, status: "draft", pinned: 0, published_at: null, scheduled_for: null, body_json: "Text" }, tags: [] }));
      await vi.waitFor(() => expect(cell.inert).toBe(false));
      expect(writing.text).toBe("Text");
    } finally {
      session.me = null;
      Reflect.deleteProperty(FakeElement.prototype, "scrollIntoView");
    }
  });
});

describe("the date of a note that waits", () => {
  it("takes no input until the note's own date is in, which would replace what was typed", async () => {
    Object.assign(FakeElement.prototype, { scrollIntoView: () => undefined });
    const { box, element } = await openBox();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const fetched = globalThis.fetch;
    let zoneIs: (response: Response) => void = () => undefined;
    globalThis.fetch = ((url: string, init?: RequestInit) => (url.endsWith("/me") ? new Promise<Response>((resolve) => (zoneIs = resolve)) : fetched(url, init))) as typeof fetch;
    const opened = box.edit("n1");
    await vi.waitFor(() => expect(settle).toHaveLength(1));
    settle[0]!(Response.json({ entry: { id: "n1", version: 4, status: "published", pinned: 0, published_at: "2026-12-20T09:00:00.000Z", scheduled_for: later, body_json: "Text" }, tags: [] }));
    await opened;
    const inputs = () => element.querySelectorAll("input").filter((one) => ["date", "time"].includes(one.getAttribute("type") ?? ""));
    expect(inputs().map((one) => one.disabled)).toEqual([true, true]);
    zoneIs(Response.json({ siteTimeZone: "UTC" }));
    await vi.waitFor(() => expect(inputs().map((one) => one.disabled)).toEqual([false, false]));
    expect(inputs().map((one) => one.value)).toEqual([later.slice(0, 10), later.slice(11, 16)]);
  });
});

describe("the note box during a save", () => {
  it("shows the time that changes to a live note wait for, and schedules them again", async () => {
    Object.assign(FakeElement.prototype, { scrollIntoView: () => undefined });
    const { box, element } = await openBox();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const opened = box.edit("n1");
    await vi.waitFor(() => expect(settle).toHaveLength(1));
    settle[0]!(Response.json({ entry: { id: "n1", version: 4, status: "published", pinned: 0, published_at: "2026-12-20T09:00:00.000Z", scheduled_for: later, body_json: "Text" }, tags: [] }));
    await opened;
    const fetched = globalThis.fetch;
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      if (url.endsWith("/publish")) bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return fetched(url, init);
    }) as typeof fetch;
    await vi.waitFor(() => expect(named(element, "Publish changes").disabled).toBe(false));
    expect(named(element, "Clear")).toBeDefined();
    named(element, "Publish changes").click();
    await vi.waitFor(() => expect(settle).toHaveLength(2));
    settle[1]!(Response.json({ version: 5 }));
    await vi.waitFor(() => expect(settle).toHaveLength(3));
    settle[2]!(Response.json({ entry: { id: "n1", version: 5, status: "published", published_at: "2026-12-20T09:00:00.000Z", scheduled_for: later }, tags: [] }));
    await vi.waitFor(() => expect(settle).toHaveLength(4));
    settle[3]!(Response.json({ version: 6, status: "published", scheduledFor: later }));
    // Inputs hold minutes.
    expect(bodies).toEqual([{ version: 5, scheduledFor: `${later.slice(0, 16)}:00.000Z` }]);
    await vi.waitFor(() => expect(named(element, "Publish now")).toBeDefined());
  });

  it("keeps a live note's date, and schedules its changes, when its time came while it was open", async () => {
    Object.assign(FakeElement.prototype, { scrollIntoView: () => undefined });
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const note = (status: string, scheduledFor: string | null, publishedAt: string | null = "2026-12-20T09:00:00.000Z") => ({ entry: { id: "n1", version: 4, status, pinned: 0, published_at: publishedAt, scheduled_for: scheduledFor, body_json: "Text" }, tags: [] });
    /** What Publish sends for a note opened as `opened`; the server gives `now` when it is read again. */
    const sentFor = async (opened: object, name: string, now: object) => {
      const { box, element } = await openBox();
      const bodies: Record<string, unknown>[] = [];
      let reads = 0;
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        if (!url.includes("/entries")) return Response.json({ tags: [], terms: [], counts: {}, content: {} });
        if (url.endsWith("/publish")) bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json((init?.method ?? "GET") !== "GET" ? { version: 5, scheduledFor: null } : reads++ ? now : opened);
      }) as typeof fetch;
      await box.edit("n1");
      await vi.waitFor(() => expect(named(element, name).disabled).toBe(false));
      named(element, name).click();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      return bodies[0];
    };
    expect(await sentFor(note("published", minuteAgo), "Publish changes", note("published", null))).toEqual({ version: 5 });
    expect(await sentFor(note("scheduled", later), "Publish", note("published", null))).toEqual({ version: 5, scheduledFor: `${later.slice(0, 16)}:00.000Z` });
    expect(await sentFor(note("scheduled", later), "Publish", note("scheduled", later))).toEqual({ version: 5, publishedAt: `${later.slice(0, 16)}:00.000Z` });
    // Make live took it off the site, or put it back, and its version stayed the same.
    expect(await sentFor(note("published", later), "Publish changes", note("draft", null))).toEqual({ version: 5, publishedAt: `${later.slice(0, 16)}:00.000Z` });
    expect(await sentFor(note("published", minuteAgo), "Publish changes", note("draft", null))).toEqual({ version: 5 });
    expect(await sentFor(note("scheduled", minuteAgo), "Publish", note("published", null))).toEqual({ version: 5 });
    // One that waits to go up again, or that was never live, gets the date it waited for.
    expect(await sentFor(note("scheduled", minuteAgo), "Publish", note("scheduled", minuteAgo))).toEqual({ version: 5, publishedAt: `${minuteAgo.slice(0, 16)}:00.000Z` });
    expect(await sentFor(note("scheduled", minuteAgo, null), "Publish", note("scheduled", minuteAgo, null))).toEqual({ version: 5, publishedAt: `${minuteAgo.slice(0, 16)}:00.000Z` });
  });

  it("makes a new note once, and takes no input until it is stored", async () => {
    const { element } = await openBox();
    named(element, "Save draft").click();
    await vi.waitFor(() => expect(sent).toEqual(["POST /entries"]));
    expect(writing.element.inert).toBe(true);
    named(element, "Publish now").click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toEqual(["POST /entries"]);
    settle[0]!(Response.json({ id: "n1" }));
    await vi.waitFor(() => expect(sent).toEqual(["POST /entries", "PUT /entries/n1"]));
    settle[1]!(Response.json({ version: 2 }));
    await vi.waitFor(() => expect(writing.element.inert).toBe(false));
    expect(writing.text).toBe("");
  });

  it("opens another note only after the save, and not over a note that was not stored", async () => {
    const { box, element } = await openBox();
    named(element, "Save draft").click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const opening = box.edit("n2");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toEqual(["POST /entries"]);
    settle[0]!(Response.json({ error: "down" }, { status: 503 }));
    await opening;
    expect(sent).toEqual(["POST /entries"]);
    expect(writing.text).toBe("The first line");
  });

  it("keeps what is written on a page kept for copying when a note asked for before arrives", async () => {
    const { session } = await import("#admin/session");
    const { box } = await openBox();
    void box.edit("n9");
    await vi.waitFor(() => expect(sent).toEqual(["GET /entries/n9"]));
    session.keptToCopy = true;
    try {
      writing.text = "Written since";
      settle[0]!(Response.json({ entry: { id: "n9", version: 1, status: "draft", pinned: 0, published_at: null, scheduled_for: null, body_json: "The other note" }, tags: [] }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(writing.text).toBe("Written since");
    } finally {
      session.keptToCopy = false;
    }
  });

  it("takes input again once the last note asked for is in, also when an earlier one is not answered", async () => {
    const { box, element } = await openBox();
    Object.assign(element, { scrollIntoView: () => undefined });
    void box.edit("n1");
    const second = box.edit("n2");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    settle[1]!(Response.json({ entry: { id: "n2", version: 1, status: "draft", pinned: 0, published_at: null, scheduled_for: null, body_json: "Note n2" }, tags: [] }));
    await second;
    expect([writing.text, (element as FakeElement & { inert?: boolean }).inert]).toEqual(["Note n2", false]);
  });

  it("takes no input while another note is loading, and opens the last one asked for", async () => {
    const { box, element } = await openBox();
    Object.assign(element, { scrollIntoView: () => undefined });
    const inert = () => (element as FakeElement & { inert?: boolean }).inert;
    const answer = (id: string) => Response.json({ entry: { id, version: 1, status: "draft", pinned: 0, published_at: null, scheduled_for: null, body_json: `Note ${id}` }, tags: [] });
    const first = box.edit("n1");
    const second = box.edit("n2");
    await vi.waitFor(() => expect(sent).toEqual(["GET /entries/n1", "GET /entries/n2"]));
    expect(inert()).toBe(true);
    named(element, "Save draft").click();
    settle[0]!(answer("n1"));
    await first;
    expect([writing.text, inert()]).toEqual(["The first line", true]);
    settle[1]!(answer("n2"));
    await second;
    expect([writing.text, inert()]).toEqual(["Note n2", false]);
    expect(sent).toHaveLength(2);
  });
});
