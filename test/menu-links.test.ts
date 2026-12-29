// Appearance › Menus names each link that no longer opens its page, with what became of the page, and the steps that
// take a page off the site say which menus still link to it. Kaku changes no menu by itself.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { linkProblemText } from "#admin/components/appearance-menu-list";
import { stillLinked } from "#admin/components/format";
import { pathOnSite } from "../src/content/menu-links";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

let owner = "";
beforeAll(async () => {
  owner = await signedInAs("menu-links@example.com", "owner");
});

const api = async <T>(path: string, options: Parameters<typeof call>[1] = {}): Promise<T> => (await call(`/ctrl/api${path}`, { cookie: owner, ...options })).json() as Promise<T>;
const link = (url: string, children: object[] = []) => ({ label: url, url, children });
const saveMenu = (location: "header" | "footer", items: object[]) => api(`/menus/${location}`, { method: "PUT", body: { items } });
type Problem = Parameters<typeof linkProblemText>[0];
const problems = async (): Promise<Record<string, Problem>> => Object.fromEntries((await api<{ menuLinks: Problem[] }>("/appearance")).menuLinks.map((problem) => [problem.url, problem]));
const version = async (id: string) => (await api<{ entry: { version: number } }>(`/entries/${id}`)).entry.version;
const rename = async (id: string, slug: string) => api(`/entries/${id}`, { method: "PUT", body: { version: await version(id), slug } });
const step = async (id: string, name: "publish" | "unpublish", more = {}) => api<{ linkedFrom?: string[] }>(`/entries/${id}/${name}`, { body: { version: await version(id), ...more } });

describe("links in the menus", () => {
  it("says what became of each page, and leaves links that work or go elsewhere alone", async () => {
    const [trashed, unpublished, moved, renamed] = [await publishEntry(owner, "page", "ml-trash"), await publishEntry(owner, "page", "ml-draft"), await publishEntry(owner, "page", "ml-old"), await publishEntry(owner, "page", "ml-now")];
    await publishEntry(owner, "page", "ml-fine");
    await saveMenu("header", [link("/ml-fine"), link("/ml-trash/", [link("/ml-draft?from=menu")]), link("/ml-old"), link("/ml-now"), link("/ml-next"), link("/ml-nothing"), link("/"), link("/blog"), link("https://elsewhere.example/ml-trash"), link("mailto:a@b.example")]);
    await settleSite();
    expect(Object.keys(await problems()).sort()).toEqual(["/ml-next", "/ml-nothing"]);

    expect(await api(`/entries/${trashed}`, { method: "DELETE" })).toMatchObject({ was: "published", linkedFrom: ["header"] });
    expect(await step(unpublished, "unpublish")).toMatchObject({ linkedFrom: ["header"] });
    await rename(moved, "ml-new");
    await step(moved, "publish");
    // A new address that is saved and not published: visitors still have the old one.
    await rename(renamed, "ml-next");
    await settleSite();

    const found = await problems();
    expect(Object.fromEntries(Object.entries(found).map(([url, { state, to }]) => [url, to ? `${state} ${to}` : state]))).toEqual({
      "/ml-trash/": "trash",
      "/ml-draft?from=menu": "draft_again",
      "/ml-old": "moved /ml-new",
      "/ml-next": "waiting",
      "/ml-nothing": "gone",
    });
    expect(linkProblemText(found["/ml-old"]!)).toMatch(/^“.+” moved to \/ml-new\. Visitors are sent there from the old address\.$/);

    // What the lines say is what visitors get.
    expect((await call("/ml-old")).headers.get("Location")).toBe("/ml-new");
    for (const path of ["/ml-trash", "/ml-draft", "/ml-next", "/ml-nothing"]) expect((await call(path)).status, path).toBe(404);
    const stored = await env.DB.prepare("SELECT items_json FROM menus WHERE location = 'header'").first<{ items_json: string }>();
    expect(stored!.items_json).toContain("/ml-trash/");
  });

  it("is quiet again once the page is back, and tells a restored draft from a page in the trash", async () => {
    const id = await publishEntry(owner, "page", "ml-back");
    await saveMenu("footer", [link("/ml-back")]);
    await api(`/entries/${id}`, { method: "DELETE" });
    await api(`/entries/${id}/untrash`, { body: {} });
    expect((await problems())["/ml-back"]).toMatchObject({ state: "draft_again" });
    await step(id, "publish");
    expect((await problems())["/ml-back"]).toBeUndefined();
  });

  it("says a deleted page is gone, and nothing about an address with a redirect of its own", async () => {
    const id = await publishEntry(owner, "page", "ml-erased");
    await saveMenu("footer", [link("/ml-erased")]);
    await api(`/entries/${id}`, { method: "DELETE" });
    await api(`/entries/${id}/trash`, { method: "DELETE" });
    await settleSite();
    expect((await problems())["/ml-erased"]).toMatchObject({ state: "gone" });
    await env.DB.prepare("INSERT INTO redirects (from_path, match, to_url, code, created_at) VALUES ('/ml-erased', 'exact', '/blog', 301, '2026-12-29T00:00:00.000Z')").run();
    expect((await problems())["/ml-erased"]).toBeUndefined();
  });

  it("answers a save of a menu with the problems in it", async () => {
    const id = await publishEntry(owner, "page", "ml-saved");
    await step(id, "unpublish");
    const current = await api<{ menus: { footer: object[] } }>("/appearance");
    const saved = await api<{ menuLinks: Problem[] }>("/appearance", { method: "PUT", body: { menus: { footer: { items: [link("/ml-saved")], was: { items: current.menus.footer } } } } });
    expect(saved.menuLinks).toMatchObject([{ url: "/ml-saved", state: "draft_again" }]);
  });

  it("reads only addresses on this site", () => {
    const origin = "https://site.example";
    expect(["/About/", "https://site.example/about#team", "https://other.example/about", "//other.example/about", "#top", "mailto:a@b.example", "/%zz"].map((url) => pathOnSite(url, origin))).toEqual(["/about", "/about", null, null, null, null, null]);
  });

  it("names the menus after a page has left the site", () => {
    expect([[], ["header"], ["header", "footer"]].map(stillLinked)).toEqual(["", " The header menu still links to it.", " The header and footer menus still link to it."]);
  });
});
