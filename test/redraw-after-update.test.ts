// Published pages are stored files, so the first visit after an update of Kaku asks for them to be drawn again.

import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { RENDERER_REVISION } from "../themes/revision.generated";
import { PUBLISH } from "../src/config";
import { dispatchPublishing } from "../src/publisher/dispatch";
import { publisherStub } from "../src/publisher/ops";
import { forgetPointer, POINTER_KEY } from "../src/publisher/pointer";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

interface Pointer { versionId: string; activationId: string; drawnBy?: string }
const pointer = async () => (await (await env.MEDIA.get(POINTER_KEY))!.json()) as Pointer;
const redraws = async () => (await env.DB.prepare("SELECT status FROM publish_jobs WHERE idempotency_key LIKE 'redraw:%'").all<{ status: string }>()).results.map((job) => job.status);

/** Makes the live site one that another version drew, or one from before the pointer named a version. */
async function drawnBy(other: string | undefined): Promise<void> {
  // A 1.x installation has no active database reader yet.
  await env.DB.prepare("DELETE FROM reader_head").run();
  const { drawnBy: _current, ...rest } = await pointer();
  await env.MEDIA.put(POINTER_KEY, JSON.stringify(other ? { ...rest, drawnBy: other } : rest));
  forgetPointer();
}

it("draws the site again once, on the first visit after an update, and publishes no draft", async () => {
  // A new install's first build is already this version's, so visits ask for nothing.
  const cookie = await signedInAs("redraw@example.com", "owner");
  await publishEntry(cookie, "post", "before-the-update");
  await settleSite();
  const { id: draftId } = (await (await call("/ctrl/api/entries", { body: { type: "post" }, cookie })).json()) as { id: string };
  expect((await call("/before-the-update")).status).toBe(200);
  expect((await pointer()).drawnBy).toBe(RENDERER_REVISION);
  expect(await redraws()).toEqual([]);

  // From an install older than the field, then from a named version, as after going back to an earlier one.
  for (const [done, other] of [undefined, "1.2.0"].entries()) {
    await drawnBy(other);
    const before = await pointer();
    const visits = await Promise.all([call("/before-the-update"), call("/"), call("/no-such-page")]);
    expect(visits.map((visit) => visit.status)).toEqual([200, 200, 404]);
    await vi.waitFor(async () => expect(await redraws()).toHaveLength(done + 1));
    await settleSite();
    expect(await redraws()).toEqual(Array.from({ length: done + 1 }, () => "done"));
    const after = await pointer();
    expect(after.drawnBy).toBe(RENDERER_REVISION);
    expect(after.versionId).not.toBe(before.versionId);
    expect((await call("/before-the-update")).status).toBe(200);
  }
  expect(await redraws()).toHaveLength(2);
  expect(await env.DB.prepare("SELECT status FROM entries WHERE id = ?").bind(draftId).first("status")).toBe("draft");
});

it("still answers the visit when the redraw cannot be recorded", async () => {
  await drawnBy("99.0.0");
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const batch = vi.spyOn(env.DB, "batch").mockRejectedValue(new Error("D1 is unavailable"));
  try {
    expect((await call("/before-the-update")).status).toBe(200);
    await vi.waitFor(() => expect(String(logged.mock.calls)).toContain("redraw_request_failed"));
  } finally {
    batch.mockRestore();
    logged.mockRestore();
  }
});

describe("a redraw that fails", () => {
  const MINUTE = 60_000;
  const job = () => env.DB.prepare("SELECT status, attempts FROM publish_jobs WHERE idempotency_key LIKE 'redraw:%' ORDER BY op_seq DESC LIMIT 1").first<{ status: string; attempts: number }>();
  /** The minutes until the Publisher wakes by itself, or null when nothing is scheduled. */
  const nextTry = () => runInDurableObject(publisherStub(env), async (_, state) => {
    const alarm = await state.storage.getAlarm();
    return alarm === null ? null : Math.round((alarm - Date.now()) / MINUTE);
  });
  /** Runs `during` while the Publisher cannot write to storage. */
  async function withoutStorage(during: () => Promise<void>): Promise<void> {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const put = vi.spyOn(env.MEDIA, "put").mockRejectedValue(new Error("R2 is unavailable"));
    try {
      await during();
    } finally {
      put.mockRestore();
      logged.mockRestore();
    }
  }
  const ago = (minutes: number) => env.DB.prepare("UPDATE publish_jobs SET created_at = ?, updated_at = ? WHERE idempotency_key LIKE 'redraw:%'").bind(...Array.from({ length: 2 }, () => new Date(Date.now() - minutes * MINUTE).toISOString())).run();
  const stage = async (cookie: string) => ((await (await call("/ctrl/api/update-stage", { cookie })).json()) as { stage: string }).stage;
  let cookie = "";
  beforeAll(async () => {
    cookie = await signedInAs("redraw-fails@example.com", "owner");
  });

  it("is tried again by itself, with growing pauses, while visitors keep the last good site", async () => {
    await ago(60);
    await drawnBy("0.9.0");
    await withoutStorage(async () => {
      expect((await call("/before-the-update")).status).toBe(200);
      await vi.waitFor(async () => expect(await job()).toEqual({ status: "waiting", attempts: 1 }));
      const pauses = [await nextTry()];
      for (let attempt = 2; attempt < PUBLISH.redrawAttempts; attempt += 1) {
        await runDurableObjectAlarm(publisherStub(env));
        pauses.push(await nextTry());
      }
      expect(pauses).toEqual([1, 2, 5, 15, 60, 240]);
      // The cron leaves the pause alone, and nothing anybody saved is waiting.
      await dispatchPublishing(env, false);
      expect(await nextTry()).toBe(240);
      expect(await stage(cookie)).toBe("live");
      expect((await call("/before-the-update")).status).toBe(200);
    });
    // Storage is back: the next try needs neither a visit nor a publish.
    await runDurableObjectAlarm(publisherStub(env));
    await settleSite();
    expect((await job())!.status).toBe("done");
    expect((await pointer()).drawnBy).toBe(RENDERER_REVISION);
  });

  it("gives up in the end, says so, and Retry starts it again", async () => {
    await ago(60);
    await drawnBy("0.8.0");
    await withoutStorage(async () => {
      await call("/");
      await vi.waitFor(async () => expect((await job())!.attempts).toBe(1));
      for (let attempt = 2; attempt <= PUBLISH.redrawAttempts; attempt += 1) await runDurableObjectAlarm(publisherStub(env));
      expect(await job()).toEqual({ status: "failed", attempts: PUBLISH.redrawAttempts });
      expect(await nextTry()).toBeNull();
      expect(await stage(cookie)).toBe("failed");
      // Another visit does not start it over.
      await call("/");
      expect((await job())!.status).toBe("failed");
    });
    expect((await call("/ctrl/api/dashboard/retry", { method: "POST", cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect([(await job())!.status, await stage(cookie), (await pointer()).drawnBy]).toEqual(["done", "live", RENDERER_REVISION]);
  });

  it("is asked for a few times at most while two versions of Kaku answer side by side", async () => {
    await ago(60);
    const before = (await redraws()).length;
    for (let turn = 0; turn < PUBLISH.redrawsPerWindow + 2; turn += 1) {
      await drawnBy(`other-${turn}`);
      await call("/");
      await settleSite();
    }
    expect((await redraws()).length - before).toBe(PUBLISH.redrawsPerWindow);
  });
});
