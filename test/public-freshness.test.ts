// Once an answer says a change is live, every new request gets it, wherever it is answered. Two copies of the Worker
// code stand for two of Cloudflare's locations: each has its own memory, and both are warm before anything changes.
// They share this machine's storage, so the distance between real locations is not part of these tests.

import { env } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type LivePointer, POINTER_KEY } from "../src/publisher/pointer";
import type { Publisher } from "../src/publisher/publisher";
import { plain } from "./body";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

type Location = (path: string, headers?: Record<string, string>) => Promise<Response>;

/** The Worker's request code with a memory of its own. */
async function newLocation(): Promise<Location> {
  vi.resetModules();
  const { handleRequest } = await import("../src/app");
  return (path, headers = {}) => handleRequest(new Request(env.SITE_ORIGIN + path, { headers: { "CF-Connecting-IP": "2001:db8::1", ...headers }, redirect: "manual" }), env, createExecutionContext());
}

let cookie = "";
let near: Location;
let far: Location;
/** Two that answer nothing before the test that uses them. */
let unused: Location[];
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
const pointer = async (): Promise<LivePointer> => (await (await env.MEDIA.get(POINTER_KEY))!.json()) as LivePointer;

async function edit(id: string, change: Record<string, unknown>): Promise<void> {
  const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number; title: string; slug: string } };
  const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title: entry.title, slug: entry.slug, body_json: plain("Some words here."), ...change } });
  const { version } = (await saved.json()) as { version: number };
  expect(await (await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version } })).json()).toMatchObject({ live: true });
}

/** Reads each address at both locations, so both hold everything they are going to hold. */
async function warm(...paths: string[]): Promise<Map<string, string>> {
  const etags = new Map<string, string>();
  for (const path of paths) {
    await far(path);
    const response = await near(path);
    etags.set(path, response.headers.get("ETag") ?? "");
    await response.body?.cancel();
  }
  return etags;
}

beforeAll(async () => {
  // Before anything reaches the Publisher: loading the code again restarts it.
  [near, far, ...unused] = [await newLocation(), await newLocation(), await newLocation(), await newLocation()];
  cookie = await signedInAs("freshness@example.com", "owner");
  await publishEntry(cookie, "post", "fresh-first");
  await settleSite();
});

describe("a visitor at a location that already showed the site", () => {
  it("gets an edited post and the lists it is in, with the ETag it was given before", async () => {
    const id = await publishEntry(cookie, "post", "fresh-edit");
    await settleSite();
    const etags = await warm("/", "/blog", "/fresh-edit", "/rss.xml");
    await edit(id, { title: "Edited everywhere" });
    for (const visit of [near, far])
      for (const [path, etag] of etags) {
        const response = await visit(path, { "If-None-Match": etag });
        expect(response.status, path).toBe(200);
        expect(await response.text(), path).toContain("Edited everywhere");
      }
    await settleSite();
  });

  it("no longer gets a page that was taken off the site, nor finds it by searching", async () => {
    const id = await publishEntry(cookie, "post", "fresh-removed");
    await settleSite();
    const etags = await warm("/", "/fresh-removed", "/search?q=fresh-removed");
    expect(await (await far("/search?q=fresh-removed")).text()).toContain('href="/fresh-removed"');
    const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
    expect((await call(`/ctrl/api/entries/${id}/unpublish`, { cookie, body: { version: entry.version } })).status).toBe(200);
    // The answer to Unpublish does not wait for the site, so the change is live once its job is done.
    await settleSite();
    for (const visit of [near, far]) {
      expect((await visit("/fresh-removed", { "If-None-Match": etags.get("/fresh-removed")! })).status).toBe(404);
      expect(await (await visit("/", { "If-None-Match": etags.get("/")! })).text()).not.toContain("fresh-removed");
      expect(await (await visit("/search?q=fresh-removed")).text()).not.toContain('href="/fresh-removed"');
    }
    await settleSite();
  });

  it("is sent from a post's old address to its new one", async () => {
    const id = await publishEntry(cookie, "post", "fresh-old-address");
    await settleSite();
    await warm("/fresh-old-address", "/fresh-new-address");
    await edit(id, { slug: "fresh-new-address" });
    for (const visit of [near, far]) {
      const moved = await visit("/fresh-old-address");
      expect([moved.status, moved.headers.get("Location")]).toEqual([301, "/fresh-new-address"]);
      expect((await visit("/fresh-new-address")).status).toBe(200);
    }
    await settleSite();
  });

  it("finds the admin at its new address only", async () => {
    await warm("/ctrl");
    const { settings } = (await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: { security: Record<string, unknown> } };
    await env.DB.prepare("UPDATE reader_head SET admin='/desk'").run();
    try {
      expect(settings.security.adminPath).toBe("/ctrl");
      for (const visit of [near, far]) expect([(await visit("/desk")).status, (await visit("/ctrl")).status]).toEqual([200, 404]);
    } finally {
      await env.DB.prepare("UPDATE reader_head SET admin='/ctrl'").run();
    }
  });
});

