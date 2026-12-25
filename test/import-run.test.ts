// An import from upload to done, through the admin API and the queue task: what the preview counts,
// what the run adds, that nothing is live until the last step, original dates, comments, redirects
// from old addresses, Stop, and the owner-only rule.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getEntry } from "../src/content/entries";
import { settleImages } from "../src/import/images";
import { republishImages } from "../src/import/republish";
import { runImportTask } from "../src/import/run";
import { plain } from "./body";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";
import { PIXEL_PNG, storedZip, WXR } from "./import-fixtures";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

interface View {
  import: { id: string; status: string };
  found: { posts: { published: number; drafts: number }; pages: { published: number; drafts: number }; comments: number; categories: { name: string; posts: number }[]; authors: { key: string }[]; images: { count: number; bytes: number | null }; skipped: { type: string; count: number }[]; example: { from: string; to: string } | null };
  options: { sections: { value: string; label: string }[]; defaultSections: Record<string, string>; users: { id: string; you: boolean }[] } | null;
  report: { items: { added: number; live: number }; comments: number; changed: string[]; redirects: { items: number; categories: number; list: { from: string; to: string }[] } } | null;
}

async function upload(cookie: string, text = WXR): Promise<string> {
  const response = await call("/ctrl/api/imports?source=wordpress&filename=export.xml", { cookie, raw: bytes(text) });
  expect(response.status).toBe(201);
  return (await json<{ id: string }>(response)).id;
}

async function currentHeader(): Promise<unknown[]> {
  const row = await env.DB.prepare("SELECT items_json FROM menus WHERE location = 'header'").first<{ items_json: string }>();
  return row ? (JSON.parse(row.items_json) as unknown[]) : [];
}

/** Runs queue tasks until the import ends; the queue itself is not relied on in tests. */
async function drain(id: string): Promise<string> {
  for (let round = 0; round < 200; round++) {
    await env.DB.prepare("UPDATE imports SET lease_id = NULL, lease_until = NULL WHERE id = ?").bind(id).run();
    await runImportTask(env, id);
    const row = await env.DB.prepare("SELECT status FROM imports WHERE id = ?").bind(id).first<{ status: string }>();
    if (row && !["running", "stopping"].includes(row.status)) return row.status;
  }
  throw new Error("The import did not finish.");
}

