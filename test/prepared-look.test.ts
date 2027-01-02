// Preparing a look writes only its immutable assets. Saving never writes the site’s HTML. Until then
// visitors see none of it, and a save by anybody else goes first.

import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PUBLISH } from "../src/config";
import type { Section, SettingsGroups } from "../src/db/settings";
import { randomId } from "../src/lib/crypto";
import * as design from "../src/publisher/design";
import * as serve from "../src/publisher/serve";
import { publisherStub } from "../src/publisher/ops";
import { POINTER_KEY } from "../src/publisher/pointer";
import type { Publisher } from "../src/publisher/publisher";
import { OBJECT_PREFIX } from "../src/publisher/version";
import { manifestFor } from "../themes/manifests";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

const publisher = publisherStub(env);
let cookie = "";
const appearance = async () => (await (await call("/ctrl/api/appearance", { cookie })).json()) as { appearance: SettingsGroups["appearance"]; sections: Section[] };
const live = async () => ((await (await env.MEDIA.get(POINTER_KEY))!.json()) as { versionId: string }).versionId;
const candidate = () => runInDurableObject(publisher, (_, state) => state.storage.kv.get<{ draft: { id: string; revision: number } }>("candidate"));
const drawnFiles = () => runInDurableObject(publisher, (_, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM drawn_files").one().n);

/** What Use this theme leaves in the draft. */
async function lookIn(theme: "journal" | "night" | "wall" | "folio", extra: object = {}) {
  const { appearance: current, sections } = await appearance();
  const { accents, fonts, defaultMode } = manifestFor(theme);
  const { styles: _styles, themeOptions: _options, ...rest } = current;
  const [layout] = manifestFor(theme).layouts;
  return { appearance: { ...rest, theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0], ...extra }, sections: sections.map((section) => ({ ...section, layout: layout!.id, layoutOptions: {} })) };
}
type Look = Awaited<ReturnType<typeof lookIn>>;

async function tryLook(look: Look, draft = randomId()): Promise<string> {
  const answer = await call(`/ctrl/api/appearance/preview/${draft}`, { method: "PUT", cookie, body: { ...look, menus: { header: [], footer: [] } } });
  expect(answer.status).toBe(200);
  const { revision } = (await answer.json()) as { revision: number };
  // The Publisher hears of the look after the answer is sent.
  await vi.waitFor(async () => expect((await candidate())?.draft).toEqual({ id: draft, revision }));
  return draft;
}
/** Lets the look rest and the Publisher draw it. */
async function drawTried(): Promise<void> {
  await runInDurableObject(publisher, async (instance: Publisher, state) => {
    // A run the publish queue started holds the lease, and alarm() then draws nothing, so that run ends first.
    while (await instance.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
    const waiting = state.storage.kv.get<{ due: number }>("candidate");
    if (waiting) state.storage.kv.put("candidate", { ...waiting, due: Date.now() });
    await instance.alarm();
  });
  while (await publisher.publishing()) await new Promise((resolve) => setTimeout(resolve, 5));
}
/** Saves the look and answers which page objects the save had to store. */
async function saveLook(look: Look): Promise<string[]> {
  const storing = vi.spyOn(env.MEDIA, "put");
  expect((await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { ...look.appearance, sections: look.sections, menus: { header: { items: [] }, footer: { items: [] } } } })).status).toBe(200);
  await settleSite();
  expect((await appearance()).appearance.theme).toBe(look.appearance.theme);
  // The site version's list is new with every version, and is stored as JSON beside the pages.
  const isPage = ([key, , options]: (typeof storing.mock.calls)[number]) => key.startsWith(OBJECT_PREFIX) && (options?.httpMetadata as R2HTTPMetadata | undefined)?.contentType !== "application/json";
  const stored = storing.mock.calls.filter(isPage).map(([key]) => key);
  storing.mockRestore();
  return stored;
}

beforeAll(async () => {
  cookie = await signedInAs("prepared-look@example.com", "owner");
  for (let post = 0; post < 12; post++) await publishEntry(cookie, "post", `ahead-${post}`);
  await settleSite();
});

afterEach(async () => {
  Object.assign(PUBLISH, { drawMs: 15_000, prepareAfterMs: 1_500, preparedPerHour: 12 });
  await runInDurableObject(publisher, (_, state) => void (state.storage.kv.delete("candidate"), state.storage.kv.delete("prepared-looks")));
});

