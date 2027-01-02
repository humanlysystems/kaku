// These reads must reflect the transaction even if no backup can run.
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { cachedPublications, forgetReader } from "../src/publisher/reader-cache";
import type { PublicationData } from "../src/render/input";
import { POINTER_KEY } from "../src/publisher/pointer";
import { readerHead, retireReaders } from "../src/publisher/reader-index";
import { plain } from "./body";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie: string;
beforeAll(async () => {
  cookie = await signedInAs("reader@example.com", "owner");
  await publishEntry(cookie, "post", "first");
  await settleSite();
});

it("isolates cached publication IDs by site and reader slot through replacement and retirement", async () => {
  const row = await env.DB.prepare("SELECT id, data_json FROM entry_publications LIMIT 1").first<{ id: string; data_json: string }>();
  const data = JSON.parse(row!.data_json) as PublicationData;
  const open = (site: string, slot = "one") => cachedPublications({ ...env, SITE_COPY: site }, slot, [data.entryId]);
  try {
    open("cache-a").remember(row!.id, data, row!.data_json.length);
    const inFlight = open("cache-a");
    expect(inFlight.known.get(row!.id)).toBe(data);
    expect(open("cache-a", "two").known.size).toBe(0);
    expect(open("cache-ab").known.size).toBe(0);
    open("cache-ab").remember(row!.id, data, row!.data_json.length);
    open("cache-a").remember("next", { ...data, title: "Replacement" }, row!.data_json.length);
    expect(open("cache-a").known.has(row!.id)).toBe(false);
    expect(open("cache-a").known.get("next")?.title).toBe("Replacement");
    forgetReader("cache-a");
    expect(open("cache-a").known.size).toBe(0);
    expect(inFlight.known.get(row!.id)).toBe(data);
    expect(open("cache-ab").known.get(row!.id)).toBe(data);
  } finally {
    forgetReader("cache-a");
    forgetReader("cache-ab");
  }
});

const versionOf = async (endpoint: string) => ((await (await call(endpoint, { cookie })).json()) as { entry: { version: number } }).entry.version;
const archive = async () => (await env.MEDIA.head(POINTER_KEY))?.etag;
const read = async (path: string) => (await call(path)).text();

it("keeps drafts private and updates the route, redirects, search, feed and title without a new archive", async () => {
  const release = await holdPublisher();
  try {
    const prior = await archive();
    expect(prior).toBeTruthy();
    const id = await publishEntry(cookie, "post", "old-river", { tags: ["Creek"] });
    const endpoint = "/ctrl/api/entries/" + id;
    const first = await call("/old-river");
    expect(first.status).toBe(200);
    const version = await versionOf(endpoint);
    const body = { version, slug: "new-river", title: "Kingfisher", body_json: plain("A private change"), tags: ["Creek"] };
    const update = () => call(endpoint, { method: "PUT", cookie, body });
    expect((await update()).status).toBe(200);
    expect((await update()).status).toBe(409);
    expect(await read("/old-river")).not.toContain("A private change");
    expect((await call("/new-river")).status).toBe(404);
    expect(await read("/search-index.json?q=Kingfisher")).not.toContain("/new-river");
    const publish = await call(endpoint + "/publish", { cookie, body: { version: await versionOf(endpoint) } });
    expect(await publish.json()).toMatchObject({ live: true });
    expect((await call("/old-river")).headers.get("Location")).toBe("/new-river");
    expect(await read("/new-river")).toContain("A private change");
    for (const path of ["/feed.xml", "/tag/creek", "/search-index.json?q=Kingfisher"]) expect(await read(path)).toContain("/new-river");
    const { settings } = (await (await call("/ctrl/api/settings?policy=0", { cookie })).json()) as { settings: { general: Record<string, unknown> } };
    const title = await call("/ctrl/api/settings/general", { cookie, method: "PUT", body: { ...settings.general, title: "Freshly renamed" } });
    expect(await title.json()).toMatchObject({ live: true });
    expect(await read("/new-river")).toContain("Freshly renamed");
    const unpublish = await call(endpoint + "/unpublish", { cookie, body: { version: await versionOf(endpoint) } });
    expect(await unpublish.json()).toMatchObject({ live: true });
    for (const path of ["/old-river", "/new-river", "/tag/creek"]) expect((await call(path)).status).toBe(404);
    for (const path of ["/feed.xml", "/search-index.json?q=Kingfisher"]) expect(await read(path)).not.toContain("/new-river");
    expect(await archive()).toBe(prior);
  } finally {
    await release();
    await settleSite();
  }
});

