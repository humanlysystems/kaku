// The Publish step on a phone (gallery-trash-publish mockup): one column with the time first and the search fields
// folded away, and the buttons in a bar of their own. A wider window keeps its two columns.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, installFakeDocument } from "./fake-dom";

installFakeDocument();
const query = Object.assign(new EventTarget(), { matches: false });
Object.assign(globalThis, { HTMLElement: FakeElement, window: globalThis, matchMedia: () => query, location: { pathname: "/ctrl/posts/e1", search: "", origin: "https://site.example" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined } });

const nothing = () => undefined;
const labels = (root: FakeElement) => root.querySelectorAll("label").map((label) => label.textContent);

async function openStep(type: "post" | "page", scheduledFor: string | null = null) {
  globalThis.fetch = (async () => Response.json({ terms: [], tags: [], menus: { header: [], footer: [] } })) as typeof fetch;
  const { publishPanel } = await import("#admin/components/editor-publish");
  const draft = { title: "Hello", slug: "hello", excerpt: "", section: "/blog", category: null, tags: [], fields: {}, pinned: false, preview_title: "", preview_description: "", seo_title: "", seo_description: "", cover_media_id: null };
  const panel = publishPanel({
    entry: { id: "e1", type, status: "draft", slug: "hello", public_path: "/hello", published_at: null, scheduled_for: scheduledFor },
    draft, address: "/hello", sections: [{ path: "/blog", name: "Blog" }], scheduledCopy: () => null, changed: nothing, canPin: false, canChangeSection: true, headingCount: 0, photosOnly: () => false, firstPhoto: () => null, whenBodyChanges: nothing, onClose: nothing, onDone: nothing,
  }) as FakeElement;
  await vi.waitFor(() => expect(panel.querySelector(scheduledFor ? ".ed-sched-card" : ".ed-pub-main")).toBeTruthy());
  return panel;
}

beforeEach(() => void (query.matches = false));

describe("the Publish step on a phone", () => {
  it("puts the time first, then the cover, and folds the search fields away", async () => {
    query.matches = true;
    const panel = await openStep("post");
    const page = panel.querySelector(".ed-pub-one")!;
    const [heading, , cover] = page.children;
    expect(heading!.textContent).toContain("Publish");
    expect(cover!.classList.contains("ed-cover")).toBe(true);
    const fold = page.querySelector("details")!;
    expect(fold.hasAttribute("open") || (fold as unknown as { open?: boolean }).open === true).toBe(false);
    expect(fold.textContent).toContain("Address, search result and link preview");
    expect(labels(fold)).toEqual(["Preview title", "Preview description", "Address", "Search title", "Search description"]);
    expect(labels(page).slice(-5)).toEqual(labels(fold));
    expect(panel.querySelector(".ed-pub-actions-area")!.parentNode).not.toBe(page);
  });

  it("does the same for a page, which has no time", async () => {
    query.matches = true;
    const page = (await openStep("page")).querySelector(".ed-pub-one")!;
    expect(page.children[1]!.classList.contains("ed-cover")).toBe(true);
    expect(labels(page.querySelector("details")!)).toContain("Address");
  });

  it("shows a schedule in the page, in the place of the time", async () => {
    query.matches = true;
    const page = (await openStep("post", "2099-01-01T09:00:00.000Z")).querySelector(".ed-pub-one")!;
    expect(page.children[1]!.classList.contains("ed-pub-actions-area")).toBe(true);
  });

  it("keeps the two columns in a wider window, and moves between the two when it is resized", async () => {
    const panel = await openStep("post");
    const wide = labels(panel);
    expect(panel.querySelector(".ed-pub-one")).toBeNull();
    expect(panel.querySelectorAll(".ed-pub-col")).toHaveLength(2);
    query.matches = true;
    query.dispatchEvent(new Event("change"));
    expect(panel.querySelector(".ed-pub-one")).toBeTruthy();
    query.matches = false;
    query.dispatchEvent(new Event("change"));
    expect(labels(panel)).toEqual(wide);
    expect(panel.querySelectorAll(".ed-pub-col")).toHaveLength(2);
  });
});