describe("the legacy live pointer before D1 cutover", () => {
  beforeAll(async () => { await settleSite(); await env.DB.prepare("DELETE FROM reader_head").run(); });
  const pointerReads = async (visit: Location, path: string): Promise<number> => {
    const get = vi.spyOn(env.MEDIA, "get");
    try {
      await (await visit(path)).body?.cancel();
      return get.mock.calls.filter(([key]) => key === POINTER_KEY).length;
    } finally {
      get.mockRestore();
    }
  };

  it("is read once for a request whose answer depends on it, and never for a file named by its content", async () => {
    const page = await (await near("/fresh-first")).text();
    const stylesheet = /<link rel="stylesheet" href="([^"]+)"/.exec(page)![1]!;
    for (const path of ["/", "/fresh-first", "/nothing-here", "/search", "/search?q=fresh", "/rss.xml", "/fresh-first/", "/ctrl"]) expect(await pointerReads(near, path), path).toBe(1);
    for (const path of [stylesheet, "/media/library/none.jpg"]) expect(await pointerReads(near, path), path).toBe(0);
  });

  it("answers a stylesheet of the version before at a location that never showed the site", async () => {
    const stylesheet = /<link rel="stylesheet" href="([^"]+)"/.exec(await (await near("/")).text())![1]!;
    const cold = unused.pop()!;
    const response = await cold(stylesheet);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("immutable");
  });

  it("keeps showing the last complete version while storage does not answer for it, and records that", async () => {
    await warm("/fresh-first");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const get = env.MEDIA.get.bind(env.MEDIA);
    const broken = vi.spyOn(env.MEDIA, "get").mockImplementation(((key: string, ...rest: []) => (key === POINTER_KEY ? Promise.reject(new Error("R2 is unavailable")) : get(key, ...rest))) as typeof env.MEDIA.get);
    try {
      expect((await near("/fresh-first")).status).toBe(200);
      expect(String(logged.mock.calls)).toContain("live_pointer_read_failed");
      const cold = unused.pop()!;
      const refused = await cold("/fresh-first");
      expect([refused.status, refused.headers.get("Retry-After")]).toEqual([503, "30"]);
    } finally {
      broken.mockRestore();
      logged.mockRestore();
    }
  });

  it("is never replaced by an older one whose read ends later", async () => {
    const { livePointer } = await import("../src/publisher/pointer");
    const newest = await pointer();
    const older: LivePointer = { ...newest, generation: newest.generation - 1, versionId: "older-version", activationId: "older" };
    const answer = (value: LivePointer) => ({ json: async () => value }) as unknown as R2ObjectBody;
    let endLateRead: (object: R2ObjectBody) => void = () => undefined;
    const get = vi.spyOn(env.MEDIA, "get");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      get.mockImplementationOnce((() => new Promise((resolve) => (endLateRead = resolve))) as unknown as typeof env.MEDIA.get);
      const late = livePointer(env);
      get.mockImplementationOnce((async () => answer(newest)) as unknown as typeof env.MEDIA.get);
      expect((await livePointer(env)).activationId).toBe(newest.activationId);
      endLateRead(answer(older));
      expect((await late).activationId).toBe(newest.activationId);
      get.mockRejectedValueOnce(new Error("R2 is unavailable"));
      expect((await livePointer(env)).activationId).toBe(newest.activationId);
    } finally {
      get.mockRestore();
      logged.mockRestore();
    }
  });
});

