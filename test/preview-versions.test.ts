import { SESSION_CHANNEL } from "../src/config";
import { FROZEN_TITLE_COLUMNS_SQL } from "../src/content/note";
import { env } from "cloudflare:workers";
import { runCron } from "../src/cron";
import { describe, expect, it } from "vitest";
import { call, holdPublisher, settleSite, signedInAs } from "./helpers";
import { RATE_LIMITS } from "../src/config";
import { rateLimit } from "../src/limiter";
import { afterMakeLive, diffVersionLists } from "../src/publisher/summary";
import type { VersionList } from "../src/publisher/version";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import { readStoredInput, comparableList } from "../src/publisher/build";
import { plain as plainBody } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
/** Lets the clock move on, so a save lands strictly after the moment before it. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Draft {
  id: string;
  version: number;
}

async function draft(cookie: string, title: string, slug: string, body = "Some words here."): Promise<Draft> {
  const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
  const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
  return save(cookie, { id, version: entry.version }, { title, slug, body_json: plainBody(body) });
}

async function save(cookie: string, post: Draft, fields: Record<string, unknown>): Promise<Draft> {
  const saved = await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", cookie, body: { version: post.version, ...fields } });
  expect(saved.status).toBe(200);
  return { id: post.id, version: (await json<{ version: number }>(saved)).version };
}

async function publish(cookie: string, post: Draft, scheduledFor?: string): Promise<Draft> {
  const response = await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version, ...(scheduledFor ? { scheduledFor } : {}) } });
  expect(response.status).toBe(200);
  return { id: post.id, version: (await json<{ version: number }>(response)).version };
}

describe("draft preview", () => {
  it("draws the working copy with the live theme, under admin-only headers", async () => {
    const cookie = await signedInAs("preview-owner@example.com", "owner");
    let post = await publish(cookie, await draft(cookie, "Preview walk", "preview-walk", "The published words."));
    await settleSite();
    post = await save(cookie, post, { title: "Preview walk, revised", body_json: plainBody("The unpublished words.") });

    const preview = await call(`/ctrl/preview/${post.id}`, { cookie });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Cache-Control")).toBe("no-store");
    expect(preview.headers.get("X-Robots-Tag")).toBe("noindex");
    const csp = preview.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("https://www.youtube-nocookie.com");
    expect(csp).not.toContain("challenges.cloudflare.com");
    const page = await preview.text();
    expect(page).toContain("The unpublished words.");
    expect(page).toContain('name="robots" content="noindex');
    // The comment form stays closed in a preview, so nothing on it posts.
    expect(page).not.toContain('action="/_kaku/forms/comment"');
    // The stylesheet links point at the preview's own stylesheets, not at whatever the live site version stored.
    expect(page).not.toContain("/_kaku/site/");
    expect(page).toMatch(/href="\/ctrl\/preview-styles\/[a-f0-9]{20}\.css"/);
    const live = await (await call("/preview-walk")).text();
    expect(live).toContain("The published words.");
  });

  it("draws a draft that was never published", async () => {
    const cookie = await signedInAs("preview-draft@example.com", "owner");
    const post = await draft(cookie, "Unseen draft", "unseen-draft", "Words nobody has read.");
    const preview = await call(`/ctrl/preview/${post.id}`, { cookie });
    expect(preview.status).toBe(200);
    const page = await preview.text();
    expect(page).toContain("Words nobody has read.");
    // Logging out in the admin clears an open preview: the page listens on the admin's own channel.
    expect(page).toContain('<script src="/ctrl/preview-log-out.js"></script>');
    const script = await call("/ctrl/preview-log-out.js");
    expect(script.headers.get("Content-Type")).toContain("text/javascript");
    expect(await script.text()).toContain(`new BroadcastChannel("${SESSION_CHANNEL}")`);
    expect((await call("/unseen-draft")).status).toBe(404);
  });

  it("needs a sign-in and permission to edit the entry", async () => {
    const owner = await signedInAs("preview-owner2@example.com", "owner");
    const post = await draft(owner, "Private draft", "private-draft", "Secret words.");
    const anonymous = await call(`/ctrl/preview/${post.id}`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("Cache-Control")).toBe("no-store");
    expect(await anonymous.text()).not.toContain("Secret words.");
    const author = await signedInAs("preview-author@example.com", "author");
    const refused = await call(`/ctrl/preview/${post.id}`, { cookie: author });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("Secret words.");
    expect((await call("/ctrl/preview/0123456789abcdef", { cookie: owner })).status).toBe(404);
  });
});

const previewStylesheetLinks = (page: string): string[] => [...page.matchAll(/href="(\/ctrl\/preview-styles\/[a-f0-9]{20}\.css)"/g)].map((match) => match[1]!);

describe("draft preview hardening", () => {
  it("bylines the entry's author, not the person previewing", async () => {
    const author = await signedInAs("byline-author@example.com", "author");
    await env.DB.prepare("UPDATE users SET name = 'Ada Writer' WHERE email = 'byline-author@example.com'").run();
    const post = await draft(author, "Whose words", "whose-words");
    const editor = await signedInAs("byline-editor@example.com", "editor");
    await env.DB.prepare("UPDATE users SET name = 'Eve Editor' WHERE email = 'byline-editor@example.com'").run();
    const page = await (await call(`/ctrl/preview/${post.id}`, { cookie: editor })).text();
    expect(page).toContain("Ada Writer");
    expect(page).not.toContain("Eve Editor");
  });

  it("limits previews per person", async () => {
    const cookie = await signedInAs("preview-limit@example.com", "owner");
    const post = await draft(cookie, "Many looks", "many-looks");
    const userId = (await env.DB.prepare("SELECT id FROM users WHERE email = 'preview-limit@example.com'").first<{ id: string }>())!.id;
    for (let hit = 0; hit < RATE_LIMITS.preview.limit; hit++) await rateLimit(env, "preview", [{ user: userId }]);
    const refused = await call(`/ctrl/preview/${post.id}`, { cookie });
    expect(refused.status).toBe(429);
    expect(await refused.text()).not.toContain("Some words here.");
  });

  it("has its stylesheet and fonts before the first publish and after a theme change", async () => {
    const cookie = await signedInAs("preview-styles@example.com", "owner");
    const post = await draft(cookie, "Styled draft", "styled-draft");
    const first = previewStylesheetLinks(await (await call(`/ctrl/preview/${post.id}`, { cookie })).text());
    expect(first).toHaveLength(2);
    const sheets = await Promise.all(first.map(async (href) => {
      const response = await call(href, { cookie });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("text/css");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return response.text();
    }));
    const fontUrl = /url\("(\/_kaku\/themes\/[^"]+\.woff2)"\)/.exec(sheets.join("\n"))?.[1];
    expect(fontUrl).toBeTruthy();
    const font = await call(fontUrl!);
    expect(font.status).toBe(200);
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    // Signed out, the stylesheets are not served, and an unknown name answers 404.
    expect((await call(first[0]!)).status).toBe(401);
    expect((await call("/ctrl/preview-styles/0123456789abcdef0123.css", { cookie })).status).toBe(404);

    // Switching the theme in the published settings changes the links at once, with no site version built.
    const published = await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>();
    const current = published ? (JSON.parse(published.value_json) as { settings: { appearance: { theme: string } } }).settings.appearance.theme : "";
    const other = current === "night" ? "minimal" : "night";
    if (published) {
      const value = JSON.parse(published.value_json) as { settings: { appearance: Record<string, unknown> } };
      value.settings.appearance = { ...value.settings.appearance, theme: other };
      await env.DB.prepare("UPDATE published_state SET value_json = ? WHERE key = 'settings'").bind(JSON.stringify(value)).run();
    } else {
      const appearance = await env.DB.prepare("SELECT value_json FROM settings WHERE key = 'appearance'").first<{ value_json: string }>();
      const value = { ...(appearance ? (JSON.parse(appearance.value_json) as Record<string, unknown>) : {}), theme: other };
      await env.DB.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('appearance', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json").bind(JSON.stringify(value), new Date().toISOString()).run();
    }
    const after = previewStylesheetLinks(await (await call(`/ctrl/preview/${post.id}`, { cookie })).text());
    expect(after[0]).not.toBe(first[0]);
    expect((await call(after[0]!, { cookie })).status).toBe(200);
    if (published) await env.DB.prepare("UPDATE published_state SET value_json = ? WHERE key = 'settings'").bind(published.value_json).run();
  });
});

describe("the address visitors reach an entry at", () => {
  it("stays the published one everywhere until a new address is published", async () => {
    const cookie = await signedInAs("live-path@example.com", "owner");
    let post = await publish(cookie, await draft(cookie, "Moving house", "old-house"));
    post = await save(cookie, post, { slug: "new-house" });
    const read = async () => (await json<{ liveCopy: { path: string } }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }))).liveCopy.path;
    expect(await read()).toBe("/old-house");
    const listed = await json<{ entries: { id: string; public_path: string; live_path: string }[] }>(await call("/ctrl/api/entries?type=post&q=Moving", { cookie }));
    expect(listed.entries.find((one) => one.id === post.id)).toMatchObject({ public_path: "/new-house", live_path: "/old-house" });
    // The newest post is one of the pages a theme preview offers.
    const offered = async () => (await json<{ pages: { label: string; path: string }[] }>(await call("/ctrl/api/appearance/preview-pages", { cookie }))).pages.find((one) => one.label === "Moving house")?.path;
    expect(await offered()).toBe("/old-house");
    await env.DB.prepare("INSERT INTO comments (id, entry_id, name, body, status, created_at, ip_hash) VALUES ('live-path-comment', ?, 'Ben', 'Hello', 'waiting', ?, 'x')").bind(post.id, new Date().toISOString()).run();
    const { comments } = await json<{ comments: { id: string; entryPath: string }[] }>(await call("/ctrl/api/comments?status=waiting", { cookie }));
    expect(comments.find((one) => one.id === "live-path-comment")?.entryPath).toBe("/old-house");
    await env.DB.prepare("DELETE FROM comments WHERE id = 'live-path-comment'").run();
    await publish(cookie, post);
    expect([await read(), await offered()]).toEqual(["/new-house", "/new-house"]);
  });

  it("is the earlier one again once Make live has brought it back", async () => {
    const cookie = await signedInAs("live-back@example.com", "owner");
    let post = await publish(cookie, await draft(cookie, "Old lane", "old-lane"));
    await settleSite();
    const before = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    post = await publish(cookie, await save(cookie, post, { slug: "new-lane" }));
    await settleSite();
    const read = async () => (await json<{ liveCopy: { path: string; editedSince: boolean } }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }))).liveCopy;
    expect(await read()).toMatchObject({ path: "/new-lane", editedSince: false });
    expect((await call(`/ctrl/api/site-versions/${before!.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect((await call("/old-lane")).status).toBe(200);
    expect(await read()).toMatchObject({ path: "/old-lane", editedSince: true });
    const listed = await json<{ entries: { id: string; live_path: string }[] }>(await call("/ctrl/api/entries?type=post&q=lane", { cookie }));
    expect(listed.entries.find((one) => one.id === post.id)?.live_path).toBe("/old-lane");
    // A search finds it by the address its row shows, and by the newer one.
    for (const address of ["old-lane", "new-lane"]) {
      const found = await json<{ entries: { id: string }[] }>(await call(`/ctrl/api/entries?type=post&q=${address}`, { cookie }));
      expect(found.entries.map((one) => one.id)).toEqual([post.id]);
    }
    // Links to the address it was given and lost again lead nowhere now.
    const gone = async () => (await json<{ seo: { checks: { id: string; failing: number }[] } }>(await call("/ctrl/api/dashboard", { cookie }))).seo.checks.find((one) => one.id === "goneLinks")!.failing;
    const failing = await gone();
    const linking = await draft(cookie, "Links to the lane", "lane-links");
    await publish(cookie, await save(cookie, linking, { body_json: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See this", marks: [{ type: "link", attrs: { href: "/new-lane" } }] }] }] }) }));
    expect(await gone()).toBe(failing + 1);
    // Published again: the new copy counts from then on, also before the site has it.
    await publish(cookie, post);
    expect(await read()).toMatchObject({ path: "/new-lane", editedSince: false });
    await settleSite();
  });
});

const statusOf = (id: string) => env.DB.prepare("SELECT status, version FROM entries WHERE id = ?").bind(id).first<{ status: string; version: number }>();

describe("an entry that Make live took off the site", () => {
  it("has no live copy, is no page to preview, and leaves links to it broken", async () => {
    const cookie = await signedInAs("live-gone@example.com", "owner");
    await publish(cookie, await draft(cookie, "Stays", "stays-on"));
    await settleSite();
    const before = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    const post = await publish(cookie, await draft(cookie, "Goes off", "goes-off"));
    await settleSite();
    const liveCopy = async () => (await json<{ liveCopy: { path: string } | null }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }))).liveCopy;
    const offered = async () => (await json<{ pages: { path: string }[] }>(await call("/ctrl/api/appearance/preview-pages", { cookie }))).pages.map((one) => one.path);
    expect((await liveCopy())?.path).toBe("/goes-off");
    const linkable = async () => (await json<{ entries: { id: string }[] }>(await call("/ctrl/api/entries?type=post&status=published", { cookie }))).entries.map((one) => one.id);
    expect(await offered()).toContain("/goes-off");
    expect(await linkable()).toContain(post.id);
    expect((await call(`/ctrl/api/site-versions/${before!.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect((await call("/goes-off")).status).toBe(404);
    expect(await liveCopy()).toBeNull();
    expect(await statusOf(post.id)).toEqual({ status: "draft", version: post.version });
    expect(await offered()).not.toContain("/goes-off");
    expect(await linkable()).not.toContain(post.id);
    const gone = async () => (await json<{ seo: { checks: { id: string; failing: number }[] } }>(await call("/ctrl/api/dashboard", { cookie }))).seo.checks.find((one) => one.id === "goneLinks")!.failing;
    const failing = await gone();
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    const link = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See this", marks: [{ type: "link", attrs: { href: "/goes-off" } }] }] }] });
    await publish(cookie, await save(cookie, { id, version: entry.version }, { title: "Links to it", slug: "links-to-gone", body_json: link }));
    expect(await gone()).toBe(failing + 1);
    // Published again it is back.
    await publish(cookie, post);
    expect((await liveCopy())?.path).toBe("/goes-off");
    expect(await gone()).toBe(failing);
    await settleSite();
  });
});

describe("a draft that Make live put back on the site", () => {
  it("counts as on the site: its date, links to its old address, and what a menu and a preview can show", async () => {
    const cookie = await signedInAs("live-back2@example.com", "owner");
    const old = "2024-03-01T09:00:00.000Z";
    let post = await draft(cookie, "Back once more", "back-first");
    const dated = await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version, publishedAt: old } });
    post = { id: post.id, version: (await json<{ version: number }>(dated)).version };
    await settleSite();
    post = await publish(cookie, await save(cookie, post, { slug: "back-second" }));
    await settleSite();
    // A link to the address it left, which the redirect answers. One entry is in the bin by then.
    const binned = await publish(cookie, await draft(cookie, "In the bin", "in-the-bin"));
    await settleSite();
    const withBinned = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    expect((await call(`/ctrl/api/entries/${binned.id}/unpublish`, { cookie, body: { version: binned.version } })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${binned.id}`, { method: "DELETE", cookie })).status).toBe(200);
    const linking = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${linking.id}`, { cookie }));
    const down = await call(`/ctrl/api/entries/${post.id}/unpublish`, { cookie, body: { version: post.version } });
    post = { id: post.id, version: (await json<{ version: number }>(down)).version };
    await settleSite();
    const diff = await json<{ added: string[]; entries: { path: string; change: string }[] }>(await call(`/ctrl/api/site-versions/${withBinned!.id}/diff`, { cookie }));
    expect(diff.added).toContain("/back-second");
    expect(diff.entries.filter((entry) => entry.path === "/back-second").map((entry) => entry.change)).toEqual(["comes"]);
    expect(diff.added).not.toContain("/in-the-bin");
    expect((await call(`/ctrl/api/site-versions/${withBinned!.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    // At once, before the site has taken it in, and an editor open on it can still save.
    expect(await statusOf(post.id)).toEqual({ status: "published", version: post.version });
    await settleSite();
    expect([(await call("/back-second")).status, (await call("/in-the-bin")).status]).toEqual([200, 404]);
    const gone = async () => (await json<{ seo: { checks: { id: string; failing: number }[] } }>(await call("/ctrl/api/dashboard", { cookie }))).seo.checks.find((one) => one.id === "goneLinks")!.failing;
    const failing = await gone();
    const link = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See this", marks: [{ type: "link", attrs: { href: "/back-first" } }] }] }] });
    await publish(cookie, await save(cookie, { id: linking.id, version: entry.version }, { title: "Links to the old one", slug: "links-to-old", body_json: link }));
    expect(await gone()).toBe(failing);
    const listed = await json<{ entries: { id: string; live_path: string }[] }>(await call("/ctrl/api/entries?type=post&status=published", { cookie }));
    expect(listed.entries.find((one) => one.id === post.id)?.live_path).toBe("/back-second");
    await publish(cookie, post, new Date(Date.now() + 86_400_000).toISOString());
    const held = await env.DB.prepare("SELECT json_extract(p.data_json, '$.published_at') AS at FROM entries e JOIN entry_publications p ON p.id = e.scheduled_publication_id WHERE e.id = ?").bind(post.id).first<{ at: string }>();
    expect(held?.at).toBe(old);
    await settleSite();
  });
});

describe("edited since you scheduled", () => {
  it("reports when the working copy was saved after scheduling", async () => {
    const cookie = await signedInAs("sched-note@example.com", "owner");
    let post = await draft(cookie, "Short days", "short-days");
    await tick();
    post = await publish(cookie, post, new Date(Date.now() + 86_400_000).toISOString());
    const before = await json<{ scheduledCopy: { savedAt: string; editedSince: boolean } | null }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    expect(before.scheduledCopy?.editedSince).toBe(false);
    expect(before.scheduledCopy?.savedAt).toBeTruthy();
    await tick();
    await save(cookie, post, { body_json: plainBody("An edit after scheduling.") });
    const after = await json<{ scheduledCopy: { savedAt: string; editedSince: boolean } | null }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    expect(after.scheduledCopy).toEqual({ path: "/short-days", section: expect.any(String), savedAt: before.scheduledCopy?.savedAt, editedSince: true });

    // Fifty saves later the revision it was made from is gone, and its time is still known.
    await env.DB.prepare("DELETE FROM entry_revisions WHERE entry_id = ? AND saved_at <= ?").bind(post.id, before.scheduledCopy!.savedAt).run();
    const pruned = await json<{ scheduledCopy: { savedAt: string } }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    expect(pruned.scheduledCopy.savedAt).toBe(before.scheduledCopy?.savedAt);

    const plain = await draft(cookie, "Not scheduled", "not-scheduled");
    expect((await json<{ scheduledCopy: unknown }>(await call(`/ctrl/api/entries/${plain.id}`, { cookie }))).scheduledCopy).toBeNull();
  });

  it("goes by the live copy, not by the date readers see, and says so in the answer to each step", async () => {
    type Copies = { liveCopy: { savedAt: string; editedSince: boolean } | null; scheduledCopy: { savedAt: string; editedSince: boolean } | null };
    const cookie = await signedInAs("live-copy@example.com", "owner");
    const read = async (id: string) => json<Copies>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    let post = await draft(cookie, "Twice out", "twice-out");
    await tick();
    post = await publish(cookie, post);
    await tick();
    post = await save(cookie, post, { body_json: plainBody("Second words.") });
    expect((await read(post.id)).liveCopy?.editedSince).toBe(true);
    await tick();
    post = await publish(cookie, post);
    const again = await read(post.id);
    expect(again.liveCopy?.editedSince).toBe(false);
    // Scheduling the same words changes the entry, but nothing in them; the copy is as old as its last save.
    await tick();
    const answer = await call(`/ctrl/api/entries/${post.id}/publish`, { cookie, body: { version: post.version, scheduledFor: new Date(Date.now() + 86_400_000).toISOString() } });
    expect(await json<Copies>(answer)).toMatchObject({ liveCopy: again.liveCopy, scheduledCopy: { savedAt: again.liveCopy!.savedAt, editedSince: false } });

    // Edited while it waited for its first time: the edit is not in what went live.
    let first = await draft(cookie, "Waits once", "waits-once");
    await tick();
    first = await publish(cookie, first, new Date(Date.now() + 86_400_000).toISOString());
    await tick();
    await save(cookie, first, { body_json: plainBody("Too late for it.") });
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), first.id).run();
    await runCron(env);
    expect(await read(first.id)).toMatchObject({ liveCopy: { editedSince: true }, scheduledCopy: null });
    await settleSite();
  });
});

interface ListedVersion {
  id: string;
  generation: number;
  status: string;
  summary: string | null;
  by: string[];
}

describe("what Make live leaves on the site", () => {
  const liveInput = async () => {
    const live = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    const input = (await readStoredInput(env, live!.id))!;
    return { id: live!.id, input, list: (await comparableList(env, live!.id, input))! };
  };
  interface Diff { added: string[]; removed: string[]; changed: string[]; entries: { path: string; title: string; change: string; textFrom: string | null }[] }
  const entryNamed = (diff: Diff, title: string) => diff.entries.filter((entry) => entry.title === title);

  it("has nothing that only an entry in the bin brought, and is what the site then answers", async () => {
    const cookie = await signedInAs("versions-binned@example.com", "owner");
    const kept = await publish(cookie, await draft(cookie, "Kept", "kept-old"));
    let binned = await publish(cookie, await save(cookie, await draft(cookie, "Binned", "binned-old"), { tags: ["harbour-only"] }));
    await settleSite();
    binned = await publish(cookie, await save(cookie, binned, { slug: "binned-new" }));
    await settleSite();
    const target = await liveInput();
    expect(Object.keys(target.list.paths)).toEqual(expect.arrayContaining(["/binned-new", "/tag/harbour-only", "/tag/harbour-only/feed.xml"]));
    expect(Object.keys(target.list.redirects)).toContain("/binned-old");
    const off = await json<{ version: number }>(await call(`/ctrl/api/entries/${binned.id}/unpublish`, { cookie, body: { version: binned.version } }));
    expect(off.version).toBeGreaterThan(0);
    expect((await call(`/ctrl/api/entries/${binned.id}`, { method: "DELETE", cookie })).status).toBe(200);
    // Its text changes and its address twice, so one of its old addresses is none of that version's.
    const moved = await publish(cookie, await save(cookie, kept, { slug: "kept-between" }));
    await settleSite();
    await publish(cookie, await save(cookie, moved, { slug: "kept-new", body_json: plainBody("Revised words.") }));
    await settleSite();
    const diff = await json<Diff>(await call(`/ctrl/api/site-versions/${target.id}/diff`, { cookie }));
    expect(diff.added.filter((path) => /binned|harbour/.test(path))).toEqual([]);
    expect(diff.changed).toContain("/kept-old");
    expect(entryNamed(diff, "Kept")).toEqual([{ path: "/kept-old", title: "Kept", change: "text", textFrom: expect.any(String) }]);
    const live = await liveInput();
    const shown = target.input.entries.filter((entry) => entry.entryId !== binned.id);
    const foretold = await afterMakeLive(env, { ...target.input, entries: shown }, live.list, live.input);
    expect((await call(`/ctrl/api/site-versions/${target.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    const made = await liveInput();
    const addresses = (list: Pick<VersionList, "paths" | "redirects">) => [Object.keys(list.paths).filter((path) => !path.startsWith("/_kaku/site/")).sort(), Object.entries(list.redirects).sort()];
    expect(addresses(foretold)).toEqual(addresses(made.list));
  });

  it("is foretold with today's author names and privacy policy, a restored section and the redirects added by hand", async () => {
    const cookie = await signedInAs("versions-policy@example.com", "owner");
    const rename = async (name: string) => {
      const { profile } = await json<{ profile: object }>(await call("/ctrl/api/me/profile", { cookie }));
      expect((await call("/ctrl/api/me/profile", { method: "PUT", cookie, body: { ...profile, name, slug: name.toLowerCase().replace(" ", "-"), photoMediaId: null } })).status).toBe(200);
    };
    const showPolicy = async (policy: boolean) => expect((await call("/ctrl/api/settings/privacy", { method: "PUT", cookie, body: { ...DEFAULT_SETTINGS.privacy, policy } })).status).toBe(200);
    // The file that names a contact address carries the date it was built.
    const { settings: before } = await json<{ settings: { general: object } }>(await call("/ctrl/api/settings", { cookie }));
    const saveGeneral = async (changes: object) => expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie, body: { ...before.general, ...changes } })).status).toBe(200);
    await saveGeneral({ contactEmail: "hello@example.com" });
    await showPolicy(true);
    await rename("Asha Before");
    const film = await publish(cookie, await draft(cookie, "With a film", "with-a-film", "https://vimeo.com/123456"));
    await settleSite();
    const target = await liveInput();
    await publish(cookie, await save(cookie, film, { body_json: plainBody("No film.") }));
    await rename("Asha After");
    await settleSite();
    const live = await liveInput();
    const foretold = await afterMakeLive(env, target.input, live.list, live.input);
    const author = Object.keys(foretold.paths).find((path) => path.startsWith("/author/asha-after"));
    expect([author !== undefined, Object.keys(foretold.paths).filter((path) => path.startsWith("/author/asha-before"))]).toEqual([true, []]);
    // The policy names the film's service again.
    const diff = await json<Diff>(await call(`/ctrl/api/site-versions/${target.id}/diff`, { cookie }));
    expect(diff.changed).toContain("/privacy");
    expect(diffVersionLists(live.list, await afterMakeLive(env, live.input, live.list, live.input))).toEqual({ added: [], removed: [], changed: [] });

    const withSection = { ...target.input, settings: { ...target.input.settings, reading: { ...target.input.settings.reading, sections: [{ ...target.input.settings.reading.sections[0]!, path: "/restored-list" }] } } };
    expect((await call("/ctrl/api/redirects", { cookie, body: { from: "/restored-list", to: "/with-a-film" } })).ok).toBe(true);
    expect((await call("/ctrl/api/redirects", { cookie, body: { from: "/by-hand", to: "/with-a-film" } })).ok).toBe(true);
    await settleSite();
    const kept = await afterMakeLive(env, withSection, live.list, live.input);
    expect([kept.paths["/restored-list"] !== undefined, kept.redirects["/restored-list"], kept.redirects["/by-hand"]]).toEqual([true, undefined, { to: "/with-a-film", code: 301 }]);
    await showPolicy(false);
    await saveGeneral({});
    await settleSite();
  });

  it("names a project by what happens to it, with a page of its own or only in the lists", async () => {
    const cookie = await signedInAs("versions-project@example.com", "owner");
    const project = async (title: string, slug: string, ownPage: boolean) => {
      const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { cookie, body: { type: "project" } }));
      return publish(cookie, await save(cookie, { id, version: 1 }, { title, slug, fields: { ownPage } }));
    };
    const site = await project("Gets a page", "gets-a-page", false);
    await settleSite();
    const target = await liveInput();
    expect(target.list.paths["/gets-a-page"]).toBeUndefined();
    await publish(cookie, await save(cookie, site, { fields: { ownPage: true } }));
    await project("Only a card", "only-a-card", false);
    await settleSite();
    const diff = await json<Diff>(await call(`/ctrl/api/site-versions/${target.id}/diff`, { cookie }));
    expect(diff.removed).toContain("/gets-a-page");
    expect(entryNamed(diff, "Gets a page").map((entry) => entry.change)).toEqual(["text"]);
    expect(entryNamed(diff, "Only a card").map((entry) => entry.change)).toEqual(["goes"]);
  });

  it("is foretold with the redirects and privacy settings that wait to be published", async () => {
    const cookie = await signedInAs("versions-waiting@example.com", "owner");
    const privacy = async (changes: object) => expect((await call("/ctrl/api/settings/privacy", { method: "PUT", cookie, body: { ...DEFAULT_SETTINGS.privacy, ...changes } })).status).toBe(200);
    const post = await publish(cookie, await draft(cookie, "Waits here", "waits-here"));
    expect((await call("/ctrl/api/redirects", { cookie, body: { from: "/goes-away", to: "/waits-here" } })).ok).toBe(true);
    await settleSite();
    const target = await liveInput();
    await publish(cookie, await save(cookie, post, { body_json: plainBody("Other words.") }));
    await settleSite();
    const live = await liveInput();
    const releasePublisher = await holdPublisher();
    expect((await call("/ctrl/api/redirects", { cookie, body: { from: "/comes-in", to: "/waits-here" } })).ok).toBe(true);
    expect((await call("/ctrl/api/redirects?from=/goes-away", { method: "DELETE", cookie })).ok).toBe(true);
    await privacy({ policy: true });
    const foretold = await afterMakeLive(env, target.input, live.list, live.input);
    await releasePublisher();
    expect([foretold.redirects["/comes-in"]?.to, foretold.redirects["/goes-away"], foretold.paths["/privacy"] !== undefined]).toEqual(["/waits-here", undefined, true]);
    await privacy({ policy: false });
    await settleSite();
  });

  it("names an entry whose address and text both go back, and the binned one's old addresses are free again", async () => {
    const cookie = await signedInAs("versions-both@example.com", "owner");
    const post = await publish(cookie, await draft(cookie, "Both change", "both-old"));
    let binned = await publish(cookie, await draft(cookie, "Goes away", "away-old"));
    await settleSite();
    binned = await publish(cookie, await save(cookie, binned, { slug: "away-new" }));
    await settleSite();
    const target = await liveInput();
    // Nothing leads from the old address to the new one any more, so it comes back instead of changing.
    const moved = await publish(cookie, await save(cookie, post, { slug: "both-new", body_json: plainBody("Revised words.") }));
    await settleSite();
    await env.DB.prepare("DELETE FROM published_state WHERE key = 'redirect:/both-old'").run();
    await publish(cookie, await save(cookie, moved, { body_json: plainBody("Revised once more.") }));
    expect((await call(`/ctrl/api/entries/${binned.id}/unpublish`, { cookie, body: { version: binned.version } })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${binned.id}`, { method: "DELETE", cookie })).status).toBe(200);
    await settleSite();
    const diff = await json<Diff>(await call(`/ctrl/api/site-versions/${target.id}/diff`, { cookie }));
    expect(diff.added).toContain("/both-old");
    expect(entryNamed(diff, "Both change")).toEqual([{ path: "/both-old", title: "Both change", change: "text", textFrom: expect.any(String) }]);
    expect((await call(`/ctrl/api/site-versions/${target.id}/make-live`, { cookie, body: {} })).status).toBe(202);
    await settleSite();
    expect(await env.DB.prepare("SELECT 1 FROM published_state WHERE key = 'redirect:/away-old'").first()).toBeNull();
  });

  it("draws only so many an hour for one person, as each draws the whole site", async () => {
    const cookie = await signedInAs("versions-often@example.com", "owner");
    const { id: user } = (await env.DB.prepare("SELECT id FROM users WHERE email = 'versions-often@example.com'").first<{ id: string }>())!;
    const ask = async () => (await call("/ctrl/api/site-versions/nope/diff", { cookie })).status;
    expect(await ask()).toBe(404);
    for (let used = 1; used < RATE_LIMITS.preview.limit; used++) await rateLimit(env, "preview", [{ user }]);
    expect(await ask()).toBe(429);
  });

  it("names notes by their text, here, in the list of versions and among the schedules", async () => {
    const cookie = await signedInAs("versions-notes@example.com", "owner");
    await publish(cookie, await draft(cookie, "Before the notes", "before-notes"));
    await settleSite();
    const { id: before } = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    const note = async (text: string, scheduledFor?: string) => {
      const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "note" }, cookie }));
      const { version } = await save(cookie, { id, version: 1 }, { body_json: plainBody(text) });
      const answer = await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version, ...(scheduledFor ? { scheduledFor } : {}) } });
      expect(answer.status).toBe(200);
      return { id, version: (await json<{ version: number }>(answer)).version };
    };
    await note("Tide tables are in.");
    await settleSite();
    const { id: single } = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    await note("The kiln is cooling.");
    const waiting = await note("Still to come.", new Date(Date.now() + 86_400_000).toISOString());
    // Written since, and not scheduled: what goes out is the copy frozen before.
    await save(cookie, waiting, { body_json: plainBody("A later thought.") });
    await settleSite();
    const diff = await json<Diff>(await call(`/ctrl/api/site-versions/${before}/diff`, { cookie }));
    expect([entryNamed(diff, "Tide tables are in."), entryNamed(diff, "The kiln is cooling.")].map((found) => found.map((one) => one.change))).toEqual([["goes"], ["goes"]]);
    const { versions, scheduled } = await json<{ versions: ListedVersion[]; scheduled: { title: string }[] }>(await call("/ctrl/api/site-versions", { cookie }));
    expect(versions.find((version) => version.id === single)?.summary).toBe("Published “Tide tables are in.”");
    expect(scheduled.map((entry) => entry.title)).toContain("Still to come.");
    const { upcoming } = await json<{ upcoming: { title: string }[] }>(await call("/ctrl/api/dashboard", { cookie }));
    expect(upcoming.map((entry) => entry.title)).toContain("Still to come.");
    // Only a note's body is read for its name: those of long posts would not fit in memory together.
    const { results: named } = await env.DB.prepare(`SELECT ${FROZEN_TITLE_COLUMNS_SQL} FROM entry_publications p`).all<{ type: string; body_json: string | null }>();
    expect(named.filter((row) => (row.body_json !== null) !== (row.type === "note"))).toEqual([]);
    expect(named.map((row) => row.type)).toEqual(expect.arrayContaining(["post", "note"]));
  });

  it("names an entry that comes or goes, and not one that only moved", async () => {
    const cookie = await signedInAs("versions-moved@example.com", "owner");
    let post = await publish(cookie, await draft(cookie, "Moves about", "moves-first"));
    await settleSite();
    const first = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    post = await publish(cookie, await save(cookie, post, { slug: "moves-second" }));
    await settleSite();
    const diff = await json<Diff>(await call(`/ctrl/api/site-versions/${first!.id}/diff`, { cookie }));
    expect(diff.removed).toContain("/moves-second");
    expect(entryNamed(diff, "Moves about").map(({ path, change }) => [path, change])).toEqual([["/moves-first", "text"]]);
    expect(diff.changed).toContain("/moves-first");
  });
});

describe("site version summaries and the Make live diff", () => {
  it("summarises each version once and lists what Make live changes", async () => {
    const cookie = await signedInAs("versions-owner@example.com", "owner");
    await publish(cookie, await draft(cookie, "First hill", "first-hill"));
    await settleSite();
    const second = await publish(cookie, await draft(cookie, "Second hill", "second-hill"));
    await settleSite();
    // An address saved since, and not published, does not take the title away from the one that is live.
    await save(cookie, second, { slug: "second-hill-moved" });

    const { versions } = await json<{ versions: ListedVersion[] }>(await call("/ctrl/api/site-versions", { cookie }));
    const sorted = [...versions].sort((a, b) => b.generation - a.generation);
    const [live, earlier] = sorted;
    expect(live?.status).toBe("live");
    expect(live?.summary).toBe("Published “Second hill”");
    expect(earlier?.summary).toBeTruthy();
    const stored = await env.DB.prepare("SELECT summary FROM site_versions WHERE id = ?").bind(live!.id).first<{ summary: string }>();
    expect(stored?.summary).toBe("Published “Second hill”");

    const diff = await json<{ added: string[]; removed: string[]; changed: string[]; entries: object[] }>(await call(`/ctrl/api/site-versions/${earlier!.id}/diff`, { cookie }));
    expect(diff.removed).toContain("/second-hill");
    expect(diff.entries).toContainEqual({ path: "/second-hill", title: "Second hill", change: "goes", textFrom: null });
    expect(diff.added).not.toContain("/first-hill");
    expect(diff.changed).toContain("/");
    expect([...diff.added, ...diff.removed, ...diff.changed].some((path) => path.startsWith("/_kaku/site/"))).toBe(false);

    const author = await signedInAs("versions-author@example.com", "author");
    expect((await call(`/ctrl/api/site-versions/${earlier!.id}/diff`, { cookie: author })).status).toBe(403);
    expect((await call("/ctrl/api/site-versions/nope/diff", { cookie })).status).toBe(404);
  });

  // Two publishes wait their full time for the held Publisher.
  it("names the people behind each version, and dates the texts and menus Make live brings back", { timeout: 20_000 }, async () => {
    const owner = await signedInAs("versions-by-owner@example.com", "owner");
    const editor = await signedInAs("versions-by-editor@example.com", "editor");
    await env.DB.prepare("UPDATE users SET name = CASE role WHEN 'editor' THEN 'Eda' ELSE '' END WHERE email LIKE 'versions-by-%'").run();
    const newest = async () => (await json<{ versions: ListedVersion[] }>(await call("/ctrl/api/site-versions", { cookie: owner }))).versions.sort((a, b) => b.generation - a.generation)[0]!;
    let post = await publish(owner, await draft(owner, "Third hill", "third-hill"));
    await settleSite();
    const first = await newest();
    expect(first.by).toEqual(["versions-by-owner@example.com"]);
    const { updated_at: firstText } = (await env.DB.prepare("SELECT json_extract(data_json, '$.updated_at') AS updated_at FROM entry_publications WHERE entry_id = ?").bind(post.id).first<{ updated_at: string }>())!;

    // Two people's changes that publish together share one version, in the order they were made.
    // The Publisher is held until both are in, or a slow run could build the first on its own.
    const releasePublisher = await holdPublisher();
    await publish(editor, await draft(editor, "Fourth hill", "fourth-hill"));
    await tick();
    post = await publish(owner, await save(owner, post, { body_json: plainBody("Other words.") }));
    expect((await call("/ctrl/api/menus/header", { method: "PUT", cookie: owner, body: { items: [{ label: "Hill", url: "/third-hill", children: [] }] } })).status).toBe(200);
    await releasePublisher();
    await settleSite();
    expect((await newest()).by).toEqual(["Eda", "versions-by-owner@example.com"]);

    const diff = await json<{ entries: { path: string; change: string; textFrom: string | null }[]; menus: { location: string; savedAt: string | null }[] }>(await call(`/ctrl/api/site-versions/${first.id}/diff`, { cookie: owner }));
    expect(diff.entries.filter((entry) => entry.change === "text").map((entry) => [entry.path, entry.textFrom])).toEqual([["/third-hill", firstText]]);
    expect(diff.menus).toEqual([{ location: "header", savedAt: null }]);

    // Once the menu changes again, the one that comes back has the date it was saved.
    const second = await newest();
    expect((await call("/ctrl/api/menus/header", { method: "PUT", cookie: owner, body: { items: [] } })).status).toBe(200);
    await settleSite();
    const { menus } = await json<typeof diff>(await call(`/ctrl/api/site-versions/${second.id}/diff`, { cookie: owner }));
    expect(menus).toEqual([{ location: "header", savedAt: expect.any(String) }]);
  });

  it("compares two version lists by path, object and redirect", () => {
    const object = (key: string) => ({ key, type: "text/html; charset=utf-8" });
    const live: VersionList = { id: "a", paths: { "/": object("1"), "/gone": object("2"), "/same": object("3"), "/_kaku/site/x.css": object("4") }, redirects: { "/old": { to: "/same", code: 301 } }, notFound: object("9") };
    const target: VersionList = { id: "b", paths: { "/": object("5"), "/same": object("3"), "/back": object("6"), "/_kaku/site/y.css": object("7") }, redirects: { "/old": { to: "/back", code: 301 } }, notFound: object("9") };
    expect(diffVersionLists(live, target)).toEqual({ added: ["/back"], removed: ["/gone"], changed: ["/", "/old"] });
    expect(diffVersionLists(null, target).added).toEqual(["/", "/back", "/old", "/same"]);
  });
});
