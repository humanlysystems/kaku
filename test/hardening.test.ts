// Regression tests for access and lifecycle rules found in security review: lost-device passkey
// removal, media in the trash, media used by settings, authors' view of other drafts, and the admin
// address never hiding a page.

import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type EntryRow, saveWorkingCopy, type WorkingCopy } from "../src/content/entries";
import { randomId } from "../src/lib/crypto";
import { purgeMedia } from "../src/media/store";
import { isJsonBody } from "../src/http/respond";
import { call, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

const png = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
};

async function upload(cookie: string, place = "library"): Promise<{ id: string; url: string }> {
  const response = await call(`/ctrl/api/media?filename=photo.png&place=${place}`, { raw: png(800, 600), cookie });
  expect(response.status).toBe(201);
  return (await json<{ media: { id: string; url: string } }>(response)).media;
}

describe("security review fixes", () => {
  it("ends a person's sessions when an owner removes their lost passkey", async () => {
    const ownerCookie = await signedInAs("keeper@site.example", "owner");
    const editorCookie = await signedInAs("lost-device@site.example", "editor");
    const editorId = (await json<{ user: { id: string } }>(await call("/ctrl/api/me", { cookie: editorCookie }))).user.id;
    const passkeyId = randomId();
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, label, created_at) VALUES (?, ?, ?, 'x', -7, 'Phone', ?)").bind(passkeyId, editorId, randomId(), new Date().toISOString()).run();

    expect((await call(`/ctrl/api/users/${editorId}/passkeys/${passkeyId}`, { method: "DELETE", cookie: ownerCookie })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: editorCookie })).status).toBe(401);
  });

  it("stops serving a file as soon as it is trashed, and its sized copies with it", async () => {
    const cookie = await signedInAs("trasher@site.example", "editor");
    const media = await upload(cookie);
    expect((await call(media.url)).status).toBe(200);
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await call(media.url)).status).toBe(404);
    expect((await call(media.url.replace(/\.png$/, "-600.webp"))).status).toBe(404);

    expect((await call(`/ctrl/api/media/${media.id}/restore`, { method: "POST", cookie })).status).toBe(200);
    expect((await call(media.url)).status).toBe(200);
  });

  it("refuses a site icon, share image or project icon that is not in Media", async () => {
    const cookie = await signedInAs("missing-media@site.example", "owner");
    const settings = (await json<{ settings: { general: Record<string, unknown>; seo: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie }))).settings;
    const general = await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, iconMediaId: "constructor" }, cookie });
    expect([general.status, (await json<{ message: string }>(general)).message]).toEqual([400, "That site icon is not in Media."]);
    const seo = await call("/ctrl/api/settings/seo", { method: "PUT", body: { ...settings.seo, shareImageMediaId: "nope" }, cookie });
    expect([seo.status, (await json<{ message: string }>(seo)).message]).toEqual([400, "That share image is not in Media."]);
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "project" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    const project = await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version: entry.version, fields: { iconMediaId: "nope" } }, cookie });
    expect([project.status, (await json<{ message: string }>(project)).message]).toEqual([400, "That icon is not in Media."]);
    const media = await upload(cookie);
    expect((await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version: entry.version, fields: { iconMediaId: media.id } }, cookie })).status).toBe(200);
  });

  it("keeps the current project icon when a restored revision's icon has left Media", async () => {
    const cookie = await signedInAs("restore-icon@site.example", "owner");
    const [first, second] = [await upload(cookie), await upload(cookie)];
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "project" }, cookie }));
    let { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${id}`, { cookie }));
    let version = (await json<{ version: number }>(await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version: entry.version, fields: { iconMediaId: first.id } }, cookie }))).version;
    version = (await json<{ version: number }>(await call(`/ctrl/api/entries/${id}`, { method: "PUT", body: { version, fields: { iconMediaId: second.id } }, cookie }))).version;
    // Trashed behind the API's back: a kept revision would otherwise hold the file in use.
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), first.id).run();
    const { revisions } = await json<{ revisions: { id: string; version: number }[] }>(await call(`/ctrl/api/entries/${id}/revisions`, { cookie }));
    const old = revisions.find((revision) => revision.version === version - 1)!;
    expect((await call(`/ctrl/api/entries/${id}/revisions/${old.id}/restore`, { body: { version }, cookie })).status).toBe(200);
    ({ entry } = await json<{ entry: { version: number; fields_json: string } }>(await call(`/ctrl/api/entries/${id}`, { cookie })));
    expect(JSON.parse((entry as unknown as { fields_json: string }).fields_json).iconMediaId).toBe(second.id);
  });

  it("gives no reference to a trashed file named as an icon outside a project", async () => {
    const cookie = await signedInAs("post-icon@site.example", "owner");
    const media = await upload(cookie);
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), media.id).run();
    const post = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", body: { version: entry.version, fields: { iconMediaId: media.id } }, cookie });
    expect(await env.DB.prepare("SELECT 1 FROM media_refs WHERE media_id = ?").bind(media.id).first()).toBeNull();
  });

  it("leaves a file the purge listed alone when it was restored before the delete", async () => {
    const cookie = await signedInAs("purge-race@site.example", "owner");
    const media = await upload(cookie);
    const row = (await env.DB.prepare("SELECT id, r2_key, variants_json FROM media WHERE id = ?").bind(media.id).first<{ id: string; r2_key: string; variants_json: string }>())!;
    // Listed by the purge while trashed, then restored before purgeMedia runs.
    await purgeMedia(env, row, new Date(Date.now() + 60_000).toISOString());
    expect(await env.DB.prepare("SELECT 1 FROM media WHERE id = ?").bind(media.id).first()).not.toBeNull();
    expect(await env.MEDIA.head(row.r2_key)).not.toBeNull();
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), media.id).run();
    await purgeMedia(env, row, new Date(Date.now() + 60_000).toISOString());
    expect(await env.DB.prepare("SELECT 1 FROM media WHERE id = ?").bind(media.id).first()).toBeNull();
    expect(await env.MEDIA.head(row.r2_key)).toBeNull();
  });

  it("keeps a file trashed again since the purge listed it, and puts a row back when its objects stay", async () => {
    const cookie = await signedInAs("purge-cutoff@site.example", "owner");
    const media = await upload(cookie);
    const row = (await env.DB.prepare("SELECT id, r2_key, variants_json FROM media WHERE id = ?").bind(media.id).first<{ id: string; r2_key: string; variants_json: string }>())!;
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), media.id).run();
    await purgeMedia(env, row, new Date(Date.now() - 60_000).toISOString());
    expect(await env.DB.prepare("SELECT 1 FROM media WHERE id = ?").bind(media.id).first()).not.toBeNull();
    const failing = { ...env, MEDIA: { delete: () => Promise.reject(new Error("storage down")) } } as unknown as Env;
    await expect(purgeMedia(failing, row, new Date(Date.now() + 60_000).toISOString())).rejects.toThrow("storage down");
    expect(await env.DB.prepare("SELECT trashed_at FROM media WHERE id = ?").bind(media.id).first<{ trashed_at: string }>()).toMatchObject({ trashed_at: expect.any(String) });
  });

  it("serves no stored object that has no library row", async () => {
    await env.MEDIA.put("media/library/2026-01/stray.png", new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/png" } });
    expect((await call("/media/library/2026-01/stray.png")).status).toBe(404);
  });

  it("gives no reference to a trashed file linked from a body", async () => {
    const cookie = await signedInAs("body-link@site.example", "owner");
    const media = await upload(cookie);
    const key = (await env.DB.prepare("SELECT r2_key FROM media WHERE id = ?").bind(media.id).first<{ r2_key: string }>())!.r2_key;
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), media.id).run();
    const post = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "see", marks: [{ type: "link", attrs: { href: `/${key}` } }] }] }] });
    await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", body: { version: entry.version, body_json: body }, cookie });
    expect(await env.DB.prepare("SELECT 1 FROM media_refs WHERE media_id = ?").bind(media.id).first()).toBeNull();
  });

  it("counts the links to a file again when it is restored", async () => {
    const cookie = await signedInAs("restore-refs@site.example", "owner");
    const media = await upload(cookie);
    const key = (await env.DB.prepare("SELECT r2_key FROM media WHERE id = ?").bind(media.id).first<{ r2_key: string }>())!.r2_key;
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), media.id).run();
    const post = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${post.id}`, { cookie }));
    const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "see", marks: [{ type: "link", attrs: { href: `/${key}` } }] }] }] });
    await call(`/ctrl/api/entries/${post.id}`, { method: "PUT", body: { version: entry.version, body_json: body }, cookie });
    expect((await call(`/ctrl/api/media/${media.id}/restore`, { body: {}, cookie })).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM media_refs WHERE media_id = ? AND ref_kind = 'working' AND ref_id = ?").bind(media.id, post.id).first()).not.toBeNull();
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(409);
  });

  it("serves a sized copy only for its own original", async () => {
    const cookie = await signedInAs("copy-match@site.example", "owner");
    const media = await upload(cookie);
    const key = (await env.DB.prepare("SELECT r2_key FROM media WHERE id = ?").bind(media.id).first<{ r2_key: string }>())!.r2_key;
    const stem = key.replace(/\.[a-z0-9]+$/, "");
    await env.MEDIA.put(`${stem}-600.webp`, new Uint8Array([1]), { httpMetadata: { contentType: "image/webp" } });
    expect((await call(`/${stem}-600.webp`)).status).toBe(200);
    // A live file whose name only starts with a trashed file's stem does not unlock the trashed file's copies.
    await env.DB.prepare("UPDATE media SET r2_key = ? WHERE id = ?").bind(`${stem}-extra.png`, media.id).run();
    expect((await call(`/${stem}-600.webp`)).status).toBe(404);
  });

  it("refuses a save whose picked file is trashed after the check", async () => {
    const cookie = await signedInAs("late-trash@site.example", "owner");
    const media = await upload(cookie);
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "project" }, cookie }));
    const entry = (await env.DB.prepare("SELECT * FROM entries WHERE id = ?").bind(id).first())!;
    await env.DB.prepare("UPDATE media SET trashed_at = ? WHERE id = ?").bind(new Date().toISOString(), media.id).run();
    const next = { ...entry, fields_json: JSON.stringify({ iconMediaId: media.id }) } as unknown as WorkingCopy;
    const result = await saveWorkingCopy(env.DB, entry as unknown as EntryRow, next, { tags: [], category: null }, Number(entry.version), { userId: "u", ipPrefix: "", userAgent: "", action: "entry_saved", mediaInLibrary: [media.id] });
    expect(result.ok).toBe(false);
  });

  it("keeps the site icon in use, so it cannot be trashed", async () => {
    const cookie = await signedInAs("icon-owner@site.example", "owner");
    const media = await upload(cookie);
    const general = (await json<{ settings: { general: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie }))).settings.general;
    expect((await call("/ctrl/api/settings/general", { method: "PUT", body: { ...general, iconMediaId: media.id }, cookie })).status).toBe(200);
    expect((await call(`/ctrl/api/media/${media.id}`, { method: "DELETE", cookie })).status).toBe(409);
  });

  it("keeps authors out of the home and project folders and out of other people's draft titles", async () => {
    const editorCookie = await signedInAs("folder-editor@site.example", "editor");
    const authorCookie = await signedInAs("folder-author@site.example", "author");
    expect((await call("/ctrl/api/media?filename=a.png&place=home", { raw: png(10, 10), cookie: authorCookie })).status).toBe(403);
    expect((await call("/ctrl/api/media?filename=a.png&place=projects", { raw: png(10, 10), cookie: authorCookie })).status).toBe(403);

    const media = await upload(editorCookie);
    const created = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie: editorCookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${created.id}`, { cookie: editorCookie }));
    await call(`/ctrl/api/entries/${created.id}`, { method: "PUT", body: { version: entry.version, title: "Private draft", cover_media_id: media.id }, cookie: editorCookie });

    const forEditor = await json<{ usedIn: { title: string }[] }>(await call(`/ctrl/api/media/${media.id}`, { cookie: editorCookie }));
    expect(forEditor.usedIn.map((row) => row.title)).toContain("Private draft");
    const forAuthor = await json<{ usedIn: { title: string }[] }>(await call(`/ctrl/api/media/${media.id}`, { cookie: authorCookie }));
    expect(forAuthor.usedIn).toEqual([]);
  });

  it("refuses an admin address that a page already uses", async () => {
    const cookie = await signedInAs("mover@site.example", "owner");
    await env.DB.prepare("INSERT INTO path_owners (path, owner_kind, owner_id) VALUES ('/studio', 'entry', ?)").bind(randomId()).run();
    const security = (await json<{ settings: { security: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie }))).settings.security;
    const refused = await call("/ctrl/api/settings/security", { method: "PUT", body: { ...security, adminPath: "/studio" }, cookie });
    expect(refused.status).toBe(400);
    expect((await json<{ field?: string }>(refused)).field).toBe("adminPath");
  });

  it("caps publish calls per person", async () => {
    const email = `publisher-${randomId().slice(0, 6)}@site.example`;
    const cookie = await signedInAs(email, "author");
    const created = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    let lastStatus = 0;
    for (let attempt = 0; attempt < 125 && lastStatus !== 429; attempt++) {
      lastStatus = (await call(`/ctrl/api/entries/${created.id}/unpublish`, { body: { version: 1 }, cookie })).status;
    }
    expect(lastStatus).toBe(429);
    // Over a hundred calls in a row take longer than the default five seconds on a busy machine.
  }, 30_000);
});

describe("bodies that arrive slowly", () => {
  it("refuses a made-up session cookie without waiting for the body", async () => {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const headers = { Cookie: "__Host-hp_session=made-up", Origin: env.SITE_ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "2001:db8:cccc:1::1" };
    // The body never ends, so an answer means it was not waited for.
    const answer = await exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api/me`, { method: "PUT", headers, body: readable });
    expect(answer.status).toBe(401);
    // Ends the body so the test leaves nothing open; the refused request has already let go of it.
    await writable.close().catch(() => undefined);
  });

  it("knows JSON by one rule, however the type is written", () => {
    const asked = (type: string) => isJsonBody(new Request("https://site.example/", { method: "POST", body: "{}", headers: { "Content-Type": type } }));
    expect(["application/json", "Application/JSON; charset=utf-8", "application/json ;x=1"].map(asked)).toEqual([true, true, true]);
    expect(["application/jsonp", "text/plain"].map(asked)).toEqual([false, false]);
  });
});
