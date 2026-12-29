// A change is on the site when the admin says it is. Publishing wakes the Publisher itself, without waiting for the
// queue, and the answer says whether visitors get it yet. A Worker that still holds the earlier pointer never answers
// that a page just published is missing, and shows people who are signed in the newest version.

import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PUBLISH } from "../src/config";
import { forgetPointer, type LivePointer, POINTER_KEY } from "../src/publisher/pointer";
import { plain } from "./body";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));
const pointer = async (): Promise<LivePointer> => (await (await env.MEDIA.get(POINTER_KEY))!.json()) as LivePointer;

/** Creates and saves an entry, and returns what publishing it takes. */
async function ready(slug: string): Promise<{ id: string; version: number }> {
  const { id } = (await (await call("/ctrl/api/entries", { cookie, body: { type: "post" } })).json()) as { id: string };
  const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: 1, title: `Title ${slug}`, slug, body_json: plain("Some words here.") } });
  return { id, version: ((await saved.json()) as { version: number }).version };
}
const publish = async ({ id, version }: { id: string; version: number }) => (await (await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version } })).json()) as { live?: boolean };

/** Leaves this location with the pointer it had before the latest switch, as a Worker elsewhere holds it for up to 30 seconds. */
async function holdEarlier(earlier: LivePointer): Promise<void> {
  await forgetPointer();
  const headers = { "Content-Type": "application/json", "Cache-Control": "max-age=30", "X-Kaku-Expires": String(Date.now() + 30_000) };
  await caches.default.put("https://kaku.internal/site/live.json", new Response(JSON.stringify(earlier), { headers }));
}

beforeAll(async () => {
  cookie = await signedInAs("publish-speed@example.com", "owner");
  await publishEntry(cookie, "post", "speed-first");
  await settleSite();
});

describe("publishing", () => {
  it("is on the site when the answer says so, with the queue down", async () => {
    const send = vi.spyOn(env.PUBLISH_QUEUE, "send").mockRejectedValue(new Error("queue down"));
    try {
      const entry = await ready("speed-direct");
      expect((await publish(entry)).live).toBe(true);
      expect((await call("/speed-direct")).status).toBe(200);
    } finally {
      send.mockRestore();
    }
    await settleSite();
  });

  it("goes live on the first attempt where the location's cache cannot be cleared", async () => {
    const refuse = vi.spyOn(caches.default, "delete").mockRejectedValue(new Error("Unable to delete cached response."));
    try {
      const entry = await ready("speed-no-cache");
      expect((await publish(entry)).live).toBe(true);
      expect(refuse).toHaveBeenCalled();
      const job = await env.DB.prepare("SELECT status, attempts FROM publish_jobs WHERE entry_id = ?").bind(entry.id).first();
      expect(job).toEqual({ status: "done", attempts: 0 });
    } finally {
      refuse.mockRestore();
    }
    await settleSite();
  });

  it("says so when it is not on the site yet, after a bounded wait", async () => {
    const release = await holdPublisher();
    const entry = await ready("speed-held");
    const startedAt = Date.now();
    expect((await publish(entry)).live).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(PUBLISH.liveWaitMs + 1500);
    await release();
    await settleSite();
    expect((await call("/speed-held")).status).toBe(200);
  });

  it("is not held back by a retry that waits for its time", async () => {
    await runInDurableObject(publisher(), (_instance, state) => state.storage.setAlarm(Date.now() + 60_000));
    const entry = await ready("speed-after-retry");
    expect((await publish(entry)).live).toBe(true);
    await settleSite();
  });

  it("starts a run when an overdue alarm was lost", async () => {
    // The runtime can lose an alarm that storage still names, and nothing but a new one starts a run then.
    await runInDurableObject(publisher(), (_instance, state) => void Object.defineProperty(state.storage, "getAlarm", { configurable: true, value: async () => Date.now() - 60_000 }));
    try {
      expect((await publish(await ready("speed-lost-alarm"))).live).toBe(true);
    } finally {
      await runInDurableObject(publisher(), (_instance, state) => void Reflect.deleteProperty(state.storage, "getAlarm"));
    }
    await settleSite();
  });
});

describe("a Worker that holds the earlier pointer", () => {
  it("answers a page published since, and keeps answering what is really missing with 404", async () => {
    const earlier = await pointer();
    await publishEntry(cookie, "post", "speed-elsewhere");
    await settleSite();
    await holdEarlier(earlier);
    await call("/");
    await new Promise((resolve) => setTimeout(resolve, PUBLISH.missingPageRereadMs));
    expect((await call("/speed-elsewhere")).status).toBe(200);
    expect((await call("/speed-nowhere")).status).toBe(404);
  });

  it("shows someone signed in the newest version", async () => {
    const earlier = await pointer();
    const title = `Newest ${Date.now()}`;
    expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie, body: { title } })).status).toBe(200);
    await settleSite();
    await holdEarlier(earlier);
    expect(await (await call("/")).text()).not.toContain(title);
    expect(await (await call("/", { cookie })).text()).toContain(title);
  });
});

it("leaves no run behind", async () => {
  await runDurableObjectAlarm(publisher());
});