describe("an import", () => {
  it("is for owners only", async () => {
    const editor = await signedInAs("import-editor@example.com", "editor");
    expect((await call("/ctrl/api/imports?source=wordpress&filename=a.xml", { cookie: editor, raw: bytes(WXR) })).status).toBe(403);
    // An owner whose sign-in is older than 10 minutes signs in again first.
    const stale = await signedInAs("import-stale@example.com", "owner");
    await env.DB.prepare("UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 3600_000).toISOString(), "import-stale@example.com").run();
    const staleUpload = await call("/ctrl/api/imports?source=wordpress&filename=a.xml", { cookie: stale, raw: bytes(WXR) });
    expect(staleUpload.status).toBe(403);
    expect(((await staleUpload.json()) as { error: string }).error).toBe("recent_sign_in");
  });

  it("refuses a file that is not an export, and a hostile one", async () => {
    const owner = await signedInAs("import-refuse@example.com", "owner");
    const refused = await call("/ctrl/api/imports?source=wordpress&filename=a.xml", { cookie: owner, raw: bytes('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss/>') });
    expect(refused.status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM imports WHERE status = 'ready'").first<{ n: number }>()).toEqual({ n: 0 });
  });

  it("previews, runs, keeps dates, adds comments and redirects, and publishes at the end", async () => {
    const owner = await signedInAs("import-owner@example.com", "owner");
    const id = await upload(owner);
    const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(view.found).toMatchObject({ posts: { published: 1, drafts: 1 }, pages: { published: 1, drafts: 0 }, comments: 2, images: { count: 1, bytes: 123456 }, skipped: [{ type: "recipe", count: 1 }] });
    expect(view.found.example).toEqual({ from: "/2024/03/18/notes-on-slow-mornings/", to: "/notes-on-slow-mornings" });
    expect(view.options?.sections.map((option) => option.label)).toContain("New section: Travel");

    const me = view.options!.users.find((user) => user.you)!.id;
    const started = await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: { Travel: "new:Travel", "": view.options!.sections[0]!.value }, authors: { alex: me }, copyImages: false, importComments: true, status: "keep" } });
    expect(started.status).toBe(200);
    // A second import cannot start while this one runs.
    expect((await call("/ctrl/api/imports?source=wordpress&filename=b.xml", { cookie: owner, raw: bytes(WXR) })).status).toBe(409);

    expect(await drain(id)).toBe("done");
    const post = await env.DB.prepare("SELECT id, public_path, published_at, published_publication_id, section FROM entries WHERE slug = 'notes-on-slow-mornings'").first<{ id: string; public_path: string; published_at: string; published_publication_id: string | null; section: string }>();
    expect(post).toMatchObject({ public_path: "/notes-on-slow-mornings", published_at: "2024-03-18T07:30:00.000Z", section: "/travel" });
    expect(post?.published_publication_id).not.toBeNull();
    const draft = await env.DB.prepare("SELECT published_publication_id FROM entries WHERE title = 'A draft'").first<{ published_publication_id: string | null }>();
    expect(draft?.published_publication_id).toBeNull();

    const comments = await env.DB.prepare("SELECT name, body, parent_id, status FROM comments WHERE entry_id = ? ORDER BY created_at").bind(post!.id).all<{ name: string; body: string; parent_id: string | null; status: string }>();
    expect(comments.results.map((comment) => [comment.name, comment.body, comment.status])).toEqual([["Reader One", "Lovely.", "approved"], ["Alex Writer", "Thank you.", "approved"]]);
    expect(comments.results[1]?.parent_id).not.toBeNull();

    const redirect = await env.DB.prepare("SELECT to_url, source, code FROM redirects WHERE from_path = '/2024/03/18/notes-on-slow-mornings'").first();
    expect(redirect).toEqual({ to_url: "/notes-on-slow-mornings", source: "import", code: 301 });
    expect(await env.DB.prepare("SELECT to_url FROM redirects WHERE from_path = '/category/travel'").first()).toEqual({ to_url: "/travel" });

    // The old main menu becomes the header menu. The link to a post that stays a draft is left out, and
    // its child takes its place.
    const menu = await env.DB.prepare("SELECT items_json FROM menus WHERE location = 'header'").first<{ items_json: string }>();
    expect(JSON.parse(menu!.items_json)).toEqual([
      { label: "Home", url: "/", children: [] },
      { label: "About", url: "/about", children: [{ label: "Shop", url: "https://elsewhere.example/shop", children: [] }] },
      { label: "Notes", url: "/notes/?view=all#latest", children: [] },
    ]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'menu_saved' AND target = 'header' AND user_id = (SELECT created_by FROM imports WHERE id = ?)").bind(id).first()).toEqual({ n: 1 });

    const done = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(done.report?.items).toMatchObject({ added: 3, live: 2 });
    expect(done.report?.comments).toBe(2);
    expect(done.report?.changed).toEqual(["Notes on slow mornings"]);
    // /about/ already reaches /about, so the page needs no redirect.
    expect(done.report?.redirects).toMatchObject({ items: 1, categories: 1 });
    const csv = await (await call(`/ctrl/api/imports/${id}/redirects.csv`, { cookie: owner })).text();
    expect(csv.split("\r\n")[0]).toBe("Old address,New address");
    expect(csv).toContain("/2024/03/18/notes-on-slow-mornings/,/notes-on-slow-mornings");

    await settleSite();
    const page = await call("/notes-on-slow-mornings", { origin: null });
    expect(page.status).toBe(200);
    // Going live for the first time, the post counts as updated on its original date, not on import day.
    expect(await page.text()).toContain('"dateModified":"2024-03-18T07:30:00.000Z"');
    const moved = await call("/2024/03/18/notes-on-slow-mornings/", { origin: null });
    expect(moved.status).toBe(301);
    expect(await env.MEDIA.list({ prefix: `imports/${id}/` })).toMatchObject({ objects: [] });
  });

  it("keeps a header menu the owner already has", async () => {
    const owner = await signedInAs("import-menu@example.com", "owner");
    const was = await json<{ items: unknown[] }>(await call("/ctrl/api/menus/header", { cookie: owner, method: "PUT", body: { items: [{ label: "Mine", url: "/mine", children: [] }], was: { items: await currentHeader() } } }));
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "menu-notes").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[about-menu]]>"));
    const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    const me = view.options!.users.find((user) => user.you)!.id;
    await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: Object.fromEntries(view.found.categories.map((category) => [category.name, view.options!.sections[0]!.value])), authors: { alex: me }, copyImages: false, importComments: false, status: "keep" } });
    expect(await drain(id)).toBe("done");
    expect(await currentHeader()).toEqual(was.items);
    expect(await env.DB.prepare("SELECT 1 FROM audit_log WHERE action = 'menu_saved' AND user_id = ? AND at > (SELECT created_at FROM imports WHERE id = ?)").bind(me, id).first()).toBeNull();
  });

  it("stops when asked, keeping what is imported and publishing nothing", async () => {
    const owner = await signedInAs("import-stop@example.com", "owner");
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "morning-notes-again").replaceAll("About", "About again").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[about-again]]>"));
    const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    const me = view.options!.users.find((user) => user.you)!.id;
    await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: Object.fromEntries(view.found.categories.map((category) => [category.name, view.options!.sections[0]!.value])), authors: { alex: me }, copyImages: false, importComments: false, status: "keep" } });
    await runImportTask(env, id);
    expect((await call(`/ctrl/api/imports/${id}/stop`, { cookie: owner, body: {} })).status).toBe(200);
    expect(await drain(id)).toBe("stopped");
    const imported = await env.DB.prepare("SELECT e.published_publication_id FROM import_items i JOIN entries e ON e.id = i.entry_id WHERE i.import_id = ?").bind(id).all<{ published_publication_id: string | null }>();
    expect(imported.results.length).toBeGreaterThan(0);
    expect(imported.results.every((row) => row.published_publication_id === null)).toBe(true);
  });

  it("copies pictures packed in a zip into Media and points the post at the copy", async () => {
    const owner = await signedInAs("import-zip@example.com", "owner");
    const post = '<html><body><h1>Harbour at dawn</h1><p>Boats.</p><img src="../../media/1.png"><div id="footer"><span id="timestamp">April 3rd, 2021 2:15pm</span></div></body></html>';
    const response = await call("/ctrl/api/imports?source=tumblr&filename=tumblr.zip", { cookie: owner, raw: storedZip({ "posts/html/777.html": post, "media/1.png": PIXEL_PNG }) });
    expect(response.status).toBe(201);
    const { id } = await json<{ id: string }>(response);
    const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: { "": view.options!.sections[0]!.value }, authors: {}, copyImages: true, importComments: false, status: "drafts" } });
    expect(await drain(id)).toBe("done");
    const entry = await env.DB.prepare("SELECT e.body_json, e.version, i.saved_version FROM import_items i JOIN entries e ON e.id = i.entry_id WHERE i.import_id = ?").bind(id).first<{ body_json: string; version: number; saved_version: number }>();
    expect(entry?.body_json).toMatch(/"src":"\/media\/[^"]+\.png"/);
    // Saving the copied addresses is the import's own save, so the item still counts as untouched by people.
    expect(entry?.saved_version).toBe(entry?.version);
    expect(await env.DB.prepare("SELECT state FROM import_images WHERE import_id = ?").bind(id).first()).toEqual({ state: "copied" });
  });

  it("leaves an image it cannot fetch as a link, and Try again fetches it once more", async () => {
    const owner = await signedInAs("import-retry@example.com", "owner");
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "retry-notes").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[about-retry]]>"));
    const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    const me = view.options!.users.find((user) => user.you)!.id;
    await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: Object.fromEntries(view.found.categories.map((category) => [category.name, view.options!.sections[0]!.value])), authors: { alex: me }, copyImages: true, importComments: false, status: "drafts" } });
    expect(await drain(id)).toBe("done");
    // Tests have no network: the old site answers 502.
    expect(await env.DB.prepare("SELECT state FROM import_images WHERE import_id = ?").bind(id).first()).toEqual({ state: "failed" });
    const body = await env.DB.prepare("SELECT body_json FROM entries WHERE slug = 'retry-notes'").first<{ body_json: string }>();
    expect(body?.body_json).toContain("https://oldsite.example/wp-content/uploads/2024/03/window.jpg");
    // While another import runs, Try again is refused and changes nothing.
    const other = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "retry-other").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[about-other]]>"));
    await env.DB.prepare("UPDATE imports SET status = 'running' WHERE id = ?").bind(other).run();
    expect((await call(`/ctrl/api/imports/${id}/retry-images`, { cookie: owner, body: {} })).status).toBe(409);
    expect(await env.DB.prepare("SELECT status FROM imports WHERE id = ?").bind(id).first()).toEqual({ status: "done" });
    expect(await env.DB.prepare("SELECT state FROM import_images WHERE import_id = ?").bind(id).first()).toEqual({ state: "failed" });
    await env.DB.prepare("UPDATE imports SET status = 'stopped' WHERE id = ?").bind(other).run();
    const retrier = await signedInAs("import-retrier@example.com", "owner");
    expect((await call(`/ctrl/api/imports/${id}/retry-images`, { cookie: retrier, body: {} })).status).toBe(200);
    const retrierId = (await env.DB.prepare("SELECT id FROM users WHERE email = 'import-retrier@example.com'").first<{ id: string }>())!.id;
    const progress = JSON.parse((await env.DB.prepare("SELECT progress_json FROM imports WHERE id = ?").bind(id).first<{ progress_json: string }>())!.progress_json) as { retryBy: string };
    expect(progress.retryBy).toBe(retrierId);
    expect(await env.DB.prepare("SELECT user_id FROM audit_log WHERE action = 'import_images_retried' AND target = ?").bind(id).all()).toMatchObject({ results: [{ user_id: retrierId }] });
    expect(await drain(id)).toBe("done");
    expect(await env.DB.prepare("SELECT state FROM import_images WHERE import_id = ?").bind(id).first()).toEqual({ state: "failed" });
  });

  it("gives a republished image a media reference even when unpublished edits removed it", async () => {
    const owner = await signedInAs("import-retry-refs@example.com", "owner");
    const outside = "https://oldsite.example/wp-content/uploads/barn.jpg";
    const withStandIn = settleImages(JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }, { type: "image", attrs: { src: outside, alt: "A barn", caption: "" } }] }), new Map())!;
    const entryId = await publishEntry(owner, "post", "retry-refs", { body_json: withStandIn });
    // The author then drops the stand-in from the working copy without publishing.
    const { entry: open } = (await (await call(`/ctrl/api/entries/${entryId}`, { cookie: owner })).json()) as { entry: { version: number } };
    expect((await call(`/ctrl/api/entries/${entryId}`, { method: "PUT", cookie: owner, body: { version: open.version, title: "Title retry-refs", slug: "retry-refs", body_json: plain("Only words now.") } })).status).toBe(200);
    const userId = (await env.DB.prepare("SELECT id FROM users WHERE email = 'import-retry-refs@example.com'").first<{ id: string }>())!.id;
    await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, sha256, uploaded_by, uploaded_at) VALUES ('m-retry-barn', 'media/retry-barn.jpg', 'barn.jpg', 'image/jpeg', 1, 'x', ?, ?)").bind(userId, new Date().toISOString()).run();

    const entry = (await getEntry(env.DB, entryId))!;
    const result = await republishImages(env.DB, entry, new Map([[outside, "/media/retry-barn.jpg"]]), userId);
    expect(result.changed).toBe(true);
    const live = await env.DB.prepare("SELECT published_publication_id AS id FROM entries WHERE id = ?").bind(entryId).first<{ id: string }>();
    expect(live?.id).not.toBe(entry.published_publication_id);
    const refs = await env.DB.prepare("SELECT media_id FROM media_refs WHERE ref_kind = 'publication' AND ref_id = ?").bind(live!.id).all<{ media_id: string }>();
    expect(refs.results.map((ref) => ref.media_id)).toEqual(["m-retry-barn"]);
  });

  it("checks the choices against the file and the site", async () => {
    const owner = await signedInAs("import-choices@example.com", "owner");
    const id = await upload(owner);
    const bad = await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: { Travel: "/nowhere" }, authors: { alex: "someone" }, copyImages: false, importComments: false, status: "keep" } });
    expect(bad.status).toBe(400);
    expect((await call(`/ctrl/api/imports/${id}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM import_items WHERE import_id = ?").bind(id).first<{ n: number }>()).toEqual({ n: 0 });
  });
});
