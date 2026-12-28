// What happens to discarded comments and messages after 30 days, and what the audit log records about
// moderation and refused permissions.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runCron } from "../src/cron";
import { RATE_LIMITS } from "../src/config";
import { LAST_ERASE_KEY, readSiteState } from "../src/db/site-state";
import { eraseDiscarded } from "../src/forms/cleanup";
import { DEFAULT_SETTINGS, writeSettingsStatement } from "../src/db/settings";
import { isSpamNetwork, networkHash } from "../src/forms/network";
import { call, postForm, signedInAs } from "./helpers";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

async function addComment(status: string, discardedAt: string | null = null, parentId: string | null = null): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO comments (id, entry_id, parent_id, depth, name, email, email_hash, name_hash, body, status, created_at, ip_hash, discarded_at) VALUES (?, 'no-entry', ?, 0, 'Reader', 'reader@mail.example', 'eh', 'nh', 'Words', ?, ?, 'ip', ?)")
    .bind(id, parentId, status, ago(90), discardedAt)
    .run();
  return id;
}

async function addMessage(status: string, discardedAt: string | null = null): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash, discarded_at) VALUES (?, 'Sender', 'sender@mail.example', 'h', 'Words', ?, ?, 'ip', ?)")
    .bind(id, status, ago(90), discardedAt)
    .run();
  return id;
}

const comment = (id: string) => env.DB.prepare("SELECT status, name, email, email_hash, name_hash, ip_hash, body, discarded_at FROM comments WHERE id = ?").bind(id).first<Record<string, string | null>>();
const message = (id: string) => env.DB.prepare("SELECT status, discarded_at FROM messages WHERE id = ?").bind(id).first<{ status: string; discarded_at: string | null }>();
const actionsFor = async (target: string) => (await env.DB.prepare("SELECT action, outcome FROM audit_log WHERE target = ? OR target LIKE ? ORDER BY rowid").bind(target, `${target}:%`).all<{ action: string; outcome: string }>()).results.map((row) => `${row.action} ${row.outcome}`);

describe("erasing what was discarded", () => {
  it("gives old items a full 30 days from when they are first seen as discarded", async () => {
    const [spam, deleted, mail] = [await addComment("spam"), await addComment("deleted"), await addMessage("spam")];
    await eraseDiscarded(env);
    expect((await comment(spam))?.discarded_at).toBeTruthy();
    expect(await comment(deleted)).toMatchObject({ name: "Reader", body: "Words" });
    expect((await message(mail))?.discarded_at).toBeTruthy();
  });

  it("deletes spam, blanks deleted comments and leaves everything else", async () => {
    const [spam, recent, deleted, mail, archived] = [await addComment("spam", ago(31)), await addComment("spam", ago(29)), await addComment("deleted", ago(31)), await addMessage("spam", ago(31)), await addMessage("archived")];
    const reply = await addComment("approved", null, deleted);
    await runCron(env, Date.UTC(2026, 11, 22, 12, 0));
    expect(await comment(spam)).not.toBeNull();
    await runCron(env, Date.UTC(2026, 11, 22, 3, 0));
    expect(await comment(spam)).toBeNull();
    expect(await comment(recent)).toMatchObject({ body: "Words" });
    expect(await comment(deleted)).toMatchObject({ status: "deleted", name: "", email: null, email_hash: null, name_hash: null, ip_hash: "", body: "" });
    expect(await comment(reply)).toMatchObject({ body: "Words", discarded_at: null });
    expect(await message(mail)).toBeNull();
    expect((await message(archived))?.status).toBe("archived");
  });

  it("starts the 30 days again when a person moves an item out of Spam and back", async () => {
    const cookie = await signedInAs("discard-owner@site.example", "owner");
    const [spam, mail, noted] = [await addComment("spam", ago(29)), await addMessage("spam", ago(29)), await addMessage("spam", ago(29))];
    for (const path of [`/comments/${spam}/not-spam`, `/comments/${spam}/spam`, `/messages/${mail}/not-spam`, `/messages/${mail}/spam`]) expect((await call(`/ctrl/api${path}`, { body: {}, cookie })).status).toBe(200);
    expect((await comment(spam))?.discarded_at).toBeNull();
    expect((await message(mail))?.discarded_at).toBeNull();
    expect((await call(`/ctrl/api/messages/${noted}`, { method: "PUT", body: { status: "spam", note: "Seen before" }, cookie })).status).toBe(200);
    expect((await message(noted))?.discarded_at).toBeTruthy();
  });
});

