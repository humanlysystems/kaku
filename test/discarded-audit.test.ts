// What happens to discarded comments and messages after 30 days, and what the audit log records about
// moderation and refused permissions.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runCron } from "../src/cron";
import { RATE_LIMITS } from "../src/config";
import { LAST_ERASE_KEY, readSiteState } from "../src/db/site-state";
import { eraseDiscarded } from "../src/forms/cleanup";
import { call, signedInAs } from "./helpers";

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

  it("stops recording a person's refusals past the hourly limit", async () => {
    const cookie = await signedInAs("audit-flood@site.example", "author");
    const me = ((await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string } }).user.id;
    for (let index = 0; index < RATE_LIMITS.refusalRecord.limit + 3; index++) expect((await call("/ctrl/api/users", { cookie })).status).toBe(403);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE user_id = ? AND action = 'permission'").bind(me).first<{ n: number }>();
    expect(rows?.n).toBe(RATE_LIMITS.refusalRecord.limit);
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
