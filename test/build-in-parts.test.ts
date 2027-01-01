// A build that takes several runs, stops half-way or finds a page gone: visitors keep the last complete site, nothing
// that was drawn is drawn again, and what was saved meanwhile is on the site at the end.

import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PUBLISH } from "../src/config";
import { assetLoader, readBuildInput, readStoredInput, readVersionList } from "../src/publisher/build";
import { publisherStub } from "../src/publisher/ops";
import { forgetPointer, POINTER_KEY } from "../src/publisher/pointer";
import { forgetLists } from "../src/publisher/serve";
import { OBJECT_PREFIX } from "../src/publisher/version";
import { renderSite } from "../src/render/site";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

const POSTS = 24;
const publisher = publisherStub(env);
let cookie = "";

const live = async () => ((await (await env.MEDIA.get(POINTER_KEY))!.json()) as { versionId: string }).versionId;
const openJobs = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first<{ n: number }>())!.n;
const versionRows = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM site_versions WHERE status IN ('building', 'failed')").first<{ n: number }>())!.n;
const drawnFiles = () => runInDurableObject(publisher, (_, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM drawn_files").one().n);
const fresh = () => (forgetPointer(), forgetLists());
/** Lets a run draw for this long. */
const drawFor = (ms: number) => Object.assign(PUBLISH, { drawMs: ms });

async function saveTitle(title: string): Promise<void> {
  const { settings } = (await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: { general: object } };
  const saved = await call("/ctrl/api/settings/general", { method: "PUT", cookie, body: { ...settings.general, title, tagline: title } });
  expect(saved.ok).toBe(true);
}

/** Runs the Publisher once. Waits for a run that a save's own nudge started. */
async function runOnce(): Promise<void> {
  while (await publisher.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
  await publisher.wake();
  await runDurableObjectAlarm(publisher);
  while (await publisher.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** The live site is what one whole drawing of the published state gives. */
async function expectWholeSite(): Promise<void> {
  const versionId = await live();
  const [list, stored] = await Promise.all([readVersionList(env, versionId), readStoredInput(env, versionId)]);
  const whole = await renderSite({ ...(await readBuildInput(env)), builtAt: stored!.builtAt, videosChangedAt: stored!.videosChangedAt }, assetLoader(env));
  expect(Object.keys(list!.paths).sort()).toEqual([...whole.files.keys()].sort());
  for (const [path, file] of whole.files) {
    if (typeof file.body === "string") expect(await (await env.MEDIA.get(list!.paths[path]!.key))!.text(), path).toBe(file.body);
  }
}

beforeAll(async () => {
  cookie = await signedInAs("build-in-parts@example.com", "owner");
  for (let post = 0; post < POSTS; post++) await publishEntry(cookie, "post", `part-${post}`);
  await settleSite();
});

afterEach(() => void Object.assign(PUBLISH, { drawMs: 15_000, maxAttempts: 3 }));

describe("a build that takes several runs", () => {
  it("shows the last complete site until every page is drawn, and then the whole new one", async () => {
    const before = await live();
    drawFor(0);
    await saveTitle("Drawn in parts");
    let runs = 0;
    for (; (await openJobs()) > 0 && runs < 200; runs++) {
      if (runs > 0) {
        expect(await live()).toBe(before);
        // A run that is not the last leaves no half-made site version behind.
        expect(await versionRows()).toBe(0);
      }
      await runOnce();
    }
    // The Publisher's own alarm can do a run between two of these, so this counts fewer than there were.
    expect(runs).toBeGreaterThan(1);
    expect(await live()).not.toBe(before);
    fresh();
    expect(await (await call("/part-3")).text()).toContain("Drawn in parts");
    await expectWholeSite();
  });

  it("brings along what is published between two of its runs", async () => {
    drawFor(0);
    await saveTitle("Changed twice");
    await runOnce();
    expect(await openJobs()).toBeGreaterThan(0);
    await publishEntry(cookie, "post", "meanwhile");
    await saveTitle("Changed three times");
    drawFor(15_000);
    await settleSite();
    const page = await (await call("/meanwhile")).text();
    expect(page).toContain("Changed three times");
    await expectWholeSite();
  });
});

describe("a build that is cut short", () => {
  it.each([1, 5, 12])("goes on from what is stored when write %i is refused", async (failing) => {
    const before = await live();
    // The save's nudge, the alarm and a retry can all run while storage refuses; none of them gives the job up here.
    Object.assign(PUBLISH, { maxAttempts: 50 });
    // Held, so the save's own nudge does not build it before storage fails.
    const release = await holdPublisher();
    await saveTitle(`Refused at ${failing}`);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const put = env.MEDIA.put.bind(env.MEDIA);
    const written: string[] = [];
    const refusing = vi.spyOn(env.MEDIA, "put").mockImplementation(((key: string, ...rest: [never, never]) => {
      if (key.startsWith(OBJECT_PREFIX) && written.length + 1 >= failing) return Promise.reject(new Error("R2 is unavailable"));
      written.push(key);
      return put(key, ...rest);
    }) as never);
    await release();
    await runOnce();
    refusing.mockRestore();
    logged.mockRestore();
    expect(await live()).toBe(before);

    const again: string[] = [];
    const watching = vi.spyOn(env.MEDIA, "put").mockImplementation(((key: string, ...rest: [never, never]) => (again.push(key), put(key, ...rest))) as never);
    await settleSite();
    watching.mockRestore();
    expect(await live()).not.toBe(before);
    expect(again.filter((key) => written.includes(key))).toEqual([]);
    await expectWholeSite();
  });
});

describe("a page that is gone from storage", () => {
  it("is drawn again after the first visit that misses it", async () => {
    const versionId = await live();
    const { key } = (await readVersionList(env, versionId))!.paths["/part-7"]!;
    // Pre-cutover installations must repair their static copy before the reader is ready.
    await env.DB.prepare("DELETE FROM reader_head").run();
    await env.MEDIA.delete(key);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await call("/part-7")).status).toBe(503);
    logged.mockRestore();
    await vi.waitFor(async () => expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE idempotency_key LIKE 'redraw:missing:%'").first("n")).toBe(1));
    await settleSite();
    expect((await call("/part-7")).status).toBe(200);
    expect((await readVersionList(env, await live()))!.paths["/part-7"]!.key).not.toBe(key);
    // The rest of the site is the same objects as before.
    expect((await readVersionList(env, await live()))!.paths["/part-8"]!.key).toBe((await readVersionList(env, versionId))!.paths["/part-8"]!.key);
    await expectWholeSite();
  });

  it("is left alone when it is there after all", async () => {
    const { key } = (await readVersionList(env, await live()))!.paths["/part-9"]!;
    const before = await drawnFiles();
    await publisher.replaceMissing(key);
    expect(await drawnFiles()).toBe(before);
    expect(await openJobs()).toBe(0);
  });
});

describe("the clean-up after a build", () => {
  /** What one publish reads and lists in storage, apart from the site version it replaces and the one it makes. */
  async function publishAndCount(slug: string): Promise<{ oldLists: number; listings: number }> {
    const older = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'replaced' AND id NOT IN (SELECT content_id FROM site_versions WHERE status = 'live' AND content_id IS NOT NULL)").all<{ id: string }>()).results.map((row) => row.id);
    const [reading, listing] = [vi.spyOn(env.MEDIA, "get"), vi.spyOn(env.MEDIA, "list")];
    await publishEntry(cookie, "post", slug);
    await settleSite();
    const oldLists = reading.mock.calls.filter(([key]) => older.some((id) => key.includes(id))).length;
    const listings = listing.mock.calls.length;
    reading.mockRestore();
    listing.mockRestore();
    return { oldLists, listings };
  }

  it("reads the lists of older site versions, and what is stored, once a day", async () => {
    const versions = await env.DB.prepare("SELECT COUNT(*) AS n FROM site_versions WHERE status = 'replaced'").first<number>("n");
    expect(versions).toBeGreaterThan(5);
    expect(await publishAndCount("swept-one")).toEqual({ oldLists: 0, listings: 0 });
    await runInDurableObject(publisher, (_, state) => state.storage.kv.put("objects-swept-at", Date.now() - PUBLISH.sweepEveryMs));
    const { oldLists, listings } = await publishAndCount("swept-two");
    expect(oldLists).toBeGreaterThan(5);
    expect(listings).toBeGreaterThan(0);
    expect(await publishAndCount("swept-three")).toEqual({ oldLists: 0, listings: 0 });
  });
});