describe("repeated spam from one network", () => {
  const contact = async (email: string, ip: string) => {
    const response = await postForm("/_kaku/forms/contact", { name: "Sender", email, body: "Hello", website: "", "cf-turnstile-response": "t" }, { ip });
    expect(response.headers.get("Location")).toBe("/contact?message=sent#message-sent");
    return (await env.DB.prepare("SELECT id, status, ip_hash FROM messages WHERE email = ?").bind(email).first<{ id: string; status: string; ip_hash: string }>())!;
  };

  it("sends the next message to Spam after two, without counting itself, until one is marked Not spam", async () => {
    await writeSettingsStatement(env.DB, "email", { ...DEFAULT_SETTINGS.email, contactForm: true, translateMessages: false }, null).run();
    const cookie = await signedInAs("network-owner@site.example", "owner");
    // An IPv6 visitor changes address within one /64, so all of it counts as one network.
    const ip = "2001:db8:77:1::1";
    const network = await networkHash(env, ip);
    expect(await networkHash(env, "2001:db8:77:1::9")).toBe(network);
    const first = await contact("net1@mail.example", ip);
    expect(first).toMatchObject({ status: "new", ip_hash: network });
    expect((await call(`/ctrl/api/messages/${first.id}/spam`, { body: {}, cookie })).status).toBe(200);
    expect(await isSpamNetwork(env.DB, network)).toBe(false);
    const comment1 = await addComment("spam");
    await env.DB.prepare("UPDATE comments SET ip_hash = ?, created_at = ? WHERE id = ?").bind(network, ago(1), comment1).run();
    const caught = await contact("net2@mail.example", ip);
    expect(caught).toMatchObject({ status: "spam", ip_hash: "" });
    expect(await actionsFor(caught.id)).toEqual(["message_marked_spam done"]);
    expect((await contact("elsewhere@mail.example", "2001:db8:77:2::1")).status).toBe("new");
    expect((await call(`/ctrl/api/messages/${first.id}/not-spam`, { body: {}, cookie })).status).toBe(200);
    expect((await contact("net3@mail.example", ip)).status).toBe("new");
  });

  it("forgets the network after 30 days", async () => {
    const [old, recent] = [await addMessage("read"), await addMessage("read")];
    await env.DB.prepare("UPDATE messages SET created_at = ? WHERE id = ?").bind(ago(29), recent).run();
    await eraseDiscarded(env);
    const hash = async (id: string) => (await env.DB.prepare("SELECT ip_hash FROM messages WHERE id = ?").bind(id).first<{ ip_hash: string }>())?.ip_hash;
    expect([await hash(old), await hash(recent)]).toEqual(["", "ip"]);
  });
});

