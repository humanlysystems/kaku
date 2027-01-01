import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { PUBLISH } from "../src/config";
import { randomId } from "../src/lib/crypto";
import { readVersionList, readStoredList } from "../src/publisher/build";
import { forgetPointer, POINTER_KEY } from "../src/publisher/pointer";
import { forgetLists, heldListBytes, matchPath } from "../src/publisher/serve";
import { routeFor, splitRoutes, versionListKey, type ListedObject, type RouteFile, type VersionIndex, type VersionList } from "../src/publisher/version";
import { runDurableObjectAlarm } from "cloudflare:test";
import { forgetLists as forgetHeldLists } from "../src/publisher/serve";
import { call, publishEntry, signedInAs } from "./helpers";
import { plain } from "./body";

/**
 * Runs the Publisher until no job is open. A build of this size outlasts one alarm round, and the
 * runtime may be running the alarm itself, so this waits between rounds rather than counting them.
 */
async function settleSite(): Promise<void> {
  const publisher = env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
  for (let round = 0; round < 600; round++) {
    await publisher.wake();
    await runDurableObjectAlarm(publisher);
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first<{ n: number }>();
    if (!open?.n) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  forgetPointer();
  forgetHeldLists();
}

const PAGES = 2100;

/** Pages published straight into D1: an entry each, its publication and its record in the published state. */
async function seedPublishedPages(): Promise<void> {
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  for (let index = 0; index < PAGES; index++) {
    const entryId = randomId();
    const publicationId = randomId();
    const data = {
      entryId, type: "page", path: `/bulk-${String(index).padStart(4, "0")}`, section: null, title: `Bulk page ${index}`, subtitle: "", body_json: plain(`Bulk body ${index}.`), excerpt: "",
      cover_media_id: null, seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: 0, menu_order: 0, tags: [], category: null,
      author: "Test", published_at: now, updated_at: now,
    };
    statements.push(
      env.DB.prepare("INSERT INTO entries (id, type, public_path, slug, status, title, published_publication_id, published_at, save_id, created_by, created_at, updated_at, updated_by) VALUES (?, 'page', ?, ?, 'published', ?, ?, ?, ?, 'test', ?, ?, 'test')").bind(entryId, data.path, data.path.slice(1), data.title, publicationId, now, randomId(), now, now),
      env.DB.prepare("INSERT INTO entry_publications (id, entry_id, data_json, published_by, published_at) VALUES (?, ?, ?, 'test', ?)").bind(publicationId, entryId, JSON.stringify(data), now),
      env.DB.prepare("INSERT INTO published_state (key, value_json, op_seq) VALUES (?, ?, 0)").bind(`entry:${entryId}`, JSON.stringify(publicationId)),
    );
  }
  for (let start = 0; start < statements.length; start += 200) await env.DB.batch(statements.slice(start, start + 200));
}

const liveVersion = async () => (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!.id;
const storedIndex = async (versionId: string) => (await (await env.MEDIA.get(versionListKey(versionId)))!.json()) as VersionIndex;

describe("route files", () => {
  it("serves more than 2,000 pages from D1 and keeps older split route files readable", async () => {
    const cookie = await signedInAs("routes@site.example", "owner");
    await seedPublishedPages();
    await publishEntry(cookie, "post", "route-trigger");
    await settleSite();

    const root = await liveVersion();
    const release = await readStoredList(env, root) as VersionIndex;
    expect(release.content?.catalog?.indexed).toBe(true);
    expect(await env.DB.prepare("SELECT count(*) n FROM publication_intervals WHERE root_id=?").bind(root).first("n")).toBe(PAGES+1);
    // A pre-upgrade backup can still span several files. Exercise the
    // actual decoder with 2,100 legacy routes alongside the new D1 site.
    const versionId = randomId();
    const paths = Object.fromEntries(Array.from({length:PAGES},(_,i)=>["/bulk-"+String(i).padStart(4,"0"),{key:"site/objects/"+i,type:"text/html"}]));
    const routes = [];
    for (const {first,file} of splitRoutes(paths,{},PUBLISH.routeFilePaths)) {
      const key = "site/objects/"+randomId();
      await env.MEDIA.put(key, JSON.stringify(file));
      routes.push({first,key});
    }
    await env.MEDIA.put(versionListKey(versionId), JSON.stringify({id:versionId,routes,notFound:release.notFound}));
    const index = await storedIndex(versionId);
    expect(index.routes.length).toBeGreaterThan(1);
    expect((index as unknown as { paths?: unknown }).paths).toBeUndefined();
    let counted = 0;
    for (const [position, route] of index.routes.entries()) {
      const file = (await (await env.MEDIA.get(route.key))!.json()) as RouteFile;
      const keys = [...new Set([...Object.keys(file.paths), ...Object.keys(file.redirects)])];
      expect(keys.length).toBeLessThanOrEqual(PUBLISH.routeFilePaths);
      counted += Object.keys(file.paths).length;
      // Every path a route file holds is found in it through the index.
      for (const path of keys) expect(routeFor(index, path)).toBe(position);
    }
    const list = (await readVersionList(env, versionId))!;
    expect(Object.keys(list.paths).length).toBe(counted);
    expect(counted).toBeGreaterThan(2000);
    expect(list.paths["/bulk-0000"]).toBeDefined();
    expect(list.paths["/bulk-2099"]).toBeDefined();
    expect(list.routeFiles).toEqual(index.routes.map((route) => route.key));

    // A request needs only the route file its path falls in: with every other one gone it is still served.
    const target = "/bulk-0550";
    const own = index.routes[routeFor(index, target)]!.key;
    const others = index.routes.filter((route) => route.key !== own);
    const saved = await Promise.all(others.map(async (route) => ({ key: route.key, body: await (await env.MEDIA.get(route.key))!.arrayBuffer() })));
    await env.MEDIA.delete(others.map((route) => route.key));
    forgetLists();
    try {
      expect((await matchPath(env,versionId,target))?.object).toEqual(paths[target]);
      const page = await call(target);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Bulk page 550");
    } finally {
      for (const object of saved) await env.MEDIA.put(object.key, object.body, { httpMetadata: { contentType: "application/json" } });
      forgetLists();
    }
    expect((await call("/bulk-0000")).status).toBe(200);
    expect((await call("/bulk-2099")).status).toBe(200);
    expect((await call("/route-trigger")).status).toBe(200);
    expect((await call("/no-such-page")).status).toBe(404);

    // The next site version reuses every route file whose paths did not change.
    await publishEntry(cookie, "post", "route-second");
    await settleSite();
    const next = await readStoredList(env, await liveVersion()) as VersionIndex;
    const reused = next.routes.filter((route) => release.routes.some((old) => old.key === route.key)).length;
    expect(reused).toBeGreaterThan(0);
    expect((await call("/route-second")).status).toBe(200);
  }, 30_000); // builds 2,200 pages twice; under a full parallel run that passes the 5 s default

  it("reads a site version's index once when requests miss together, and counts its bytes once", async () => {
    await publishEntry(await signedInAs("routes-shared@site.example", "owner"), "post", "shared-load");
    await settleSite();
    const id = randomId();
    const indexKey = versionListKey(id);
    const item = {key:"site/objects/"+randomId(),type:"text/html"};
    const key = "site/objects/"+randomId();
    await env.MEDIA.put(key, JSON.stringify({paths:{"/shared-load":item},redirects:{}}));
    await env.MEDIA.put(indexKey, JSON.stringify({id, routes:[{first:"/shared-load",key}],notFound:item}));
    forgetLists();
    const single = await matchPath(env, id, "/shared-load");
    expect(single?.object).toBeDefined();
    const alone = heldListBytes();
    expect(alone).toBeGreaterThan(0);

    forgetLists();
    // These requests get a bucket of their own to count: the Publisher's clean-up shares env.MEDIA and
    // may read the same index at any moment.
    const read: string[] = [];
    const counted = { get: (key: string) => (read.push(key), env.MEDIA.get(key)) };
    const requestEnv = new Proxy(env, { get: (target, name) => (name === "MEDIA" ? counted : Reflect.get(target, name)) });
    const pages = await Promise.all(Array.from({ length: 5 }, () => matchPath(requestEnv, id, "/shared-load")));
    for (const page of pages) expect(page?.object).toEqual(single!.object);
    expect(read.filter((key) => key === indexKey)).toHaveLength(1);
    expect(heldListBytes()).toBe(alone);
  });

  it("reads a whole list's route files at most eight at a time, merged in index order", async () => {
    const versionId = randomId();
    const object = (name: string): ListedObject => ({ key: `site/objects/${name}`, type: "text/html; charset=utf-8" });
    const routes: VersionIndex["routes"] = [];
    for (let index = 0; index < 20; index++) {
      const key = `site/objects/test-route-${versionId}-${index}`;
      // Each file also names /shared, so a later file must win as it does when read one by one.
      const file: RouteFile = { paths: { [`/page-${String(index).padStart(2, "0")}`]: object(`p${index}`), "/shared": object(`shared${index}`) }, redirects: {} };
      await env.MEDIA.put(key, JSON.stringify(file));
      routes.push({ first: `/page-${String(index).padStart(2, "0")}`, key });
    }
    const index: VersionIndex = { id: versionId, routes, notFound: object("missing") };
    await env.MEDIA.put(versionListKey(versionId), JSON.stringify(index));

    let inFlight = 0;
    let most = 0;
    const original = env.MEDIA.get.bind(env.MEDIA);
    const reads = vi.spyOn(env.MEDIA, "get").mockImplementation((async (key: string) => {
      // The Publisher's own clean-up may read other files meanwhile; only this list's count.
      if (!key.includes(versionId)) return original(key);
      inFlight++;
      most = Math.max(most, inFlight);
      try {
        return await original(key);
      } finally {
        inFlight--;
      }
    }) as typeof env.MEDIA.get);
    try {
      const list = (await readVersionList(env, versionId))!;
      expect(Object.keys(list.paths)).toHaveLength(21);
      expect(list.paths["/shared"]?.key).toBe("site/objects/shared19");
      expect(list.routeFiles).toEqual(routes.map((route) => route.key));
    } finally {
      reads.mockRestore();
    }
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });

  it("still reads and serves a list written as one object, before route files", async () => {
    await publishEntry(await signedInAs("routes-legacy@site.example", "owner"), "post", "legacy-base");
    await settleSite();
    const legacyId = randomId();
    const html = await (await call("/legacy-base")).text();
    expect(html).toContain("legacy-base");
    const key = "site/objects/" + randomId();
    const type = "text/html; charset=utf-8";
    await env.MEDIA.put(key, html);
    const missing = { key: "site/objects/" + randomId(), type };
    await env.MEDIA.put(missing.key, "Old missing page");
    const legacy: VersionList = { id: legacyId, paths: { "/legacy-page": { key, type } }, redirects: { "/legacy-old": { to: "/legacy-page", code: 301 } }, notFound: missing };
    await env.MEDIA.put(versionListKey(legacyId), JSON.stringify(legacy));
    expect(await readVersionList(env, legacyId)).toEqual(legacy);

    const pointer = await env.MEDIA.get(POINTER_KEY);
    const original = await pointer!.text();
    // This fixture predates the D1 reader.
    await env.DB.prepare("DELETE FROM reader_head").run();
    await env.MEDIA.put(POINTER_KEY, JSON.stringify({ ...(JSON.parse(original) as object), versionId: legacyId }));
    forgetPointer();
    forgetLists();
    try {
      const response = await call("/legacy-page");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(html);
      const moved = await call("/legacy-old");
      expect(moved.status).toBe(301);
      expect(moved.headers.get("Location")).toBe("/legacy-page");
      expect((await call("/legacy-base")).status).toBe(404);
    } finally {
      await env.MEDIA.put(POINTER_KEY, original);
      forgetPointer();
      forgetLists();
    }
  });

  it("splits paths by content, so one new path changes only the route file it lands in", () => {
    const object: ListedObject = { key: "site/objects/x", type: "text/html" };
    const paths: Record<string, ListedObject> = {};
    for (let index = 0; index < 9000; index++) paths[`/p-${index.toString(36)}`] = object;
    const redirects = { "/p-old": { to: "/p-0", code: 301 as const } };
    const before = splitRoutes(paths, redirects, 2000);
    expect(before.length).toBeGreaterThan(4);
    for (const route of before) expect(Object.keys(route.file.paths).length + Object.keys(route.file.redirects).length).toBeLessThanOrEqual(2000);
    expect(before.reduce((total, route) => total + Object.keys(route.file.paths).length, 0)).toBe(9000);
    expect(before.some((route) => route.file.redirects["/p-old"])).toBe(true);

    const after = splitRoutes({ ...paths, "/p-1zz-new": object }, redirects, 2000);
    const unchanged = after.filter((route) => before.some((old) => JSON.stringify(old) === JSON.stringify(route))).length;
    expect(unchanged).toBeGreaterThanOrEqual(after.length - 2);
    expect(splitRoutes({}, {}, 2000)).toEqual([{ first: "", file: { paths: {}, redirects: {} } }]);
  });
});
