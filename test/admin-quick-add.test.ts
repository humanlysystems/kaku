// The rail's + menu (Dashboard mockup): what each role may start, the letter keys, and the pause
// while the site is under maintenance.

import { beforeAll, describe, expect, it } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

installFakeDocument();
// navigate() renders the next screen into the page; with no outlet here it only records the address.
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: () => null, querySelectorAll: () => [] });
const visited: string[] = [];
Object.assign(globalThis, {
  history: { state: null, pushState: (_state: unknown, _title: string, url: string) => visited.push(url), replaceState: () => undefined },
  location: { pathname: "/ctrl/", search: "", origin: "https://site.example", href: "https://site.example/ctrl/" },
});

let quick: typeof import("#admin/components/quick-add");
let sessionModule: typeof import("#admin/session");
beforeAll(async () => {
  [quick, sessionModule] = await Promise.all([import("#admin/components/quick-add"), import("#admin/session")]);
});

function openMenu(role: "owner" | "author", maintenance = false) {
  sessionModule.session.me = { role };
  sessionModule.session.maintenance = maintenance ? { on: true } : null;
  const rail = new FakeElement("div");
  const { button, menu } = quick.quickAdd(rail as unknown as Parameters<typeof quick.quickAdd>[0]);
  const root = menu as unknown as FakeElement;
  (button as unknown as FakeElement).dispatchEvent(new FakeEvent("click"));
  const labels = root.querySelectorAll("b").map((label) => label.textContent);
  return { root, labels, rail, button: button as unknown as FakeElement };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the + menu", () => {
  it("offers an author posts, notes and media, and an owner projects and pages too", () => {
    expect(openMenu("author").labels).toEqual(["Post", "Note", "Upload media"]);
    const owner = openMenu("owner");
    expect(owner.labels).toEqual(["Post", "Project", "Note", "Page", "Upload media"]);
    expect(owner.button.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps the rail and menu open while the pointer is briefly away, as on the way to an item", async () => {
    const { root, rail } = openMenu("owner");
    expect(rail.classList.contains("rail-held")).toBe(true);
    rail.dispatchEvent(new FakeEvent("mouseleave"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    rail.dispatchEvent(new FakeEvent("mouseenter"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(root.hidden).toBe(false);
    rail.dispatchEvent(new FakeEvent("mouseleave"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(root.hidden).toBe(true);
    expect(rail.classList.contains("rail-held")).toBe(false);
  });

  it("listens for presses outside only while open, and closes on one", () => {
    const { root } = openMenu("owner");
    const page = (globalThis as unknown as { document: { documentElement: FakeElement } }).document.documentElement;
    const outside = new FakeElement("main");
    const press = new FakeEvent("pointerdown");
    press.target = outside;
    page.dispatchEvent(press);
    expect(root.hidden).toBe(true);
    expect((page as unknown as { listeners: Map<string, unknown[]> }).listeners.get("pointerdown") ?? []).toHaveLength(0);
  });

  it("starts an entry from its letter and closes", async () => {
    const { root, button } = openMenu("owner");
    const before = visited.length;
    root.dispatchEvent(new FakeEvent("keydown", { key: "j" }));
    await settle();
    expect(visited.slice(before)).toEqual(["/ctrl/projects/new"]);
    expect(root.hidden).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("pauses new entries during maintenance but still offers media", async () => {
    const { root } = openMenu("owner", true);
    const before = visited.length;
    root.dispatchEvent(new FakeEvent("keydown", { key: "p" }));
    await settle();
    expect(visited.length).toBe(before);
    expect(root.hidden).toBe(false);
    root.dispatchEvent(new FakeEvent("keydown", { key: "u" }));
    await settle();
    expect(visited.slice(before)).toEqual(["/ctrl/media"]);
  });
});