it("rolls back both sides of a publish when updating the index fails", async () => {
  const endpoint = "/ctrl/api/entries";
  const { id } = (await (await call(endpoint, { cookie, body: { type: "post" } })).json()) as { id: string };
  const path = endpoint + "/" + id;
  const saved = await call(path, { method: "PUT", cookie, body: { version: 1, slug: "broken", title: "Broken", body_json: plain("never visible") } });
  const { version } = (await saved.json()) as { version: number };
  const prior = await readerHead(env.DB);
  await env.DB.prepare("CREATE TRIGGER fail_index BEFORE INSERT ON reader_entries BEGIN SELECT RAISE(ABORT,'index failure'); END").run();
  try {
    const response = await call(path + "/publish", { cookie, body: { version } });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await readerHead(env.DB)).toEqual(prior);
    expect(await versionOf(path)).toBe(version);
    expect(await env.DB.prepare("SELECT id FROM entry_publications WHERE entry_id=?").bind(id).first()).toBeNull();
    expect((await call("/broken")).status).toBe(404);
  } finally {
    await env.DB.prepare("DROP TRIGGER fail_index").run();
  }
});

it("retires a replaced index in bounded batches without deleting current routes", async () => {
  const db = env.DB;
  const prior = await readerHead(db);
  await db.batch([
    db.prepare("INSERT INTO reader_retired(slot) VALUES('retired-test')"),
    db.prepare(`INSERT INTO reader_entries
      WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<257)
      SELECT NULL,'retired-test','entry-'||n,'copy-'||n,'/gone-'||n,'post','/blog','2026-01-01','2026-01-01',0,1,0,0,
        '[["/blog",0]]','{"w":"test"}',NULL FROM ids`),
  ]);
  const remaining = async () => db.prepare("SELECT total FROM reader_counts WHERE slot='retired-test'").first<number>("total");
  expect(await remaining()).toBe(257);
  expect(await retireReaders(db)).toBe(true);
  expect(await remaining()).toBe(1);
  expect(await retireReaders(db)).toBe(false);
  expect(await remaining()).toBeNull();
  expect(await readerHead(db)).toEqual(prior);
  expect((await call("/first")).status).toBe(200);
});

it("pages comments on a single article and includes older parents without exposing an unapproved thread", async () => {
  const id = await publishEntry(cookie, "post", "comments-test");
  await settleSite();
  const add = env.DB.prepare("INSERT INTO comments(id,entry_id,parent_id,name,body,status,created_at,ip_hash) VALUES (?,?,?,'Reader',?,?,?,'test')");
  const now = new Date().toISOString();
  await env.DB.batch(
    Array.from({ length: 52 }, (_, i) =>
      add.bind(
        "thread-" + (100 + i),
        id,
        i === 49 ? "thread-100" : i === 51 ? "thread-150" : null,
        "posted-" + (100 + i),
        i === 50 ? "waiting" : "approved",
        now,
      ),
    ),
  );
  const first = await read("/comments-test");
  expect(first).toContain("posted-100");
  expect(first).toContain("More comments");
  expect(first).toContain("posted-149");
  expect(first).not.toContain("posted-101");
  expect(first).toContain("50 comments");
  expect(first).not.toContain("posted-150");
  expect(first).not.toContain("posted-151");
  const second = await read("/comments-test?comments=2");
  expect(second).toContain("50 comments");
  expect(second).not.toContain("posted-149");
  expect(second).toContain("posted-100");
  expect(second).toContain("posted-101");
  expect(second).not.toContain("posted-150");
  expect(second).not.toContain("posted-151");
});

it("streams valid XML framing around the sitemap and feeds",async () => {
  for(const [path,root] of [["/sitemap.xml","urlset"],["/sitemap.xml?part=1","urlset"],["/feed.xml","feed"],["/rss.xml","rss"]] as const){
    const xml = await read(path);
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<'+root)).toBe(true);
    expect(xml.endsWith('</'+root+'>\n')).toBe(true);
  }
});