describe("switching the site to a new version", () => {
  /** Publishes a post while the Publisher's own write of the pointer goes as `write` says. */
  async function publishWith(slug: string, write: (put: (instead?: string) => Promise<R2Object | null>, attempt: number) => Promise<R2Object | null>): Promise<{ attempts: number; activations: number; job: unknown }> {
    let attempts = 0;
    let undo: () => void = () => undefined;
    const before = await pointer();
    await runInDurableObject(publisher(), (instance: Publisher) => {
      const bucket = (instance as unknown as { env: Env }).env.MEDIA;
      const put = bucket.put.bind(bucket) as (...args: unknown[]) => Promise<R2Object | null>;
      const spy = vi.spyOn(bucket, "put").mockImplementation(((...args: unknown[]) => (args[0] === POINTER_KEY ? write((instead) => (instead ? put(POINTER_KEY, instead) : put(...args)), ++attempts) : put(...args))) as typeof bucket.put);
      undo = () => spy.mockRestore();
    });
    try {
      const id = await publishEntry(cookie, "post", slug);
      await settleSite();
      const job = await env.DB.prepare("SELECT status, attempts FROM publish_jobs WHERE entry_id = ?").bind(id).first();
      return { attempts, activations: (await pointer()).generation - before.generation, job };
    } finally {
      undo();
    }
  }
  const live = { status: "done", attempts: 0 };

  it("counts a write that was made but not answered as made, and makes it once", async () => {
    const result = await publishWith("switch-unanswered", async (put, attempt) => {
      const written = await put();
      if (attempt === 1) throw new Error("Network connection lost.");
      return written;
    });
    expect(result).toEqual({ attempts: 1, activations: 1, job: live });
    expect((await near("/switch-unanswered")).status).toBe(200);
  });

  it("tries again after a write that was refused for a moment", async () => {
    const result = await publishWith("switch-refused", async (put, attempt) => {
      if (attempt < 3) throw new Error("Reduce your concurrent request rate for the same object.");
      return put();
    });
    expect(result).toEqual({ attempts: 3, activations: 1, job: live });
  });

  it("builds on top of a version that went live meanwhile", async () => {
    let theirs = 0;
    const result = await publishWith("switch-conflict", async (put, attempt) => {
      if (attempt === 1) {
        const current = await pointer();
        theirs = current.generation + 1;
        await put(JSON.stringify({ ...current, generation: theirs, activationId: "somebody-else" }));
      }
      return put();
    });
    expect(result).toEqual({ attempts: 2, activations: 2, job: live });
    expect((await pointer()).generation).toBe(theirs + 1);
  });

  it("finishes the records of a switch when the Publisher stopped right after it", async () => {
    const id = await publishEntry(cookie, "post", "switch-stopped");
    await settleSite();
    const current = await pointer();
    // As it is left by a stop between the write to R2 and everything after it.
    await env.DB.batch([
      env.DB.prepare("UPDATE site_versions SET status = 'building', live_at = NULL WHERE id = ?").bind(current.versionId),
      env.DB.prepare("UPDATE publish_jobs SET status = 'building' WHERE entry_id = ?").bind(id),
    ]);
    await runInDurableObject(publisher(), (_instance: Publisher, state) => {
      const activation = state.storage.kv.get<{ appliedSeq: number }>("activation")!;
      state.storage.kv.delete("activation");
      state.storage.kv.put("switching", { versionId: current.versionId, generation: current.generation, activationId: current.activationId, appliedSeq: activation.appliedSeq });
    });
    await settleSite();
    expect((await pointer()).activationId).toBe(current.activationId);
    expect(await env.DB.prepare("SELECT status FROM site_versions WHERE id = ?").bind(current.versionId).first("status")).toBe("live");
    expect(await env.DB.prepare("SELECT status FROM publish_jobs WHERE entry_id = ?").bind(id).first("status")).toBe("done");
  });
});
