import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { randomId } from "../src/lib/crypto";
import { senderAddress } from "../src/mail/outbox";
import { addUser, call, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

const addPasskey = async (userId: string): Promise<string> => {
  const id = randomId();
  await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, label, created_at) VALUES (?, ?, ?, 'x', -7, 'Phone', ?)").bind(id, userId, randomId(), new Date().toISOString()).run();
  return id;
};

describe("Manage a user", () => {
  it("shows one person with their passkeys and open sessions", async () => {
    const cookie = await signedInAs("manager@site.example", "owner");
    const editorId = await addUser("managed@site.example", "editor");
    await addPasskey(editorId);
    const detail = await json<{ user: { email: string }; passkeys: { label: string; algorithm: number }[]; sessions: number }>(await call(`/ctrl/api/users/${editorId}`, { cookie }));
    expect(detail.user.email).toBe("managed@site.example");
    expect(detail.passkeys).toEqual([expect.objectContaining({ label: "Phone", algorithm: -7 })]);
    expect(detail.sessions).toBe(0);
    expect((await call(`/ctrl/api/users/${randomId()}`, { cookie })).status).toBe(404);
  });

  it("removes an editor's passkey but keeps an owner's last one while their codes are off", async () => {
    const cookie = await signedInAs("remover@site.example", "owner");
    const editorId = await addUser("lost-phone@site.example", "editor");
    const editorKey = await addPasskey(editorId);
    expect((await call(`/ctrl/api/users/${editorId}/passkeys/${editorKey}`, { method: "DELETE", cookie })).status).toBe(200);

    const ownerId = await addUser("other-owner@site.example", "owner");
    const ownerKey = await addPasskey(ownerId);
    const refused = await call(`/ctrl/api/users/${ownerId}/passkeys/${ownerKey}`, { method: "DELETE", cookie });
    expect(refused.status).toBe(409);
    // The log holds the removal that happened and nothing about the one that did not.
    const { results } = await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'passkey_removed' AND (target LIKE ? OR target LIKE ?)").bind(`${editorId}:%`, `${ownerId}:%`).all();
    expect(results).toEqual([{ target: `${editorId}:${editorKey}` }]);
  });

  it("names the only owner when refusing to demote them", async () => {
    const cookie = await signedInAs("only-owner@site.example", "owner");
    const me = (await json<{ user: { id: string } }>(await call("/ctrl/api/me", { cookie }))).user.id;
    const { results } = await env.DB.prepare("SELECT id FROM users WHERE role = 'owner' AND disabled_at IS NULL AND id != ?").bind(me).all<{ id: string }>();
    for (const row of results) await env.DB.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").bind(new Date().toISOString(), row.id).run();
    const refused = await call(`/ctrl/api/users/${me}`, { method: "PUT", body: { role: "editor" }, cookie });
    expect(refused.status).toBe(409);
    expect((await json<{ message: string }>(refused)).message).toContain("is the only owner");
  });

  it("keeps editors away from another person's details", async () => {
    const cookie = await signedInAs("nosy@site.example", "editor");
    const ownerId = await addUser("private@site.example", "owner");
    expect((await call(`/ctrl/api/users/${ownerId}`, { cookie })).status).toBe(403);
  });
});

describe("settings groups for the admin tabs", () => {
  it("stores social profiles as handles and refuses addresses", async () => {
    const cookie = await signedInAs("social@site.example", "owner");
    const { settings } = await json<{ settings: { general: Record<string, unknown> } }>(await call("/ctrl/api/settings", { cookie }));
    const ok = await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, social: { github: "yoursite", mastodon: "@name@social.example", youtube: "@channel" } }, cookie });
    expect(ok.status).toBe(200);
    expect((await json<{ settings: { social: Record<string, string> } }>(ok)).settings.social).toEqual({ github: "yoursite", mastodon: "@name@social.example", youtube: "channel" });
    const refused = await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, social: { github: "https://github.com/yoursite" } }, cookie });
    expect(refused.status).toBe(400);
    expect((await json<{ field: string }>(refused)).field).toBe("social.github");
  });

  it("saves Email and forms with an owner or editor to notify, and SEO with its new fields", async () => {
    const cookie = await signedInAs("email-tab@site.example", "owner");
    const data = await json<{ settings: { email: Record<string, unknown>; seo: Record<string, unknown> }; mailFrom: string }>(await call("/ctrl/api/settings", { cookie }));
    expect(data.mailFrom).toBe(`noreply@${env.SITE_HOST}`);
    expect(senderAddress("www.site.example")).toBe("noreply@site.example");
    expect(data.settings.email).toEqual({ contactForm: true, notifyUserId: null, translateMessages: true });
    const editorId = await addUser("inbox@site.example", "editor");
    const authorId = await addUser("writer@site.example", "author");
    expect((await call("/ctrl/api/settings/email", { method: "PUT", body: { ...data.settings.email, notifyUserId: editorId }, cookie })).status).toBe(200);
    const refused = await call("/ctrl/api/settings/email", { method: "PUT", body: { ...data.settings.email, notifyUserId: authorId }, cookie });
    expect((await json<{ field: string }>(refused)).field).toBe("notifyUserId");

    const seo = { ...data.settings.seo, searchTitle: "Field notes", defaultDescription: "Short notes.", llmsTxt: false };
    expect((await call("/ctrl/api/settings/seo", { method: "PUT", body: seo, cookie })).status).toBe(200);
    expect((await call("/ctrl/api/settings/seo", { method: "PUT", body: { ...seo, llmsSummary: "x".repeat(301) }, cookie })).status).toBe(400);
  });
});
