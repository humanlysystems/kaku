// The first-run guide on the dashboard (home-projects-guide mockup): what ticks each step, who sees it, and how it goes away.

import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeElement, installFakeDocument } from "./fake-dom";
import { call, publishEntry, signedInAs } from "./helpers";

interface Guide {
  steps: Record<"name" | "theme" | "post" | "page", boolean>;
  open: boolean;
}

const { body: page } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: (selector: string) => page.querySelector(selector), querySelectorAll: () => [] });
Object.assign(globalThis, { location: { pathname: "/ctrl/", search: "", origin: "https://site.example" }, history: { state: null, pushState: () => undefined, replaceState: () => undefined } });

const guideOf = async (cookie: string) => ((await (await call("/ctrl/api/dashboard", { cookie })).json()) as { guide: Guide | null }).guide;
const put = (cookie: string, body: object) => call("/ctrl/api/dashboard/guide", { method: "PUT", cookie, body });

describe("the steps of the guide", () => {
  let owner: string;
  beforeEach(async () => {
    await env.DB.batch(["DELETE FROM settings WHERE key IN ('general', 'appearance')", "DELETE FROM audit_log", "UPDATE entries SET status = 'draft'"].map((sql) => env.DB.prepare(sql)));
    owner = await signedInAs(`guide-${crypto.randomUUID()}@site.example`, "owner");
  });

  it("tick when the site has a name, a saved theme, a published post and a published page", async () => {
    expect(await guideOf(owner)).toEqual({ steps: { name: false, theme: false, post: false, page: false }, open: false });
    const { settings } = (await (await call("/ctrl/api/settings", { cookie: owner })).json()) as { settings: { general: object; appearance: object } };
    await call("/ctrl/api/settings/general", { method: "PUT", cookie: owner, body: { ...settings.general, title: "Paper Boats" } });
    expect((await guideOf(owner))!.steps).toEqual({ name: true, theme: false, post: false, page: false });
    // Minimal kept as it is counts too.
    await call("/ctrl/api/appearance", { method: "PUT", cookie: owner, body: settings.appearance });
    await publishEntry(owner, "post", `guide-${crypto.randomUUID()}`);
    expect((await guideOf(owner))!.steps).toEqual({ name: true, theme: true, post: true, page: false });
    await publishEntry(owner, "page", `guide-${crypto.randomUUID()}`);
    expect((await guideOf(owner))!.steps).toEqual({ name: true, theme: true, post: true, page: true });
  });

  it("are hidden for the owner who hides them, and Undo brings them back", async () => {
    const other = await signedInAs(`guide-${crypto.randomUUID()}@site.example`, "owner");
    expect((await put(owner, { state: "closed" })).status).toBe(200);
    expect(await guideOf(owner)).toBeNull();
    expect(await guideOf(other)).not.toBeNull();
    await put(owner, { state: "open" });
    expect((await guideOf(owner))!.open).toBe(true);
  });

  it("are for owners only, and take no other state", async () => {
    const editor = await signedInAs(`guide-${crypto.randomUUID()}@site.example`, "editor");
    expect(await guideOf(editor)).toBeNull();
    expect((await put(editor, { state: "closed" })).status).toBe(403);
    expect((await put(owner, { state: "gone" })).status).toBe(400);
  });
});

describe("the guide on the dashboard", () => {
  let guide: typeof import("#admin/components/dashboard-guide");
  let sent: unknown[] = [];
  beforeAll(async () => {
    guide = await import("#admin/components/dashboard-guide");
  });
  beforeEach(() => {
    page.replaceChildren();
    sent = [];
    vi.stubGlobal("fetch", async (path: string, init: { method: string; body: string }) => (sent.push([init.method, path.replace("/ctrl/api", ""), JSON.parse(init.body)]), Response.json({ ok: true })));
  });
  const draw = (steps: Partial<Guide["steps"]>, open = true) => guide.setupGuide({ steps: { name: false, theme: false, post: false, page: false, ...steps }, open }) as FakeElement | null;

  it("counts what is done and puts the black button on the next step", () => {
    const panel = draw({ name: true })!;
    expect(panel.querySelector("h2")!.textContent).toBe("Set up your site1 of 4 done");
    expect(panel.querySelectorAll("b").map((title) => title.textContent)).toEqual(["Name your site, done", "Pick a theme", "Publish a post", "Add an About page"]);
    expect(panel.querySelectorAll("a").map((link) => [link.textContent, link.getAttribute("href"), link.classList.contains("btn")])).toEqual([
      ["See themes", "/ctrl/appearance", true],
      ["Write a post", "/ctrl/posts/new", false],
      ["Write the page", "/ctrl/pages/new", false],
    ]);
    expect(sent).toEqual([]);
  });

  it("notes the first time it is shown, so finishing it can be said", () => {
    draw({}, false);
    expect(sent).toEqual([["PUT", "/dashboard/guide", { state: "open" }]]);
  });

  it("goes once everything is done, and says so only to someone who saw it", () => {
    const all = { name: true, theme: true, post: true, page: true };
    expect(draw(all, false)).toBeNull();
    expect(page.textContent).toBe("");
    expect(draw(all)).toBeNull();
    expect(page.textContent).toContain("Your site is set up.");
    expect(sent).toEqual([["PUT", "/dashboard/guide", { state: "closed" }], ["PUT", "/dashboard/guide", { state: "closed" }]]);
  });

  it("hides with Hide this, and Undo shows it again", () => {
    const panel = draw({})!;
    page.append(panel);
    panel.querySelector(".guide-hide")!.click();
    expect(panel.hidden).toBe(true);
    expect(page.textContent).toContain("Guide hidden.");
    page.querySelector(".toast-undo")!.click();
    expect(panel.hidden).toBe(false);
    expect(sent.map((one) => (one as [string, string, { state: string }])[2].state)).toEqual(["closed", "open"]);
  });

  it("is not there for someone it is not for", () => expect(guide.setupGuide(null)).toBeNull());
});
