import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type SettingsGroups, writeSettingsStatement } from "../src/db/settings";
import { plain } from "./body";
import { call, holdPublisher, postForm, publishEntry, settleSite, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const TOKEN = { "cf-turnstile-response": "test-token" };

async function setCommentSettings(comments: Partial<SettingsGroups["reading"]["comments"]>): Promise<void> {
  await writeSettingsStatement(env.DB, "reading", { ...DEFAULT_SETTINGS.reading, comments: { ...DEFAULT_SETTINGS.reading.comments, ...comments } }, null).run();
}

function comment(entryId: string, fields: Record<string, string> = {}): Record<string, string> {
  return { entry_id: entryId, name: "Visitor", email: "", body: "A kind word.", website: "", ...TOKEN, ...fields };
}

const location = (response: Response) => response.headers.get("Location") ?? "";
const storedComments = async (entryId: string) => (await env.DB.prepare("SELECT id, name, status, parent_id, depth FROM comments WHERE entry_id = ? ORDER BY created_at, rowid").bind(entryId).all<{ id: string; name: string; status: string; parent_id: string | null; depth: number }>()).results;

interface CommentList {
  comments: { id: string; name: string; status: string; firstFromPerson: boolean; byUser: boolean; entryPath: string; entryType: string | null; entryTitle: string }[];
  counts: { waiting: number; approved: number; spam: number };
}

describe("comment form", () => {
  it("answers a filled honeypot as a held comment and stores nothing", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("c-honey@example.com", "owner");
    const id = await publishEntry(owner, "post", "honey-post");
    await settleSite();
    const response = await postForm("/_kaku/forms/comment", comment(id, { website: "https://spam.example" }));
    expect(response.status).toBe(303);
    expect(location(response)).toBe("/honey-post?comment=waiting#comment-waiting");
    expect(await storedComments(id)).toEqual([]);
  });

  it("redirects with an error code when Turnstile fails, and limits each network", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("c-gate@example.com", "owner");
    const id = await publishEntry(owner, "post", "gate-post");
    await settleSite();
    const failed = await postForm("/_kaku/forms/comment", comment(id, { "cf-turnstile-response": "" }));
    expect(failed.status).toBe(303);
    expect(location(failed)).toBe("/gate-post?comment-error=turnstile_failed#comment-error-turnstile_failed");
    // Never reflects what was typed.
    expect(location(failed)).not.toContain("Visitor");

    const ip = "2001:db8:aaaa:1::1";
    for (let attempt = 0; attempt < 5; attempt++) expect(location(await postForm("/_kaku/forms/comment", comment(id, { body: `Note ${attempt}` }), { ip }))).toContain("?comment=");
    expect(location(await postForm("/_kaku/forms/comment", comment(id), { ip }))).toBe("/gate-post?comment-error=rate_limited#comment-error-rate_limited");
  });

  it("refuses when comments are off for the site, off for the post, or the post is too old", async () => {
    const owner = await signedInAs("c-closed@example.com", "owner");
    const open = await publishEntry(owner, "post", "open-post");
    const off = await publishEntry(owner, "post", "off-post", { fields: { comments: false } });
    await settleSite();
    const closedCode = "comment-error=closed";

    await setCommentSettings({ enabled: false });
    expect(location(await postForm("/_kaku/forms/comment", comment(open)))).toContain(closedCode);

    await setCommentSettings({});
    expect(location(await postForm("/_kaku/forms/comment", comment(off)))).toContain(closedCode);
    expect(location(await postForm("/_kaku/forms/comment", comment(open)))).toContain("?comment=");

    await setCommentSettings({ closeAfterDays: 30 });
    // Publications never change, so the clock moves instead: 31 days on, the post is past the age.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * 24 * 3600_000);
    try {
      expect(location(await postForm("/_kaku/forms/comment", comment(open)))).toContain(closedCode);
    } finally {
      vi.useRealTimers();
    }
    expect(location(await postForm("/_kaku/forms/comment", comment(open)))).toContain("?comment=");
    await setCommentSettings({});
  });

  it("refuses cross-origin posts, oversized bodies and unknown posts", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("c-origin@example.com", "owner");
    const id = await publishEntry(owner, "post", "origin-post");
    await settleSite();
    expect((await postForm("/_kaku/forms/comment", comment(id), { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await postForm("/_kaku/forms/comment", comment(id), { origin: null })).status).toBe(403);
    expect((await postForm("/_kaku/forms/comment", comment(id), { origin: null, fetchSite: "cross-site" })).status).toBe(403);
    expect((await postForm("/_kaku/forms/comment", comment(id), { origin: null, fetchSite: "same-origin" })).status).toBe(303);
    expect((await postForm("/_kaku/forms/comment", {}, { raw: `body=${"a".repeat(17 * 1024)}` })).status).toBe(413);
    expect((await postForm("/_kaku/forms/comment", comment("0".repeat(32)))).status).toBe(404);
    expect((await call("/_kaku/forms/comment")).status).toBe(405);
    expect(await storedComments(id)).toHaveLength(1);
  });

  it("sends a comment from a network with repeated spam to Spam, but not a known person's", async () => {
    await setCommentSettings({ holdFirst: "none" });
    const owner = await signedInAs("c-network@example.com", "owner");
    const id = await publishEntry(owner, "post", "network-post");
    await settleSite();
    const ip = "2001:db8:88:1::1";
    const send = async (name: string) => location(await postForm("/_kaku/forms/comment", comment(id, { name, email: `${name.toLowerCase()}@mail.example` }), { ip }));
    expect(await send("Regular")).toContain("comment=sent");
    for (const name of ["SpamA", "SpamB"]) expect(await send(name)).toContain("comment=sent");
    for (const row of (await storedComments(id)).filter((item) => item.name.startsWith("Spam"))) expect((await call(`/ctrl/api/comments/${row.id}/spam`, { cookie: owner, body: {} })).status).toBe(200);
    expect(await send("Newcomer")).toBe("/network-post?comment=waiting#comment-waiting");
    expect(await send("Regular")).toContain("comment=sent");
    expect((await storedComments(id)).map((row) => row.status)).toEqual(["approved", "spam", "spam", "spam", "approved"]);
    await setCommentSettings({});
  });

  it("holds a first comment, lets a known person's later comment up, and limits reply depth", async () => {
    await setCommentSettings({ nestDepth: 2 });
    const owner = await signedInAs("c-hold@example.com", "owner");
    const id = await publishEntry(owner, "post", "hold-post");
    await settleSite();

    const first = await postForm("/_kaku/forms/comment", comment(id, { name: "Ana", email: "ana@mail.example" }));
    expect(location(first)).toBe("/hold-post?comment=waiting#comment-waiting");
    const [held] = await storedComments(id);
    expect(held?.status).toBe("waiting");

    const list = await json<CommentList>(await call("/ctrl/api/comments?status=waiting", { cookie: owner }));
    expect(list.comments.find((item) => item.id === held?.id)).toMatchObject({ firstFromPerson: true, byUser: false, entryPath: "/hold-post" });
    expect((await call(`/ctrl/api/comments/${held?.id}/approve`, { cookie: owner, body: {} })).status).toBe(200);

    const later = await postForm("/_kaku/forms/comment", comment(id, { name: "Ana", email: "ANA@mail.example", parent_id: held?.id ?? "" }));
    expect(location(later)).toBe("/hold-post?comment=sent#comment-sent");
    const reply = (await storedComments(id))[1];
    expect(reply).toMatchObject({ status: "approved", depth: 1, parent_id: held?.id });

    // nestDepth 2 allows top-level comments and one level of replies.
    expect(location(await postForm("/_kaku/forms/comment", comment(id, { parent_id: reply?.id ?? "" })))).toContain("comment-error=too_deep");
    // A reply to a comment that is not published is refused.
    expect(location(await postForm("/_kaku/forms/comment", comment(id, { parent_id: "f".repeat(32) })))).toContain("comment-error=invalid");
    await setCommentSettings({});
  });
});