describe("site versions that hold erased comments", () => {
  const erase = async (wasPublic: number, status: string, discardedAt: string) => {
    const id = await addComment(status, discardedAt);
    await env.DB.prepare("UPDATE comments SET was_public = ? WHERE id = ?").bind(wasPublic, id).run();
    await eraseDiscarded(env);
    return readSiteState(env.DB, LAST_ERASE_KEY);
  };

  it("rules out versions from before a public comment was discarded, and never fewer", async () => {
    await env.DB.prepare("DELETE FROM site_state WHERE key = ?").bind(LAST_ERASE_KEY).run();
    const [older, newer] = [ago(60), ago(40)];
    expect(await erase(0, "spam", newer)).toBeNull();
    expect(await erase(1, "deleted", newer)).toBe(newer);
    expect(await erase(1, "spam", older)).toBe(newer);
    expect(await erase(1, "deleted", ago(29))).toBe(newer);
  });

  it("remembers that a comment was public when a person discards it", async () => {
    const cookie = await signedInAs("public-owner@site.example", "owner");
    const wasPublic = async (status: string) => {
      const id = await addComment(status);
      expect((await call(`/ctrl/api/comments/${id}/spam`, { body: {}, cookie })).status).toBe(200);
      expect((await call(`/ctrl/api/comments/${id}`, { method: "DELETE", cookie })).status).toBe(200);
      return (await env.DB.prepare("SELECT was_public FROM comments WHERE id = ?").bind(id).first<{ was_public: number }>())?.was_public;
    };
    expect(await wasPublic("approved")).toBe(1);
    expect(await wasPublic("waiting")).toBe(0);
  });
});

