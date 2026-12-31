import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getRow, rank, sliceRows, updateRows, type Reader, type Row } from "../src/publisher/blocks";
import { readStoredList } from "../src/publisher/build";
import { livePointer } from "../src/publisher/pointer";
import { prepareSecondary, secondaryKey } from "../src/publisher/secondary";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";
import { plain } from "./body";

describe("immutable publication indexes", () => {
  it("replaces one leaf out of a hundred thousand records and preserves old pages", async () => {
    const blocks = new Map<string, object>();
    const put = async (data: object) => {
      const id = String(blocks.size);
      blocks.set(id, data);
      return id;
    };
    let reads = 0;
    const read: Reader = async <T extends object>(key: string) => {
      reads++;
      return blocks.get(key)! as T;
    };
    const key = (n: number) => String(n).padStart(7, "0");
    const initial = await updateRows([], new Map(Array.from({ length: 100000 }, (_, n) => [key(n), n])), read, put);
    const writes = blocks.size;
    const next = await updateRows(initial, new Map([[key(51200), 4]]), read, put);
    expect([reads, blocks.size - writes]).toEqual([1, 1]);
    expect(await getRow(initial, key(51200), read)).toBe(51200);
    expect(await getRow(next, key(51200), read)).toBe(4);
    const edits: Row<number | null>[] = [[key(0), null], [key(1), null], ["!", 55], [key(100000), 90]];
    const final = await updateRows(next, new Map(edits), read, put);
    expect(await rank(final, key(51200), read)).toBe(51199);
    expect(await sliceRows(final, 99998, 2, read)).toEqual([[key(99999), 99999], [key(100000), 90]]);
    expect(await getRow(final, key(0), read)).toBeUndefined();
  });

  it("publishes a new post, title, edit and removal on one content root even if the queue runs late", async () => {
    const cookie = await signedInAs("versions@site.example", "owner");
    await publishEntry(cookie, "page", "start-here");
    await settleSite();
    const root = (await livePointer(env)).contentId;
    const id = await publishEntry(cookie, "post", "valley", { tags: ["Meadow"], body_json: plain("Willowbank") });
    await settleSite();
    const old = (await livePointer(env)).versionId!;
    const initial = (await readStoredList(env, old))!.design!;
    expect(initial.directory).toBeTruthy();
    const { settings } = await (await call("/ctrl/api/settings?policy=0", { cookie })).json<{ settings: { general: object } }>();
    expect((await call("/ctrl/api/settings/general", { cookie, method: "PUT", body: { ...settings.general, title: "Across the fields" } })).ok).toBe(true);
    await settleSite();
    const version = (await livePointer(env)).versionId!;
    expect((await readStoredList(env, version))!.design!.directory).toBe(initial.directory);
    expect(await (await call("/start-here")).text()).toContain("Across the fields");
    const url = "/ctrl/api/entries/" + id;
    const entry = async () => (await (await call(url, { cookie })).json<{ entry: { version: number } }>()).entry;
    const saved = await (await call(url, { cookie, method: "PUT", body: {
      ...await entry(), title: "Open water", slug: "mouth", tags: ["Delta"], body_json: plain("Kingfisher"),
    } })).json<{ version: number }>();
    expect((await call(url + "/publish", { cookie, body: saved })).ok).toBe(true);
    await settleSite();
    const current = (await livePointer(env)).versionId!;
    const paths = ["/feed.xml", "/rss.xml", "/blog/feed.xml", "/tag/delta/feed.xml", "/llms.txt", "/llms-full.txt", "/sitemap.xml"];
    const check = async () => {
      for (const path of paths) {
        const response = await call(path);
        expect(response.status, path).toBe(200);
        expect(await response.text(), path).toContain("/mouth");
      }
    };
    await check();
    await prepareSecondary(env, new Set([old, current]));
    expect(await env.MEDIA.head(secondaryKey(current))).not.toBeNull();
    await check();
    expect((await call("/valley")).headers.get("Location")).toBe("/mouth");
    expect((await call("/tag/meadow/feed.xml")).status).toBe(404);
    expect(await (await call("/search?q=Willowbank")).text()).toContain("No results for “Willowbank”");
    expect(await (await call("/search-index.json?q=Willowbank")).json()).toMatchObject({ total: 0, entries: [] });
    expect(await (await call("/search-index.json?q=Kingfisher")).json()).toMatchObject({ total: 1, entries: [{ p: "/mouth" }] });
    expect((await call(url + "/unpublish", { cookie, body: await entry() })).ok).toBe(true);
    await settleSite();
    const last = await livePointer(env);
    expect(last.contentId).toBe(root);
    await prepareSecondary(env, new Set([current]));
    expect(await env.MEDIA.head(secondaryKey(last.versionId!))).toBeNull();
    for (const path of ["/valley", "/mouth", "/tag/delta", "/tag/delta/feed.xml"]) expect((await call(path)).status, path).toBe(404);
    for (const path of [...paths, "/", "/blog", "/search-index.json", "/search?q=Kingfisher"]) {
      expect(await (await call(path)).text(), path).not.toContain("/mouth");
    }
  });
});
