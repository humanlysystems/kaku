// An import from upload to done, through the admin API and the queue task: what the preview counts,
// what the run adds, that nothing is live until the last step, original dates, comments, redirects
// from old addresses, Stop, and the owner-only rule.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEntry } from "../src/content/entries";
import { settleImages } from "../src/import/images";
import { runCron } from "../src/cron";
import { republishImages } from "../src/import/republish";
import { runImportTask } from "../src/import/run";
import { recordOp } from "../src/publisher/ops";
import { plain } from "./body";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";
import { PIXEL_PNG, storedZip, WXR } from "./import-fixtures";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

interface View {
  import: { id: string; status: string };
  found: { posts: { published: number; drafts: number }; pages: { published: number; drafts: number }; comments: number; categories: { name: string; posts: number }[]; authors: { key: string }[]; images: { count: number; bytes: number | null }; skipped: { type: string; count: number }[]; example: { from: string; to: string } | null };
  options: { sections: { value: string; label: string }[]; defaultSections: Record<string, string>; users: { id: string; you: boolean }[] } | null;
  report: { items: { added: number; live: number; publishedPosts: number; publishedPages: number }; images: { failed: object[]; failedByReason: Record<string, number> }; comments: number; changed: string[]; redirects: { items: number; categories: number; list: { from: string; to: string }[] } } | null;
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

/**
 * Runs queue tasks until the import ends, without relying on the queue. The queue may run a task too, so its lease
 * is waited for: taking it away lets two runners publish the same entry, and one of them counts it as left alone.
 */
async function drain(id: string): Promise<string> {
  const free = async () => (await env.DB.prepare("SELECT lease_id FROM imports WHERE id = ?").bind(id).first<{ lease_id: string | null }>())?.lease_id === null;
  for (let round = 0; round < 200; round++) {
    await vi.waitFor(async () => expect(await free()).toBe(true), { timeout: 4000, interval: 10 });
    await runImportTask(env, id);
    const row = await env.DB.prepare("SELECT status FROM imports WHERE id = ?").bind(id).first<{ status: string }>();
    if (row && !["running", "stopping"].includes(row.status)) return row.status;
  }
  throw new Error("The import did not finish.");
}

/**
 * What was imported from the sample file so far counts as another old site's. Every test uploads that file,
 * so each starts as a first import does; the tests about importing again upload it twice without this.
 */
const asAnotherOldSite = async (): Promise<void> => void (await env.DB.prepare("UPDATE import_items SET source_ref = 'another site ' || COALESCE(source_ref, '')").run());

describe("an import", () => {
  beforeEach(asAnotherOldSite);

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

    // Someone gives an imported page another address before the menu is written, and has not published it.
    await env.DB.prepare("CREATE TRIGGER about_moves AFTER UPDATE OF published_publication_id ON entries WHEN new.slug = 'about' BEGIN UPDATE entries SET public_path = '/about-us' WHERE id = new.id; END").run();
    try {
      expect(await drain(id)).toBe("done");
    } finally {
      await env.DB.prepare("DROP TRIGGER about_moves").run();
      await env.DB.prepare("UPDATE entries SET public_path = '/about' WHERE public_path = '/about-us'").run();
    }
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
    // its child takes its place. A category opens its section and a tag its page; a tag nothing live carries has none.
    const menu = await env.DB.prepare("SELECT items_json FROM menus WHERE location = 'header'").first<{ items_json: string }>();
    expect(JSON.parse(menu!.items_json)).toEqual([
      { label: "Home", url: "/", children: [] },
      { label: "About", url: "/about", children: [{ label: "Shop", url: "https://elsewhere.example/shop", children: [] }] },
      { label: "Notes", url: "/notes/?view=all#latest", children: [] },
      { label: "Travel", url: "/travel", children: [] },
      { label: "Tea", url: "/tag/tea", children: [] },
    ]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'menu_saved' AND target = 'header' AND user_id = (SELECT created_by FROM imports WHERE id = ?)").bind(id).first()).toEqual({ n: 1 });

    const done = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(done.report?.items).toMatchObject({ added: 3, live: 2, publishedPosts: 1, publishedPages: 1 });
    expect(done.report?.comments).toBe(2);
    expect(done.report?.changed).toEqual(["Notes on slow mornings"]);
    // /about/ already reaches /about, so the page needs no redirect.
    expect(done.report?.redirects).toMatchObject({ items: 1, categories: 1, inactive: 0 });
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

  it("does not publish a post again that was taken off the site before a stopped step ran again", async () => {
    const owner = await signedInAs("import-again@example.com", "owner");
    // An earlier version of the site, with an address in it that the new section's is compared with.
    await publishEntry(owner, "page", "before-the-import");
    await settleSite();
    const before = (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!;
    await publishEntry(owner, "page", "since-then");
    await settleSite();
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "taken-off-since").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[about-since]]>").replaceAll("Travel", "Long walks in the hills and by the sea in every season"));
    const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    const me = view.options!.users.find((user) => user.you)!.id;
    // A section name as long as the address of a section may be.
    const sections = Object.fromEntries(view.found.categories.map((category) => [category.name, `new:${category.name}`]));
    const started = await call(`/ctrl/api/imports/${id}/start`, { cookie: owner, body: { sections: { ...sections, "": view.options!.sections[0]!.value }, authors: { alex: me }, copyImages: false, importComments: false, status: "keep" } });
    expect([started.status, await started.text()]).toEqual([200, expect.any(String)]);
    // The step publishes the post and stops before it marks the item. Its next try waits for the lease, which the
    // same failed write leaves held here.
    await env.DB.prepare(`CREATE TRIGGER marking_fails BEFORE UPDATE OF published ON import_items BEGIN SELECT RAISE(ABORT, 'stopped'); END`).run();
    await env.DB.prepare(`CREATE TRIGGER lease_stays AFTER UPDATE OF lease_id ON imports WHEN NEW.lease_id IS NULL AND NEW.step = 'publish' AND EXISTS (SELECT 1 FROM entries WHERE slug = 'taken-off-since' AND status = 'published')
      BEGIN UPDATE imports SET lease_id = 'held', lease_until = '9999-01-01T00:00:00.000Z' WHERE id = NEW.id; END`).run();
    const read = async () => env.DB.prepare("SELECT id, version, status FROM entries WHERE slug = 'taken-off-since'").first<{ id: string; version: number; status: string }>();
    for (let round = 0; round < 50 && (await read())?.status !== "published"; round++) await runImportTask(env, id);
    await vi.waitFor(async () => expect(await env.DB.prepare("SELECT lease_id FROM imports WHERE id = ?").bind(id).first()).toEqual({ lease_id: "held" }));
    await env.DB.batch(["marking_fails", "lease_stays"].map((name) => env.DB.prepare(`DROP TRIGGER ${name}`)));
    const post = (await read())!;
    // Make live leaves the version alone, so the post looks as the import left it.
    expect((await call(`/ctrl/api/site-versions/${before.id}/make-live`, { cookie: owner, body: {} })).status).toBe(202);
    expect(await read()).toEqual({ ...post, status: "draft" });
    expect(await env.DB.prepare("SELECT published FROM import_items WHERE import_id = ? AND entry_id = ?").bind(id, post.id).first()).toEqual({ published: 0 });
    await env.DB.prepare("UPDATE imports SET lease_id = NULL, lease_until = NULL WHERE id = ?").bind(id).run();
    expect(await drain(id)).toBe("done");
    expect((await read())!.status).toBe("draft");
    await settleSite();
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

  // Start import is not called here: its queue message would run steps of its own beside the test's.
  it("stopped while it publishes, counts what went live and gives back the redirects it had not published", async () => {
    const owner = await signedInAs("import-stop-late@example.com", "owner");
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "late-stop-notes").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[late-stop-about]]>"));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO import_redirects (import_id, from_path, from_written, to_path, kind, state) VALUES (?1, '/late-stop/a', '/late-stop/a/', '/', 'item', 'added'), (?1, '/late-stop/taken', '/late-stop/taken/', '/', 'item', 'taken')").bind(id),
      env.DB.prepare("INSERT INTO redirects (from_path, to_url, code, source, created_at) VALUES ('/late-stop/a', '/', 301, 'import', '2026-12-01T00:00:00.000Z'), ('/late-stop/taken', '/', 301, 'import', '2026-11-01T00:00:00.000Z')"),
      env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES ('/late-stop/a', 'exact', 'redirect', '/late-stop/a'), ('/late-stop/taken', 'exact', 'redirect', '/late-stop/taken')"),
      // The post went live before Stop; someone took the page off, so it was left alone.
      env.DB.prepare("UPDATE import_items SET added = 1, live = 1, published = CASE kind WHEN 'post' THEN 1 ELSE 2 END WHERE import_id = ?").bind(id),
      env.DB.prepare("UPDATE imports SET status = 'stopping', step = 'publish', choices_json = '{}' WHERE id = ?").bind(id),
    ]);
    const live = await env.DB.prepare("SELECT kind, COUNT(*) AS n FROM import_items WHERE import_id = ? GROUP BY kind ORDER BY kind").bind(id).all<{ kind: string; n: number }>();
    expect(live.results.map((row) => row.kind)).toEqual(["page", "post"]);
    await runImportTask(env, id);
    // An address another import made before this one stays with it.
    expect((await env.DB.prepare("SELECT from_path FROM redirects WHERE from_path LIKE '/late-stop/%'").all()).results).toEqual([{ from_path: "/late-stop/taken" }]);
    expect((await env.DB.prepare("SELECT path FROM path_owners WHERE path LIKE '/late-stop/%'").all()).results).toEqual([{ path: "/late-stop/taken" }]);
    const { import: ended, report } = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(ended.status).toBe("stopped");
    expect(report!.redirects).toMatchObject({ items: 1, inactive: 1 });
    expect(report!.items).toMatchObject({ publishedPosts: live.results[1]!.n, publishedPages: 0 });
    await env.DB.prepare("UPDATE import_items SET published = 3 - published WHERE import_id = ?").bind(id).run();
    expect((await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }))).report!.items).toMatchObject({ publishedPosts: 0, publishedPages: live.results[0]!.n });
  });

  it("keeps the redirects it published before it failed", async () => {
    const owner = await signedInAs("import-fail-late@example.com", "owner");
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "late-fail-notes").replaceAll("<wp:post_name><![CDATA[about]]>", "<wp:post_name><![CDATA[late-fail-about]]>"));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO import_redirects (import_id, from_path, from_written, to_path, kind, state) VALUES (?1, '/late-fail/a', '/late-fail/a/', '/', 'item', 'added'), (?1, '/late-fail/b', '/late-fail/b/', '/', 'item', 'added')").bind(id),
      env.DB.prepare("INSERT INTO redirects (from_path, to_url, code, source, created_at) VALUES ('/late-fail/a', '/', 301, 'import', '2026-12-01T00:00:00.000Z'), ('/late-fail/b', '/', 301, 'import', '2026-12-01T00:00:00.000Z')"),
      ...recordOp(env.DB, { kind: "redirect", from: "/late-fail/a", to: "/" }, `import:${id}:redirect:/late-fail/a`, null).statements,
      env.DB.prepare("UPDATE imports SET status = 'running', step = 'finished', choices_json = '{}' WHERE id = ?").bind(id),
    ]);
    await runImportTask(env, id);
    expect(await env.DB.prepare("SELECT status FROM imports WHERE id = ?").bind(id).first()).toEqual({ status: "failed" });
    expect((await env.DB.prepare("SELECT from_path FROM redirects WHERE from_path LIKE '/late-fail/%'").all()).results).toEqual([{ from_path: "/late-fail/a" }]);
    // The run ended between recording that redirect and saving its progress, so its own count says none.
    expect((await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }))).report!.redirects).toMatchObject({ items: 2, inactive: 1 });
    const retry = await call(`/ctrl/api/imports/${id}/retry-images`, { cookie: owner, body: {} });
    expect([retry.status, ((await retry.json()) as { message: string }).message]).toEqual([409, "This import stopped after an error, so its images can’t be tried again."]);
    await settleSite();
  });

  it("counts every image it did not copy by its reason, past those it lists", async () => {
    const owner = await signedInAs("import-many-missing@example.com", "owner");
    const id = await upload(owner, WXR.replaceAll("notes-on-slow-mornings", "many-missing"));
    await env.DB.prepare("DELETE FROM import_images WHERE import_id = ?").bind(id).run();
    await env.DB.prepare("INSERT INTO import_images (import_id, url, used_in, state) SELECT ?, CASE WHEN value < 230 THEN 'https://oldsite.example/' ELSE 'zip:media/' END || value || '.png', 'Notes', 'not_found' FROM json_each(?)").bind(id, JSON.stringify(Array.from({ length: 233 }, (_, index) => index))).run();
    await env.DB.prepare("UPDATE imports SET status = 'stopped', step = 'finished', choices_json = '{}' WHERE id = ?").bind(id).run();
    const { report } = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(report!.images.failed).toHaveLength(200);
    expect(report!.images.failedByReason).toEqual({ not_found: 230, not_in_file: 3 });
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
    await asAnotherOldSite();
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
    // The edit that was not published still counts as such.
    const after = (await (await call(`/ctrl/api/entries/${entryId}`, { cookie: owner })).json()) as { liveCopy: { editedSince: boolean } };
    expect(after.liveCopy.editedSince).toBe(true);
    const refs = await env.DB.prepare("SELECT media_id FROM media_refs WHERE ref_kind = 'publication' AND ref_id = ?").bind(live!.id).all<{ media_id: string }>();
    expect(refs.results.map((ref) => ref.media_id)).toEqual(["m-retry-barn"]);
  });

  it("leaves changes that wait for their time waiting when an image is republished", async () => {
    const owner = await signedInAs("import-retry-later@example.com", "owner");
    const outside = "https://oldsite.example/wp-content/uploads/gate.jpg";
    const withStandIn = settleImages(JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: outside, alt: "A gate", caption: "" } }] }), new Map())!;
    const id = await publishEntry(owner, "post", "retry-later", { body_json: withStandIn });
    await settleSite();
    const { version, created_by: userId } = (await getEntry(env.DB, id))!;
    const saved = (await (await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version, body_json: plain("The later words.") } })).json()) as { version: number };
    expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version: saved.version, scheduledFor: new Date(Date.now() + 86_400_000).toISOString() } })).status).toBe(200);
    await settleSite();
    expect((await republishImages(env.DB, (await getEntry(env.DB, id))!, new Map([[outside, "/media/retry-gate.jpg"]]), userId)).changed).toBe(true);
    await settleSite();
    expect(await (await call("/retry-later")).text()).toContain("/media/retry-gate.jpg");
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), id).run();
    await runCron(env);
    await settleSite();
    expect(await (await call("/retry-later")).text()).toContain("The later words.");
    expect(await getEntry(env.DB, id)).toMatchObject({ status: "published", scheduled_publication_id: null });
  });

  it("puts the images into a copy that waits for its time as well, on the site or not", async () => {
    const owner = await signedInAs("import-retry-waiting@example.com", "owner");
    const outside = "https://oldsite.example/wp-content/uploads/pond.jpg";
    const withStandIn = settleImages(JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: outside, alt: "A pond", caption: "" } }] }), new Map())!;
    const { created_by: userId } = (await getEntry(env.DB, await publishEntry(owner, "post", "retry-waiting-live", { body_json: withStandIn })))!;
    await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, sha256, uploaded_by, uploaded_at) VALUES ('m-retry-pond', 'media/retry-pond.jpg', 'pond.jpg', 'image/jpeg', 1, 'pond', ?, ?)").bind(userId, new Date().toISOString()).run();
    const live = (await env.DB.prepare("SELECT id FROM entries WHERE slug = 'retry-waiting-live'").first<{ id: string }>())!.id;
    const { id: first } = (await (await call("/ctrl/api/entries", { cookie: owner, body: { type: "post" } })).json()) as { id: string };
    await call(`/ctrl/api/entries/${first}`, { method: "PUT", cookie: owner, body: { version: (await getEntry(env.DB, first))!.version, title: "First time", slug: "retry-waiting-first", body_json: withStandIn } });
    const later = new Date(Date.now() + 86_400_000).toISOString();
    for (const id of [live, first]) {
      expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version: (await getEntry(env.DB, id))!.version, scheduledFor: later } })).status).toBe(200);
      const before = (await getEntry(env.DB, id))!;
      await republishImages(env.DB, before, new Map([[outside, "/media/retry-pond.jpg"]]), "who-tried-again");
      const after = (await getEntry(env.DB, id))!;
      expect(after).toMatchObject({ status: before.status, version: before.version, scheduled_for: before.scheduled_for, schedule_revision: before.schedule_revision + 1 });
      expect((await env.DB.prepare("SELECT media_id FROM media_refs WHERE ref_kind = 'publication' AND ref_id = ?").bind(after.scheduled_publication_id).all()).results).toEqual([{ media_id: "m-retry-pond" }]);
      // Site versions names the person who scheduled it, not the one who tried the images again.
      expect(await env.DB.prepare("SELECT published_by FROM entry_publications WHERE id = ?").bind(after.scheduled_publication_id).first()).toEqual({ published_by: userId });
    }
    await settleSite();
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id IN (?, ?)").bind(new Date(Date.now() - 1000).toISOString(), live, first).run();
    await runCron(env);
    await settleSite();
    for (const path of ["/retry-waiting-live", "/retry-waiting-first"]) expect(await (await call(path)).text()).toContain("/media/retry-pond.jpg");
  });

  it("puts the images into a copy that came due before the retry reached it", async () => {
    const owner = await signedInAs("import-retry-due@example.com", "owner");
    const outside = "https://oldsite.example/wp-content/uploads/mill.jpg";
    const withStandIn = settleImages(JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: outside, alt: "A mill", caption: "" } }] }), new Map())!;
    const id = await publishEntry(owner, "post", "retry-due", { body_json: withStandIn });
    expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version: (await getEntry(env.DB, id))!.version, scheduledFor: new Date(Date.now() + 86_400_000).toISOString() } })).status).toBe(200);
    await env.DB.prepare("UPDATE entries SET scheduled_for = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), id).run();
    const readBefore = (await getEntry(env.DB, id))!;
    await runCron(env);
    await republishImages(env.DB, readBefore, new Map([[outside, "/media/retry-mill.jpg"]]), readBefore.created_by);
    await settleSite();
    expect(await (await call("/retry-due")).text()).toContain("/media/retry-mill.jpg");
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