describe("the audit log", () => {
  it("records comment moderation and replies by id", async () => {
    const cookie = await signedInAs("audit-owner@site.example", "owner");
    const id = await addComment("waiting");
    expect((await call(`/ctrl/api/comments/${id}/reply`, { body: { body: "Thanks" }, cookie })).status).toBe(201);
    expect((await call(`/ctrl/api/comments/${id}/spam`, { body: {}, cookie })).status).toBe(200);
    expect((await call(`/ctrl/api/comments/${id}/approve`, { body: {}, cookie })).status).toBe(409);
    expect((await call(`/ctrl/api/comments/${id}/not-spam`, { body: {}, cookie })).status).toBe(200);
    expect((await call(`/ctrl/api/comments/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect(await actionsFor(id)).toEqual(["comment_approved done", "comment_replied done", "comment_marked_spam done", "comment_marked_not_spam done", "comment_deleted done"]);
  });

  it("records one row when two people approve the same comment at once", async () => {
    const cookie = await signedInAs("audit-race@site.example", "owner");
    const id = await addComment("waiting");
    await Promise.all([1, 2].map(() => call(`/ctrl/api/comments/${id}/approve`, { body: {}, cookie })));
    expect(await actionsFor(id)).toEqual(["comment_approved done"]);
  });

  it("records message changes but not opening a message", async () => {
    const cookie = await signedInAs("audit-inbox@site.example", "owner");
    const id = await addMessage("new");
    const put = (body: Record<string, string>) => call(`/ctrl/api/messages/${id}`, { method: "PUT", body, cookie });
    expect((await put({ status: "read" })).status).toBe(200);
    expect(await actionsFor(id)).toEqual([]);
    await put({ status: "archived" });
    await put({ status: "archived", note: "Answered" });
    await put({ status: "archived", note: "Answered" });
    await call(`/ctrl/api/messages/${id}/spam`, { body: {}, cookie });
    expect(await actionsFor(id)).toEqual(["message_updated done", "message_updated done", "message_marked_spam done"]);
  });

  it("records one row when two people move the same message at once", async () => {
    const cookie = await signedInAs("audit-inbox-race@site.example", "owner");
    const id = await addMessage("read");
    await Promise.all([1, 2].map(() => call(`/ctrl/api/messages/${id}`, { method: "PUT", body: { status: "archived" }, cookie })));
    expect(await actionsFor(id)).toEqual(["message_updated done"]);
    await Promise.all([1, 2].map(() => call(`/ctrl/api/messages/${id}/spam`, { body: {}, cookie })));
    expect(await actionsFor(id)).toEqual(["message_updated done", "message_marked_spam done"]);
  });

  it("records every change when two people move one message to different places at once", async () => {
    const cookie = await signedInAs("audit-inbox-two@site.example", "owner");
    const id = await addMessage("read");
    const put = (status: string) => call(`/ctrl/api/messages/${id}`, { method: "PUT", body: { status }, cookie });
    const answers = await Promise.all([put("archived"), put("spam")]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const { results } = await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'message_updated' AND target LIKE ? ORDER BY rowid").bind(`${id}:%`).all<{ target: string }>();
    expect(results).toHaveLength(2);
    expect(results.at(-1)?.target).toBe(`${id}:${(await message(id))?.status}`);
  });

  it("stops recording a person's refusals past the hourly limit", async () => {
    const cookie = await signedInAs("audit-flood@site.example", "author");
    const me = ((await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string } }).user.id;
    for (let index = 0; index < RATE_LIMITS.refusalRecord.limit + 3; index++) expect((await call("/ctrl/api/users", { cookie })).status).toBe(403);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE user_id = ? AND action = 'permission'").bind(me).first<{ n: number }>();
    expect(rows?.n).toBe(RATE_LIMITS.refusalRecord.limit);
  });

  it("records profile, alt text and settings edits by what changed, and nothing for an unchanged save", async () => {
    const cookie = await signedInAs("audit-edits@site.example", "owner");
    const { user } = (await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string; name: string } };
    const mediaId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, sha256, uploaded_by, uploaded_at) VALUES (?, ?, 'a.jpg', 'image/jpeg', 1, 'x', ?, ?)").bind(mediaId, `media/${mediaId}.jpg`, user.id, ago(0)).run();
    const { settings } = (await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: { security: Record<string, unknown>; reading: { comments: Record<string, unknown> } } };
    const put = async (path: string, body: unknown) => expect((await call(`/ctrl/api${path}`, { method: "PUT", body, cookie })).status).toBe(200);
    for (let save = 0; save < 2; save++) {
      await put("/me", { name: "New name", adminTheme: "dark" });
      await put(`/media/${mediaId}`, { alt: "A quiet street" });
    }
    // The colour switch sends no name, which stays as it is.
    await put("/me", { adminTheme: "light" });
    expect(((await (await call("/ctrl/api/me", { cookie })).json()) as { user: object }).user).toMatchObject({ name: "New name", adminTheme: "light" });
    await put("/settings/security", { ...settings.security, ownerEmailCodes: true });
    await put("/settings/security", settings.security);
    const { reading } = settings;
    await put("/settings/reading", { ...reading, comments: { ...reading.comments, enabled: !reading.comments.enabled } });
    await put("/settings/reading", reading);
    const { results } = await env.DB.prepare("SELECT action, target FROM audit_log WHERE user_id = ? AND action IN ('profile_updated', 'media_alt_updated', 'settings_saved') ORDER BY rowid").bind(user.id).all();
    expect(results).toEqual([
      { action: "profile_updated", target: "name,adminTheme" },
      { action: "media_alt_updated", target: mediaId },
      { action: "profile_updated", target: "adminTheme" },
      { action: "settings_saved", target: "security:ownerEmailCodes=true" },
      { action: "settings_saved", target: "security:ownerEmailCodes=false" },
      { action: "settings_saved", target: `reading:comments.enabled=${!reading.comments.enabled}` },
      { action: "settings_saved", target: `reading:comments.enabled=${reading.comments.enabled}` },
    ]);
  });

  it("records refused permissions, but not the editor's own routine reads", async () => {
    const cookie = await signedInAs("audit-author@site.example", "author");
    const me = ((await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string } }).user.id;
    for (const path of ["/users", "/settings", "/appearance"]) expect((await call(`/ctrl/api${path}`, { cookie })).status).toBe(403);
    expect((await call("/ctrl/api/comments/some-id/approve", { body: {}, cookie })).status).toBe(403);
    const { results } = await env.DB.prepare("SELECT target, outcome FROM audit_log WHERE user_id = ? AND action = 'permission' ORDER BY rowid").bind(me).all();
    expect(results).toEqual([
      { target: "GET /users", outcome: "refused" },
      { target: "POST /comments/some-id/approve", outcome: "refused" },
    ]);
  });
});
