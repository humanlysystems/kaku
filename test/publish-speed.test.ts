// A change is on the site when the admin says it is. Publishing wakes the Publisher itself, without waiting for the
// queue, and the answer says whether visitors get it yet. What visitors at other locations get is in
// test/public-freshness.test.ts.

import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PUBLISH } from "../src/config";
import { plain } from "./body";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

let cookie = "";
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));

/** Creates and saves an entry, and returns what publishing it takes. */
async function ready(slug: string): Promise<{ id: string; version: number }> {
  const { id } = (await (await call("/ctrl/api/entries", { cookie, body: { type: "post" } })).json()) as { id: string };
  const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: 1, title: `Title ${slug}`, slug, body_json: plain("Some words here.") } });
  return { id, version: ((await saved.json()) as { version: number }).version };
}
const publish = async ({ id, version }: { id: string; version: number }) => (await (await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version } })).json()) as { live?: boolean };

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

  it("serves the committed post even when the backup publisher is held", async () => {
    const release = await holdPublisher();
    const entry = await ready("speed-held");
    const startedAt = Date.now();
    expect((await publish(entry)).live).toBe(true);
    expect((await call("/speed-held")).status).toBe(200);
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

it("leaves no run behind", async () => {
  await runDurableObjectAlarm(publisher());
});
