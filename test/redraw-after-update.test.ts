// Published pages are stored files, so the first visit after an update of Kaku asks for them to be drawn again.

import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { version } from "../package.json";
import { forgetPointer, POINTER_KEY } from "../src/publisher/pointer";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

interface Pointer { versionId: string; activationId: string; drawnBy?: string }
const pointer = async () => (await (await env.MEDIA.get(POINTER_KEY))!.json()) as Pointer;
const redraws = async () => (await env.DB.prepare("SELECT status FROM publish_jobs WHERE idempotency_key LIKE 'redraw:%'").all<{ status: string }>()).results.map((job) => job.status);

/** Makes the live site one that another version drew, or one from before the pointer named a version. */
async function drawnBy(other: string | undefined): Promise<void> {
  const { drawnBy: _current, ...rest } = await pointer();
  await env.MEDIA.put(POINTER_KEY, JSON.stringify(other ? { ...rest, drawnBy: other } : rest));
  await forgetPointer();
}

it("draws the site again once, on the first visit after an update, and publishes no draft", async () => {
  // A new install's first build is already this version's, so visits ask for nothing.
  const cookie = await signedInAs("redraw@example.com", "owner");
  await publishEntry(cookie, "post", "before-the-update");
  await settleSite();
  const { id: draftId } = (await (await call("/ctrl/api/entries", { body: { type: "post" }, cookie })).json()) as { id: string };
  expect((await call("/before-the-update")).status).toBe(200);
  expect((await pointer()).drawnBy).toBe(version);
  expect(await redraws()).toEqual([]);

  // From an install older than the field, then from a named version, as after going back to an earlier one.
  for (const [done, other] of [undefined, "99.0.0"].entries()) {
    await drawnBy(other);
    const before = await pointer();
    const visits = await Promise.all([call("/before-the-update"), call("/"), call("/no-such-page")]);
    expect(visits.map((visit) => visit.status)).toEqual([200, 200, 404]);
    await vi.waitFor(async () => expect(await redraws()).toHaveLength(done + 1));
    await settleSite();
    expect(await redraws()).toEqual(Array.from({ length: done + 1 }, () => "done"));
    const after = await pointer();
    expect(after.drawnBy).toBe(version);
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