describe("comment moderation", () => {
  it("keeps authors and editors out of what they may not do", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("m-owner@example.com", "owner");
    const id = await publishEntry(owner, "post", "perm-post");
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id));
    const [stored] = await storedComments(id);
    const author = await signedInAs("m-author@example.com", "author");
    for (const [path, method, body] of [
      ["/ctrl/api/comments", "GET", undefined],
      [`/ctrl/api/comments/${stored?.id}/approve`, "POST", {}],
      [`/ctrl/api/comments/${stored?.id}/reply`, "POST", { body: "Hi" }],
      [`/ctrl/api/comments/${stored?.id}/spam`, "POST", {}],
      [`/ctrl/api/comments/${stored?.id}`, "DELETE", undefined],
      ["/ctrl/api/erase/preview", "POST", { email: "a@b.example" }],
      ["/ctrl/api/erase", "POST", { email: "a@b.example" }],
    ] as const) {
      expect((await call(path, { method, body, cookie: author })).status, `${method} ${path}`).toBe(403);
    }
    const editor = await signedInAs("m-editor@example.com", "editor");
    expect((await call("/ctrl/api/erase", { body: { email: "a@b.example" }, cookie: editor })).status).toBe(403);
    expect((await call(`/ctrl/api/comments/${stored?.id}/spam`, { body: {}, cookie: editor })).status).toBe(200);
    expect((await json<CommentList>(await call("/ctrl/api/comments?status=spam", { cookie: editor }))).comments.map((item) => item.id)).toContain(stored?.id);
    expect((await call(`/ctrl/api/comments/${stored?.id}/not-spam`, { body: {}, cookie: editor })).status).toBe(200);
    expect((await storedComments(id))[0]?.status).toBe("approved");
  });

  it("approves into a comments site op, and the rebuilt page shows the comment with the Turnstile CSP", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("m-approve@example.com", "owner");
    const id = await publishEntry(owner, "post", "approve-post");
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id, { name: "Rin", body: "Lovely <b>walk</b>, see https://example.com/map." }));
    const [stored] = await storedComments(id);
    expect(await (await call("/approve-post")).text()).not.toContain("Lovely");

    expect((await call(`/ctrl/api/comments/${stored?.id}/approve`, { cookie: owner, body: {} })).status).toBe(200);
    const op = await env.DB.prepare("SELECT kind, payload_json FROM site_ops ORDER BY seq DESC LIMIT 1").first<{ kind: string; payload_json: string }>();
    expect(op?.kind).toBe("comments");
    expect(JSON.parse(op?.payload_json ?? "{}")).toEqual({ kind: "comments", entryId: id });
    await settleSite();

    const page = await call("/approve-post");
    const html = await page.text();
    expect(html).toContain('id="comments"');
    expect(html).toContain("Rin");
    expect(html).toContain("Lovely &lt;b&gt;walk&lt;/b&gt;");
    expect(html).toContain('<a href="https://example.com/map" rel="nofollow ugc noopener">');
    expect(html).toContain('name="website"');
    expect(page.headers.get("Content-Security-Policy")).toContain("script-src 'self' https://challenges.cloudflare.com");
    // The comment's time is reworded in the browser by a file of the site itself.
    expect(html).toMatch(/<time datetime="[^"]+" data-relative>/);
    const script = await call(/<script src="(\/_kaku\/site\/[0-9a-f]+\.js)" defer>/.exec(html)?.[1] ?? "/missing");
    expect(script.status).toBe(200);
    expect(script.headers.get("Content-Type")).toContain("text/javascript");
    const list = await call("/blog");
    expect(list.headers.get("Content-Security-Policy")).not.toContain("challenges.cloudflare.com");
    expect(await list.text()).not.toContain("turnstile");
  });

  it("replies as the site, and shows a deleted comment with replies as deleted", async () => {
    await setCommentSettings({});
    await writeSettingsStatement(env.DB, "general", { ...DEFAULT_SETTINGS.general, title: "Quiet Site" }, null).run();
    const owner = await signedInAs("m-reply@example.com", "owner");
    const id = await publishEntry(owner, "post", "reply-post");
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id, { name: "Gone Person", body: "Text that goes away." }));
    const [parent] = await storedComments(id);

    const replied = await call(`/ctrl/api/comments/${parent?.id}/reply`, { cookie: owner, body: { body: "Thanks for reading." } });
    expect(replied.status).toBe(201);
    const after = await storedComments(id);
    expect(after.map((row) => row.status)).toEqual(["approved", "approved"]);
    expect(after[1]).toMatchObject({ name: "Quiet Site", parent_id: parent?.id, depth: 1 });

    expect((await call(`/ctrl/api/comments/${parent?.id}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    await settleSite();
    const html = await (await call("/reply-post")).text();
    expect(html).toContain("This comment was deleted.");
    expect(html).not.toContain("Gone Person");
    expect(html).not.toContain("Text that goes away.");
    expect(html).toContain("Thanks for reading.");
    expect(html).toContain("Author");
  });

  it("erases a person's comments and messages, owners only, with an audit row that holds no address", async () => {
    await setCommentSettings({ holdFirst: "none" });
    const owner = await signedInAs("m-erase@example.com", "owner");
    const id = await publishEntry(owner, "post", "erase-post");
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id, { name: "Leaving", email: "leaving@mail.example", body: "Mine." }));
    await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash) VALUES (?, 'Leaving', 'leaving@mail.example', 'other', 'Hello', 'new', ?, 'ip')").bind(crypto.randomUUID(), new Date().toISOString()).run();

    expect(await json(await call("/ctrl/api/erase/preview", { cookie: owner, body: { email: "leaving@mail.example" } }))).toEqual({ comments: 1, messages: 1 });
    expect((await call("/ctrl/api/erase", { cookie: owner, body: { email: "Leaving@mail.example" } })).status).toBe(200);
    const row = await env.DB.prepare("SELECT status, name, email, email_hash, body FROM comments WHERE entry_id = ?").bind(id).first();
    expect(row).toEqual({ status: "deleted", name: "", email: null, email_hash: null, body: "" });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE email = 'leaving@mail.example'").first<{ n: number }>())?.n).toBe(0);
    const audit = await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'person_erased' ORDER BY at DESC LIMIT 1").first<{ target: string }>();
    expect(audit?.target).toMatch(/^[0-9a-f]{64}$/);
    expect(await json(await call("/ctrl/api/erase/preview", { cookie: owner, body: { email: "leaving@mail.example" } }))).toEqual({ comments: 0, messages: 0 });
    await setCommentSettings({});
  });

  it("erases deleted comments too, clears every hash, and refuses Make live for versions built before", async () => {
    // Held comments only, so the erase records no rebuild and nothing builds until this test asks.
    await setCommentSettings({ holdFirst: "always" });
    const owner = await signedInAs("m-erase-live@example.com", "owner");
    await publishEntry(owner, "post", "erase-live-one");
    await settleSite();
    const beforeErase = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    const id = await publishEntry(owner, "post", "erase-live-two");
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id, { name: "Gone", email: "erase-live@mail.example", body: "First." }));
    await postForm("/_kaku/forms/comment", comment(id, { name: "Gone", email: "erase-live@mail.example", body: "Second." }));
    const [deleted] = await storedComments(id);
    expect((await call(`/ctrl/api/comments/${deleted?.id}`, { method: "DELETE", cookie: owner })).status).toBe(200);

    // A run after the erase drops the older version, and Make live then answers 404, not 409.
    const releasePublisher = await holdPublisher();
    // The deleted comment still holds the name, address and text, so it counts and is erased.
    const address = { email: "erase-live@mail.example" };
    expect(await json(await call("/ctrl/api/erase/preview", { cookie: owner, body: address }))).toEqual({ comments: 2, messages: 0 });
    expect((await call("/ctrl/api/erase/preview?email=erase-live%40mail.example", { cookie: owner })).status).not.toBe(200);
    expect((await call("/ctrl/api/erase", { cookie: owner, body: address })).status).toBe(200);
    const rows = await env.DB.prepare("SELECT status, name, email, email_hash, name_hash, ip_hash, spam_score, body FROM comments WHERE entry_id = ?").bind(id).all();
    expect(rows.results).toEqual([0, 1].map(() => ({ status: "deleted", name: "", email: null, email_hash: null, name_hash: null, ip_hash: "", spam_score: null, body: "" })));

    const refused = await call(`/ctrl/api/site-versions/${beforeErase?.id}/make-live`, { cookie: owner, body: {} });
    expect(refused.status).toBe(409);
    expect(await json<{ error: string; message: string }>(refused)).toMatchObject({ error: "erased_since", message: expect.stringContaining("erased") });
    await releasePublisher();

    // The next run drops versions started before the erase; one built after it can be made live.
    await publishEntry(owner, "post", "erase-live-three");
    await settleSite();
    expect(await env.DB.prepare("SELECT id FROM site_versions WHERE id = ?").bind(beforeErase?.id ?? "").first()).toBeNull();
    const afterErase = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    await publishEntry(owner, "post", "erase-live-four");
    await settleSite();
    expect((await call(`/ctrl/api/site-versions/${afterErase?.id}/make-live`, { cookie: owner, body: {} })).status).toBe(202);
    await settleSite();
    await setCommentSettings({});
  });

  it("counts waiting comments on the dashboard", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("m-dash@example.com", "owner");
    const id = await publishEntry(owner, "post", "dash-post");
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id));
    const dashboard = await json<{ counts: { comments: { waiting: number } } }>(await call("/ctrl/api/dashboard", { cookie: owner }));
    expect(dashboard.counts.comments.waiting).toBeGreaterThanOrEqual(1);
  });

  it("names a comment's note by its text and type, so the admin can open it in the Notes screen", async () => {
    await setCommentSettings({});
    const owner = await signedInAs("m-note@example.com", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "note" }, cookie: owner }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie: owner }));
    const saved = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: entry.version, body_json: plain("A heron on the canal again.") } });
    expect(saved.status).toBe(200);
    const { version } = await json<{ version: number }>(saved);
    expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie: owner, body: { version } })).status).toBe(200);
    await settleSite();
    await postForm("/_kaku/forms/comment", comment(id, { name: "Noor" }));
    const list = await json<CommentList>(await call("/ctrl/api/comments?status=waiting", { cookie: owner }));
    expect(list.comments.find((item) => item.name === "Noor")).toMatchObject({ entryType: "note", entryTitle: "A heron on the canal again." });
  });
});
