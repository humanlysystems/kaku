import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { EntryRow } from "../src/content/entries";
import { cancelSchedule, publishNow, schedule, unpublish } from "../src/content/publish";
import { runCron } from "../src/cron";
import { recordOp } from "../src/publisher/ops";
import { MANIFESTS } from "../themes/manifests";
import { forgetPointer } from "../src/publisher/pointer";
import { forgetLists } from "../src/publisher/serve";
import { call, settleSite as settle, signedInAs } from "./helpers";
import { heading, link, paragraph, plain, stored } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));

interface Draft {
  id: string;
  version: number;
}

async function draft(cookie: string, title: string, slug: string, body = "Some words here.", extra: Record<string, unknown> = {}): Promise<Draft> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title, slug, body_json: body.startsWith("{") ? body : plain(body), excerpt: `About ${title}`, tags: ["walking"], ...extra } });
  expect(saved.status).toBe(200);
  return { id, version: (await json<{ version: number }>(saved)).version };
}

async function publish(cookie: string, post: Draft, scheduledFor?: string): Promise<Draft> {
  const response = await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version, ...(scheduledFor ? { scheduledFor } : {}) } });
  expect(response.status).toBe(200);
  return { id: post.id, version: (await json<{ version: number }>(response)).version };
}

describe("publishing", () => {
  it("builds a site version and serves the post, its lists and generated files", async () => {
    const cookie = await signedInAs("pub-owner@example.com", "owner");
    const post = await draft(cookie, "Field notes", "field-notes", stored(heading("Field notes"), paragraph("A walk with ", link("a link", "https://example.com"), ".")));
    await publish(cookie, post);
    await settle();

    const page = await call("/field-notes");
    expect(page.status).toBe(200);
    expect(page.headers.get("Cache-Control")).toBe("no-cache");
    const html = await page.text();
    expect(html).toContain("Field notes");
    expect(html).toContain('rel="noopener"');
    const etag = page.headers.get("ETag") ?? "";
    const again = await exports.default.fetch(`${env.SITE_ORIGIN}/field-notes`, { headers: { "If-None-Match": etag } });
    expect(again.status).toBe(304);

    expect(await (await call("/blog")).text()).toContain("Field notes");
    expect(await (await call("/tag/walking")).text()).toContain("Field notes");
    expect(await (await call("/feed.xml")).text()).toContain("<title>Field notes</title>");
    expect(await (await call("/sitemap.xml")).text()).toContain("/field-notes</loc>");
    expect(await (await call("/llms.txt")).text()).toContain("/field-notes\nAbout Field notes");
    expect((await call("/field-notes.md")).status).toBe(404);
    expect(await (await call("/robots.txt")).text()).toContain("User-agent: GPTBot\nDisallow: /");
    const slash = await call("/field-notes/");
    expect(slash.status).toBe(301);
    expect(slash.headers.get("Location")).toBe("/field-notes");
  });

  it("keeps edits off the site until they are published, and keeps the old address as a redirect", async () => {
    const cookie = await signedInAs("pub-edit@example.com", "owner");
    let post = await publish(cookie, await draft(cookie, "Ridge walk", "ridge-walk"));
    await settle();
    const saved = await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", cookie, body: { version: post.version, title: "Ridge walk, revised", slug: "the-ridge", body_json: plain("New text") } });
    post = { id: post.id, version: (await json<{ version: number }>(saved)).version };
    await settle();
    expect(await (await call("/ridge-walk")).text()).not.toContain("revised");

    await publish(cookie, post);
    await settle();
    expect(await (await call("/the-ridge")).text()).toContain("Ridge walk, revised");
    const old = await call("/ridge-walk");
    expect(old.status).toBe(301);
    expect(old.headers.get("Location")).toBe("/the-ridge");
  });

  it("unpublishes to the theme's 404 page", async () => {
    const cookie = await signedInAs("pub-un@example.com", "owner");
    const post = await publish(cookie, await draft(cookie, "Short lived", "short-lived"));
    await settle();
    expect((await call("/short-lived")).status).toBe(200);
    const response = await call(`/ctrl/api/entries/${post.id}/unpublish`, { cookie, body: { version: post.version } });
    expect(response.status).toBe(200);
    await settle();
    const gone = await call("/short-lived");
    expect(gone.status).toBe(404);
    expect(gone.headers.get("Content-Type")).toContain("text/html");
    expect(await (await call("/feed.xml")).text()).not.toContain("Short lived");
  });

  it("publishes a schedule when it is due, and a cancelled schedule never", async () => {
    const cookie = await signedInAs("pub-sched@example.com", "owner");
    const later = new Date(Date.now() + 3_600_000).toISOString();
    let post = await publish(cookie, await draft(cookie, "Short days", "short-days"), later);
    const cancelled = await call(`/ctrl/api/entries/${post.id}/unschedule`, { cookie, body: { version: post.version } });
    expect(cancelled.status).toBe(200);
    post = { id: post.id, version: (await json<{ version: number }>(cancelled)).version };
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), post.id).run();
    await runCron(env);
    await settle();
    expect((await call("/short-days")).status).toBe(404);

    const scheduled = await publish(cookie, post, later);
    const entry = await env.DB.prepare("SELECT status FROM entries WHERE id = ?").bind(scheduled.id).first<{ status: string }>();
    expect(entry?.status).toBe("scheduled");
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), post.id).run();
    await runCron(env);
    await runCron(env);
    await settle();
    expect((await call("/short-days")).status).toBe(200);
    const late = await call(`/ctrl/api/entries/${post.id}/unschedule`, { cookie, body: { version: scheduled.version } });
    expect(late.status).toBe(409);
    // With what is live now, for the address Unpublish and Copy link name.
    expect(await json(late)).toMatchObject({ code: "already_published", status: "published", scheduledFor: null, liveCopy: { path: "/short-days" } });
  });

  it("gives a post that was live before the date it is scheduled for, and keeps the date of one that is live", async () => {
    const cookie = await signedInAs("pub-again@example.com", "owner");
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const due = new Date(Date.now() - 1000).toISOString();
    const dates = async (id: string) => {
      const row = await env.DB.prepare("SELECT e.published_at AS entry, json_extract(p.data_json, '$.published_at') AS copy FROM entries e JOIN entry_publications p ON p.id = COALESCE(e.scheduled_publication_id, e.published_publication_id) WHERE e.id = ?").bind(id).first<{ entry: string; copy: string }>();
      return [row?.entry, row?.copy];
    };
    const old = "2024-03-01T09:00:00.000Z";
    const publishOld = async (slug: string) => {
      const post = await draft(cookie, slug, slug);
      const response = await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version, publishedAt: old } });
      return { id: post.id, version: (await json<{ version: number }>(response)).version };
    };
    const back = await publishOld("back-again");
    const down = await json<{ version: number }>(await call(`/ctrl/api/entries/${back.id}/unpublish`, { cookie, body: { version: back.version } }));
    await publish(cookie, { id: back.id, version: down.version }, later);
    expect((await dates(back.id))[1]).toBe(later);
    const live = await publish(cookie, await publishOld("still-here"), later);
    expect(await dates(live.id)).toEqual([old, old]);
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id IN (?, ?)").bind(due, back.id, live.id).run();
    await runCron(env);
    await settle();
    // The date is the one in the copy visitors read, also for a schedule from an earlier version that froze another.
    expect(await dates(back.id)).toEqual([later, later]);
    expect(await dates(live.id)).toEqual([old, old]);
  });

  it("keeps a schedule that an unpublish of an earlier version left standing", async () => {
    const cookie = await signedInAs("pub-legacy@example.com", "owner");
    const live = await publish(cookie, await draft(cookie, "Legacy", "legacy-plan"));
    await publish(cookie, live, new Date(Date.now() + 3_600_000).toISOString());
    // As that version recorded it: the entry keeps its schedule.
    await env.DB.batch([
      env.DB.prepare("UPDATE entries SET status = 'scheduled', published_publication_id = NULL WHERE id = ?").bind(live.id),
      ...recordOp(env.DB, { kind: "unpublish", entryId: live.id }, `unpublish:${live.id}:legacy`, null).statements,
    ]);
    await settle();
    expect((await call("/legacy-plan")).status).toBe(404);
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), live.id).run();
    await runCron(env);
    await settle();
    expect((await call("/legacy-plan")).status).toBe(200);
  });

  it("keeps it too when its time comes before that unpublish is applied", async () => {
    const cookie = await signedInAs("pub-legacy-due@example.com", "owner");
    const live = await publish(cookie, await draft(cookie, "Legacy due", "legacy-due"));
    await publish(cookie, live, new Date(Date.now() + 3_600_000).toISOString());
    await env.DB.batch([
      env.DB.prepare("UPDATE entries SET status = 'scheduled', published_publication_id = NULL, scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), live.id),
      ...recordOp(env.DB, { kind: "unpublish", entryId: live.id }, `unpublish:${live.id}:legacy`, null).statements,
    ]);
    await runCron(env);
    await settle();
    expect((await call("/legacy-due")).status).toBe(200);
  });

  it("does not call an entry unpublished that Make live put back while its schedule was cancelled", async () => {
    const cookie = await signedInAs("pub-back@example.com", "owner");
    const live = await publish(cookie, await draft(cookie, "Back meanwhile", "back-meanwhile"));
    await settle();
    const withPost = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    const off = await json<{ version: number }>(await call(`/ctrl/api/entries/${live.id}/unpublish`, { cookie, body: { version: live.version } }));
    await settle();
    const waiting = await publish(cookie, { id: live.id, version: off.version }, new Date(Date.now() + 3_600_000).toISOString());
    const read = async () => (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(live.id).first<EntryRow>())!;
    const before = await read();
    expect((await call(`/ctrl/api/site-versions/${withPost!.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    const actor = { userId: before.created_by, userName: "Asha", ipPrefix: "", userAgent: "" };
    expect(await unpublish(env.DB, before, waiting.version, actor)).toEqual({ ok: false, reason: "stale" });
    // Read again, the same step takes it down.
    expect(await unpublish(env.DB, await read(), waiting.version, actor)).toMatchObject({ ok: true, entry: { status: "draft", scheduled_for: null } });
    await settle();
    expect((await call("/back-meanwhile")).status).toBe(404);
  });

  it("refuses a late cancel with the entry it found published", async () => {
    const cookie = await signedInAs("pub-late@example.com", "owner");
    const live = await publish(cookie, await draft(cookie, "Late cancel", "late-cancel"));
    const entry = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(live.id).first<EntryRow>())!;
    expect(await cancelSchedule(env.DB, entry, live.version, { userId: entry.created_by, userName: "Asha", ipPrefix: "", userAgent: "" })).toEqual({ ok: false, reason: "already_published", entry });
    await settle();
  });

  it("says a cancel came too late when the post goes live between its read and its change", async () => {
    const cookie = await signedInAs("pub-late-between@example.com", "owner");
    const post = await publish(cookie, await draft(cookie, "Between the two", "between-the-two"), new Date(Date.now() + 3_600_000).toISOString());
    const read = async () => (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(post.id).first<EntryRow>())!;
    const before = await read();
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), post.id).run();
    await runCron(env);
    const actor = { userId: before.created_by, userName: "Asha", ipPrefix: "", userAgent: "" };
    expect(await cancelSchedule(env.DB, before, before.version, actor)).toEqual({ ok: false, reason: "already_published", entry: await read() });
    // Someone else's save meanwhile is a conflict, as before.
    await env.DB.prepare("UPDATE entries SET version = version + 1 WHERE id = ?").bind(post.id).run();
    expect(await cancelSchedule(env.DB, before, before.version, actor)).toEqual({ ok: false, reason: "stale" });
    await settle();
  });

  it("answers a step with the entry as that step left it", async () => {
    const cookie = await signedInAs("pub-answer@example.com", "owner");
    const post = await draft(cookie, "Two at once", "two-at-once");
    const entry = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(post.id).first<EntryRow>())!;
    const outcome = await publishNow(env.DB, entry, post.version, { userId: entry.created_by, userName: "Asha", ipPrefix: "", userAgent: "" });
    expect(outcome).toMatchObject({ ok: true, version: post.version + 1, entry: { status: "published", version: post.version + 1 } });
    await settle();
  });

  it("refuses another time, or publishing now, for a post that went live since it was read", async () => {
    const cookie = await signedInAs("pub-race@example.com", "owner");
    const post = await publish(cookie, await draft(cookie, "Just in time", "just-in-time"), new Date(Date.now() + 3_600_000).toISOString());
    const readBefore = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(post.id).first<EntryRow>())!;
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), post.id).run();
    await runCron(env);
    const actor = { userId: readBefore.created_by, userName: "Asha", ipPrefix: "", userAgent: "" };
    expect(await schedule(env.DB, readBefore, readBefore.version, new Date(Date.now() + 7_200_000).toISOString(), actor)).toEqual({ ok: false, reason: "stale" });
    expect(await publishNow(env.DB, readBefore, readBefore.version, actor)).toEqual({ ok: false, reason: "stale" });
    await settle();
  });

  it("does not call scheduled changes published when someone else had cancelled them", async () => {
    const cookie = await signedInAs("pub-two@example.com", "owner");
    const live = await publish(cookie, await draft(cookie, "Two hands", "two-hands"));
    const waiting = await publish(cookie, live, new Date(Date.now() + 3_600_000).toISOString());
    const cancel = () => call(`/ctrl/api/entries/${live.id}/unschedule`, { cookie, body: { version: waiting.version } });
    expect((await cancel()).status).toBe(200);
    expect(await json(await cancel())).toMatchObject({ code: "stale_version" });
  });

  it("takes a live post with scheduled changes back to Drafts for good, and lists those changes as coming up until then", async () => {
    const cookie = await signedInAs("pub-both@example.com", "owner");
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const held = (id: string) => env.DB.prepare("SELECT COUNT(*) AS n FROM published_state WHERE key = ?").bind(`schedule:${id}`).first();
    const live = await publish(cookie, await draft(cookie, "Long nights", "long-nights"));
    const changed = await call(`/ctrl/api/entries/${live.id}/publish`, { cookie, body: { version: live.version, scheduledFor: later } });
    const answer = await json<{ version: number; status: string; scheduledFor: string }>(changed);
    expect(answer).toMatchObject({ status: "published", scheduledFor: later });
    const upcoming = async () => (await json<{ upcoming: { id: string }[] }>(await call("/ctrl/api/dashboard", { cookie }))).upcoming.map((one) => one.id);
    expect(await upcoming()).toContain(live.id);
    const listed = async (status: string) => json<{ entries: { id: string }[]; counts: Record<string, number> }>(await call(`/ctrl/api/entries?type=post&status=${status}`, { cookie }));
    const soon = await draft(cookie, "Early frost", "early-frost");
    await publish(cookie, soon, new Date(Date.now() + 1_800_000).toISOString());
    expect((await listed("scheduled")).entries.slice(0, 2).map((one) => one.id)).toEqual([live.id, soon.id]);
    const [scheduled, all] = [await listed("scheduled"), await listed("all")];
    expect(scheduled.entries.map((one) => one.id)).toContain(live.id);
    expect([scheduled.counts.scheduled, all.counts.all]).toEqual([scheduled.entries.length, (all as unknown as { total: number }).total]);
    await settle();
    expect(await held(live.id)).toEqual({ n: 1 });
    await draft(cookie, "Older draft", "older-draft");
    const down = await call(`/ctrl/api/entries/${live.id}/unpublish`, { cookie, body: { version: answer.version } });
    expect(await json(down)).toMatchObject({ status: "draft", scheduledFor: null });
    expect(await upcoming()).not.toContain(live.id);
    // The list goes by the date each row shows, so an old publication date does not send a new draft to the end.
    await env.DB.prepare("UPDATE entries SET published_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(live.id).run();
    expect((await listed("draft")).entries[0]?.id).toBe(live.id);
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), live.id).run();
    await runCron(env);
    await settle();
    expect((await call("/long-nights")).status).toBe(404);
    expect(await held(live.id)).toEqual({ n: 0 });
  });

  it("takes a post that waits for its first time back to Drafts with Unpublish as well", async () => {
    const cookie = await signedInAs("pub-first@example.com", "owner");
    const waiting = await publish(cookie, await draft(cookie, "First light", "first-light"), new Date(Date.now() + 3_600_000).toISOString());
    const down = await call(`/ctrl/api/entries/${waiting.id}/unpublish`, { cookie, body: { version: waiting.version } });
    expect(await json(down)).toMatchObject({ status: "draft", scheduledFor: null });
    expect((await call(`/ctrl/api/entries/${waiting.id}`, { method: "DELETE", cookie })).status).toBe(200);
  });

  it("makes an earlier site version live again with a new generation", async () => {
    const cookie = await signedInAs("pub-undo@example.com", "owner");
    await publish(cookie, await draft(cookie, "First thing", "first-thing"));
    await settle();
    const before = await env.DB.prepare("SELECT id, generation FROM site_versions WHERE status = 'live'").first<{ id: string; generation: number }>();
    await publish(cookie, await draft(cookie, "Second thing", "second-thing"));
    await settle();
    expect((await call("/second-thing")).status).toBe(200);

    const list = await json<{ versions: { id: string }[] }>(await call("/ctrl/api/site-versions", { cookie }));
    expect(list.versions.some((version) => version.id === before?.id)).toBe(true);
    const response = await call(`/ctrl/api/site-versions/${before?.id}/make-live`, { cookie, body: {} });
    expect(response.status).toBe(202);
    await settle();
    expect((await call("/second-thing")).status).toBe(404);
    expect((await call("/first-thing")).status).toBe(200);
    const live = await env.DB.prepare("SELECT generation FROM site_versions WHERE status = 'live'").first<{ generation: number }>();
    expect(live?.generation).toBeGreaterThan(before?.generation ?? 0);
  });

  it("lets authors publish only their own posts and keeps Make live for owners", async () => {
    const owner = await signedInAs("pub-own2@example.com", "owner");
    const author = await signedInAs("pub-author@example.com", "author");
    const ownersPost = await draft(owner, "Owner post", "owner-post");
    expect((await call(`/ctrl/api/entries/${ownersPost.id}/publish`, { cookie: author, body: { version: ownersPost.version } })).status).toBe(403);
    const mine = await draft(author, "Author post", "author-post");
    expect((await call(`/ctrl/api/entries/${mine.id}/publish`, { cookie: author, body: { version: mine.version } })).status).toBe(200);
    expect((await call("/ctrl/api/site-versions", { cookie: author })).status).toBe(403);
  });

  it("refuses a stale version and a post without an address", async () => {
    const cookie = await signedInAs("pub-stale@example.com", "owner");
    const post = await draft(cookie, "Stale", "stale-one");
    expect((await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version - 1 } })).status).toBe(409);
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    const saved = await json<{ version: number }>(await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: entry.version, title: "No slug yet" } }));
    expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version: saved.version } })).status).toBe(400);
  });

  it("publishes settings, menus and theme changes, and moves the admin to a new address", async () => {
    const cookie = await signedInAs("pub-settings@example.com", "owner");
    const menu = await call("/ctrl/api/menus/header", { method: "PUT", cookie, body: { items: [{ label: "Writing", url: "/blog" }] } });
    expect(menu.status).toBe(200);
    const current = await json<{ appearance: Record<string, unknown> }>(await call("/ctrl/api/appearance", { cookie }));
    const wrongAccent = await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { ...current.appearance, theme: "satori", mode: "dark", accent: "#123456", headingFont: MANIFESTS.satori.fonts.heading[0], bodyFont: MANIFESTS.satori.fonts.body[0] } });
    expect(wrongAccent.status).toBe(400);
    const switched = await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { ...current.appearance, theme: "satori", mode: "dark", accent: MANIFESTS.satori.accents[0], headingFont: MANIFESTS.satori.fonts.heading[0], bodyFont: MANIFESTS.satori.fonts.body[0] } });
    expect(switched.status).toBe(200);
    const { sections } = await json<{ sections: { layout: string }[] }>(switched);
    expect(sections[0]?.layout).toBe("numbered-list");
    const own = await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { styles: { dark: { palette: { accent: "#ABCDEF" } } } } });
    expect(own.status).toBe(200);
    expect((await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { styles: { dark: { palette: { accent: "blue" } } } } })).status).toBe(400);
    await settle();
    const home = await (await call("/")).text();
    expect(home).toContain('href="/blog"');
    const sheets = [...home.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]!);
    expect((await Promise.all(sheets.map(async (address) => (await call(address)).text()))).join("\n")).toContain("#ABCDEF");

    const security = await call("/ctrl/api/settings/security", { method: "PUT", cookie, body: { adminPath: "/desk", ownerEmailCodes: false, newDeviceEmail: true } });
    expect(security.status).toBe(200);
    await settle();
    expect((await call("/desk/api/me", { cookie })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(404);
  });
});