describe("a look that is being tried", () => {
  it("is drawn before it is saved, and the save stores no page", async () => {
    const before = await live();
    const look = await lookIn("journal");
    await tryLook(look);
    await drawTried();
    expect(await candidate()).toBeUndefined();
    // Nothing of it is on the site, and no site version was made.
    expect(await live()).toBe(before);
    expect(await (await call("/ahead-1")).text()).not.toContain('data-theme="journal"');
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM site_versions WHERE status != 'replaced' AND status != 'live'").first("n")).toBe(0);

    const ready = await runInDurableObject(publisher, (_, state) => state.storage.kv.get<design.PreparedDesign>("prepared-design"));
    expect(ready?.validated).toBeTruthy();
    const prepare = vi.spyOn(design, "prepareDesign");
    const validate = vi.spyOn(serve, "validateDesign");
    try {
      expect(await saveLook(look)).toEqual([]);
      expect(prepare).not.toHaveBeenCalled();
      expect(validate.mock.calls.length).toBe(0);
    } finally {
      prepare.mockRestore();
      validate.mockRestore();
    }
    expect(await live()).not.toBe(before);
  });

  it("includes what was published after it was drawn", async () => {
    const look = await lookIn("night");
    await tryLook(look);
    await drawTried();
    await publishEntry(cookie, "post", "after-the-look");
    await settleSite();
    const validate = vi.spyOn(serve, "validateDesign");
    try {
      expect(await saveLook(look)).toEqual([]);
      expect(validate).toHaveBeenCalledOnce();
    } finally {
      validate.mockRestore();
    }
    expect((await call("/after-the-look")).status).toBe(200);
  });

  it("is only the last of several quick choices", async () => {
    const draft = randomId();
    await tryLook(await lookIn("wall"), draft);
    const first = await drawnFiles();
    // Asked for again before it rested: the alarm finds it is not due and draws nothing.
    await runDurableObjectAlarm(publisher);
    expect(await drawnFiles()).toBe(first);
    const last = await lookIn("folio");
    await tryLook(last, draft);
    await drawTried();
    expect(await saveLook(last)).toEqual([]);
    const cold = await saveLook(await lookIn("wall"));
    expect(cold.length).toBeGreaterThan(0);
    expect(cold.length).toBeLessThan(12);
  });

  it("is dropped with its draft", async () => {
    const draft = await tryLook(await lookIn("journal", { footerText: "Given up" }));
    await call(`/ctrl/api/appearance/preview/${draft}`, { method: "DELETE", cookie });
    const before = await drawnFiles();
    await drawTried();
    expect(await candidate()).toBeUndefined();
    expect(await drawnFiles()).toBe(before);
  });

  it("goes on over several runs, and makes way for a save", async () => {
    Object.assign(PUBLISH, { drawMs: 0 });
    const look = await lookIn("journal", { footerText: "In parts", styles: { light: { palette: { page: "#ABCDAB" }, parts: {} } } });
    await tryLook(look);
    const before = await drawnFiles();
    await drawTried();
    const partly = await drawnFiles();
    expect(partly).toBeGreaterThan(before);
    // All other assets may already be present. A single stylesheet can finish in one run.
    await publishEntry(cookie, "post", "goes-first");
    Object.assign(PUBLISH, { drawMs: 15_000 });
    await settleSite();
    expect((await call("/goes-first")).status).toBe(200);
    await drawTried();
    expect(await candidate()).toBeUndefined();
    // At most what the new post changed, when the look was drawn before it.
    expect((await saveLook(look)).length).toBeLessThan(16);
  });

  it("is not drawn past the number for an hour, and the save still works", async () => {
    Object.assign(PUBLISH, { preparedPerHour: 1 });
    await tryLook(await lookIn("night", { footerText: "First" }));
    await drawTried();
    const second = await lookIn("night", { footerText: "Second", styles: { dark: { palette: { page: "#171729" }, parts: {} } } });
    await tryLook(second);
    const before = await drawnFiles();
    await drawTried();
    expect(await drawnFiles()).toBe(before);
    expect(await candidate()).toBeUndefined();
    expect((await saveLook(second)).length).toBe(1);
    expect(await (await call("/ahead-2")).text()).toContain("Second");
  });

  it("is drawn at once when it was chosen, without the rest and past the number for an hour", async () => {
    Object.assign(PUBLISH, { prepareAfterMs: 600_000, preparedPerHour: 0 });
    const draft = await tryLook(await lookIn("night", { footerText: "Looked at" }));
    const before = await drawnFiles();
    // A delayed cleanup alarm must not hold up an explicitly chosen theme.
    await runInDurableObject(publisher, (_, state) => state.storage.setAlarm(Date.now() + 120_000));
    // The same person then chooses it. The Publisher must start by itself.
    const chosen = await lookIn("folio", { footerText: "Chosen", styles: { light: { palette: { page: "#FFCAAB" }, parts: {} } } });
    expect((await call(`/ctrl/api/appearance/preview/${draft}`, { method: "PUT", cookie, body: { ...chosen, menus: { header: [], footer: [] }, chosen: true } })).status).toBe(200);
    await vi.waitFor(async () => expect(await candidate()).toBeUndefined(), 10_000);
    expect(await drawnFiles()).toBeGreaterThan(before);
    expect(await saveLook(chosen)).toEqual([]);
  });

  it("leaves a failed backup's retry alarm alone when a theme is chosen", async () => {
    await settleSite();
    const job = await env.DB.prepare("SELECT id FROM publish_jobs WHERE status='done' AND attempts=0 LIMIT 1").first<string>("id");
    expect(job).toBeTruthy();
    await env.DB.prepare("UPDATE publish_jobs SET status='waiting',attempts=1 WHERE id=?").bind(job).run();
    try {
      await runInDurableObject(publisher, async (instance: Publisher, state) => {
        const retryAt = Date.now() + 120_000;
        await state.storage.setAlarm(retryAt);
        try {
          await instance.prepare("test-owner", { id: randomId(), revision: 1 }, true);
          expect(await state.storage.getAlarm()).toBe(retryAt);
        } finally {
          await state.storage.deleteAlarm();
        }
      });
    } finally {
      await env.DB.prepare("UPDATE publish_jobs SET status='done',attempts=0 WHERE id=?").bind(job).run();
    }
  });

  it("that fails to draw is reported to the log and never as a failed update", async () => {
    await tryLook(await lookIn("night", { footerText: "No storage", styles: { dark: { palette: { page: "#221139" }, parts: {} } } }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refusing = vi.spyOn(env.MEDIA, "put").mockRejectedValue(new Error("R2 is unavailable"));
    await drawTried();
    refusing.mockRestore();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("look_render_failed"));
    expect(JSON.stringify(logged.mock.calls)).not.toContain("R2 is unavailable");
    logged.mockRestore();
    expect(await candidate()).toBeUndefined();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status = 'failed' OR attempts > 0").first("n")).toBe(0);
  });
});
