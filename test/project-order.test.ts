// The order of the projects is one value: the admin's list, the public list and the home page's block show the
// same one, it is stored whole or not at all, and storing it publishes nothing else.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { call, interleaved, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
const ids: Record<string, string> = {};

const listed = async (): Promise<string[]> => ((await (await call("/ctrl/api/entries?type=project&perPage=100", { cookie })).json()) as { entries: { id: string }[] }).entries.map((entry) => entry.id);
const reorder = (next: string[], was: string[], as = cookie) => call("/ctrl/api/entries/order", { method: "PUT", cookie: as, body: { ids: next, was } });
const entry = async (id: string) => ((await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number; title: string; menu_order: number } }).entry;
const version = async (id: string) => (await entry(id)).version;

/** The project titles in the order a public page shows them. */
async function shown(path: string): Promise<string[]> {
  const answer = await call(path);
  if (answer.status !== 200) throw new Error(`${path} answered ${answer.status} ${answer.headers.get("Location")}`);
  const page = await answer.text();
  return ["Alder", "Birch", "Cedar"].map((title) => ({ title, at: page.indexOf(title) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at).map(({ title }) => title);
}

beforeAll(async () => {
  cookie = await signedInAs("project-order@example.com", "owner");
  const section = { path: "/work", name: "Work", description: "", type: "project", layout: "list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
  const { settings } = (await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: { reading: { sections: unknown[] } } };
  const saved = await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { sections: [...settings.reading.sections, section], home: [{ kind: "projects", section: "/work", count: 3 }], homeShows: { kind: "mix" } } });
  expect(saved.status, await saved.clone().text()).toBe(200);
  for (const title of ["Alder", "Birch", "Cedar"]) ids[title] = await publishEntry(cookie, "project", title.toLowerCase(), { title, fields: { line: `${title} line`, group: "", status: "active", ownPage: true, iconMediaId: null, links: [] } });
  await settleSite();
});

describe("the order of the projects", () => {
  it("puts a new project last", async () => {
    expect(await listed()).toEqual([ids.Alder, ids.Birch, ids.Cedar]);
  });

  it("reaches the projects list and the home page, and publishes no unfinished change", async () => {
    const { version: before } = await entry(ids.Birch!);
    expect((await call(`/ctrl/api/entries/${ids.Birch}`, { method: "PUT", cookie, body: { version: before, title: "Birch unfinished" } })).status).toBe(200);
    const versions = await Promise.all(Object.values(ids).map(version));
    const response = await reorder([ids.Cedar!, ids.Birch!, ids.Alder!], await listed());
    expect(response.status, await response.clone().text()).toBe(200);
    await settleSite();
    expect(await listed()).toEqual([ids.Cedar, ids.Birch, ids.Alder]);
    expect(await shown("/work")).toEqual(["Cedar", "Birch", "Alder"]);
    expect(await shown("/")).toEqual(["Cedar", "Birch", "Alder"]);
    expect(await (await call("/work")).text()).not.toContain("Birch unfinished");
    // An editor that is open on one of them saves with the version it has.
    expect(await Promise.all(Object.values(ids).map(version))).toEqual(versions);
  });

  it("stays when a project is published after it, and when an earlier revision comes back", async () => {
    const { version: current } = await entry(ids.Birch!);
    expect((await call(`/ctrl/api/entries/${ids.Birch}/publish`, { cookie, body: { version: current } })).status).toBeLessThan(300);
    await settleSite();
    expect(await shown("/work")).toEqual(["Cedar", "Birch", "Alder"]);
    const { revisions } = (await (await call(`/ctrl/api/entries/${ids.Alder}/revisions`, { cookie })).json()) as { revisions: { id: string }[] };
    const restored = await call(`/ctrl/api/entries/${ids.Alder}/revisions/${revisions.at(-1)!.id}/restore`, { cookie, body: { version: await version(ids.Alder!) } });
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(await listed()).toEqual([ids.Cedar, ids.Birch, ids.Alder]);
  });

  it("is refused whole when the list changed since it was read", async () => {
    const was = await listed();
    const [a, b, c] = was as [string, string, string];
    const late = await interleaved("PUT", "/entries/order", cookie, { ids: [c, b, a], was }, async () => {
      expect((await reorder([b, a, c], was)).status).toBe(200);
    });
    expect(late).toBe(409);
    expect(await listed()).toEqual([b, a, c]);
    await settleSite();
    expect(await shown("/work")).toEqual(["Birch", "Cedar", "Alder"]);
  });

  it("takes every project once, and only from people who work on projects", async () => {
    const was = await listed();
    expect((await reorder(was.slice(1), was)).status).toBe(400);
    expect((await reorder([was[0]!, was[0]!, was[1]!], was)).status).toBe(400);
    expect((await reorder(was, was, await signedInAs("project-order-author@example.com", "author"))).status).toBe(403);
    expect(await listed()).toEqual(was);
  });

  it("goes back with Make live, in the admin too", async () => {
    const was = await listed();
    const earlier = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<string>("id");
    expect((await reorder([...was].reverse(), was)).status).toBe(200);
    await settleSite();
    expect((await call(`/ctrl/api/site-versions/${earlier}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect(await listed()).toEqual(was);
    expect(await shown("/work")).toEqual(["Birch", "Cedar", "Alder"]);
  });
});

describe("a site from before the order was an operation of its own", () => {
  it("shows visitors the order its Projects screen shows", async () => {
    // As the earlier Kaku left it: the list was moved, and the public copy kept the order of publishing.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM published_state WHERE key = 'order'"),
      ...["Cedar", "Alder", "Birch"].map((title, place) => env.DB.prepare("UPDATE entries SET menu_order = ? WHERE id = ?").bind(place * 2, ids[title])),
    ]);
    const migration = env.TEST_MIGRATIONS.find((one) => one.name.startsWith("0027"))!;
    // Every test database starts with the migrations applied, so its key is taken only on a site with projects.
    await env.DB.batch(migration.queries.map((query) => env.DB.prepare(query)));
    await settleSite();
    expect(await listed()).toEqual([ids.Cedar, ids.Alder, ids.Birch]);
    expect(await shown("/work")).toEqual(["Cedar", "Alder", "Birch"]);
  });
});
