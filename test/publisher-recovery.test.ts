// What the Publisher does when a run dies, when it is woken many times at once and when changes land on each other:
// one complete site at a time, the newest change in the end, and no job left behind.

import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PUBLISH } from "../src/config";
import { publisherStub } from "../src/publisher/ops";
import { forgetPointer, POINTER_KEY } from "../src/publisher/pointer";
import { forgetLists } from "../src/publisher/serve";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

const publisher = publisherStub(env);
let cookie = "";
const live = async () => (await (await env.MEDIA.get(POINTER_KEY))!.json()) as { versionId: string; generation: number };
const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n;
const openJobs = () => count("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')");
const versions = () => count("SELECT COUNT(*) AS n FROM site_versions");
const idle = async () => {
  while (await publisher.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
};
const visit = async (path: string) => {
  forgetPointer();
  forgetLists();
  return (await call(path)).status;
};
const setTitle = async (title: string) => {
  const { settings } = (await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: { general: object } };
  expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie, body: { ...settings.general, title, tagline: title } })).status).toBe(200);
};
const titleSeen = async () => {
  forgetPointer();
  forgetLists();
  return /<title>([^<]*)<\/title>/.exec(await (await call("/")).text())![1];
};

beforeAll(async () => {
  cookie = await signedInAs("publisher-recovery@example.com", "owner");
  for (let post = 0; post < 8; post++) await publishEntry(cookie, "post", `steady-${post}`);
  await settleSite();
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(PUBLISH, { drawMs: 15_000 });
});

describe("a run that died", () => {
  it("is waited for while its lease lasts, and taken over once that has passed", async () => {
    await holdPublisher();
    await publishEntry(cookie, "post", "after-a-crash");
    const before = await live();
    await runDurableObjectAlarm(publisher);
    // The alarm waits for the end of the lease of the run it found, and nothing was built.
    const [alarm, lease] = await runInDurableObject(publisher, async (_, state) => [await state.storage.getAlarm(), state.storage.kv.get<{ leaseUntil: number }>("phase")!.leaseUntil]);
    expect(alarm).toBe(lease);
    expect((await live()).versionId).toBe(before.versionId);

    // The job it left half done is still marked as being built.
    await env.DB.prepare("UPDATE publish_jobs SET status = 'building' WHERE status = 'waiting'").run();
    await runInDurableObject(publisher, (_, state) => state.storage.kv.put("phase", { phase: "building", runnerId: "died", leaseUntil: Date.now() - 1 }));
    await runDurableObjectAlarm(publisher);
    await idle();
    expect(await openJobs()).toBe(0);
    expect(await visit("/after-a-crash")).toBe(200);
  });

  it("right after it switched the site leaves one live version, and the job is done", async () => {
    const generation = (await live()).generation;
    const release = await holdPublisher();
    await publishEntry(cookie, "post", "switched-then-died");
    const put = env.MEDIA.put.bind(env.MEDIA);
    let hasDied = false;
    // The pointer is stored, and the answer never arrives.
    vi.spyOn(env.MEDIA, "put").mockImplementation((async (key: string, ...rest: unknown[]) => {
      const stored = await (put as (...all: unknown[]) => Promise<unknown>)(key, ...rest);
      if (key !== POINTER_KEY || hasDied) return stored;
      hasDied = true;
      throw new Error("The connection was lost.");
    }) as never);
    await release();
    await publisher.wake();
    await runDurableObjectAlarm(publisher);
    await idle();
    expect(hasDied).toBe(true);
    expect(await visit("/switched-then-died")).toBe(200);
    await settleSite();
    expect(await openJobs()).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM site_versions WHERE status = 'live'")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM site_versions WHERE status = 'building'")).toBe(0);
    expect((await live()).generation).toBeGreaterThan(generation);
    expect(await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first("id")).toBe((await live()).versionId);
  });
});

describe("changes that land on each other", () => {
  it("builds once for one change, however often it is woken", async () => {
    const release = await holdPublisher();
    await publishEntry(cookie, "post", "woken-often");
    const before = await versions();
    await release();
    await Promise.all([...Array.from({ length: 12 }, () => publisher.wake()), runDurableObjectAlarm(publisher)]);
    await settleSite();
    expect((await versions()) - before).toBe(1);
    expect(await visit("/woken-often")).toBe(200);
  });

  it("brings everything published at once to the site", async () => {
    const slugs = Array.from({ length: 8 }, (_, n) => `at-once-${n}`);
    await Promise.all(slugs.map((slug) => publishEntry(cookie, "post", slug)));
    await settleSite();
    expect(await Promise.all(slugs.map((slug) => visit(`/${slug}`)))).toEqual(slugs.map(() => 200));
    expect(await openJobs()).toBe(0);
  });

  it("ends with the last of several saves, never an older one", async () => {
    let newest = 0;
    for (const title of ["One", "Two", "Three", "Four"]) {
      await setTitle(title);
      const { generation } = await live();
      expect(generation).toBeGreaterThanOrEqual(newest);
      newest = generation;
    }
    await settleSite();
    expect(await titleSeen()).toContain("Four");
  });

  it("lets Make live win over a build that was cut short, and shows nothing of that build", async () => {
    await setTitle("Kept version");
    await settleSite();
    const { versionId: kept } = await live();
    await setTitle("Newer title");
    await settleSite();
    // Too little time to draw every page: the build stops part way, with the site as it was.
    Object.assign(PUBLISH, { drawMs: 0 });
    const release = await holdPublisher();
    await setTitle("Half drawn");
    await release();
    await publisher.wake();
    await runDurableObjectAlarm(publisher);
    await idle();
    expect(await titleSeen()).toContain("Newer title");
    Object.assign(PUBLISH, { drawMs: 15_000 });
    expect((await call(`/ctrl/api/site-versions/${kept}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect(await titleSeen()).toContain("Kept version");
    expect(await openJobs()).toBe(0);
  });
});
