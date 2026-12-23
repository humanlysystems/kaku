import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { runCron } from "../src/cron";
import { MANIFESTS } from "../themes/manifests";
import { forgetPointer } from "../src/publisher/pointer";
import { forgetLists } from "../src/publisher/serve";
import { call, signedInAs } from "./helpers";
import { heading, link, paragraph, plain, stored } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const publisher = () => env.PUBLISHER.get(env.PUBLISHER.idFromName("site"));

/** Runs the Publisher until no job is waiting, then drops this isolate's cached pointer and lists. */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await publisher().wake();
    await runDurableObjectAlarm(publisher());
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status IN ('waiting', 'building')").first<{ n: number }>();
    if (!open?.n) break;
  }
  await forgetPointer();
  forgetLists();
}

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
    expect((await json<{ code: string }>(late)).code).toBe("already_published");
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
    await settle();
    expect(await (await call("/")).text()).toContain('href="/blog"');

    const security = await call("/ctrl/api/settings/security", { method: "PUT", cookie, body: { adminPath: "/desk", ownerEmailCodes: false, newDeviceEmail: true } });
    expect(security.status).toBe(200);
    await settle();
    expect((await call("/desk/api/me", { cookie })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(404);
  });
});
