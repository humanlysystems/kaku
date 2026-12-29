import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { randomId } from "../src/lib/crypto";
import { createInvite } from "../src/auth/invites";
import { auditStatement } from "../src/db/audit";
import { ownerSessionLive } from "../src/auth/sessions";
import { sha256Hex } from "../src/lib/crypto";
import { senderAddress } from "../src/mail/outbox";
import { addUser, call, interleaved, signedInAs } from "./helpers";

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

  const openInvite = (email: string) => env.DB.prepare("SELECT 1 AS open FROM invites WHERE email = ? AND used_at IS NULL").bind(email).first();

  it("keeps a person's open invites when they are logged out everywhere, and cancels them once they stop being an owner", async () => {
    const boss = await signedInAs("invites-boss@site.example", "owner");
    for (const [name, change] of [["demoted", { role: "editor" }], ["disabled", { disabled: true }]] as const) {
      const cookie = await signedInAs(`${name}-inviter@site.example`, "owner");
      const id = (await json<{ user: { id: string } }>(await call("/ctrl/api/me", { cookie }))).user.id;
      const guest = `${name}-guest@site.example`;
      expect((await call("/ctrl/api/users/invite", { cookie, body: { email: guest, role: "owner" } })).status).toBe(200);
      expect((await call(`/ctrl/api/users/${id}/log-out-everywhere`, { cookie: boss, body: {} })).status).toBe(200);
      expect(await openInvite(guest)).toEqual({ open: 1 });
      expect((await call(`/ctrl/api/users/${id}`, { method: "PUT", cookie: boss, body: change })).status).toBe(200);
      expect(await openInvite(guest)).toBeNull();
    }
  });

  it("asks for a recent sign-in before logging someone out everywhere, and ends nothing without one", async () => {
    const boss = await signedInAs("log-out-boss@site.example", "owner");
    const other = await signedInAs("log-out-other@site.example", "editor");
    const id = (await json<{ user: { id: string } }>(await call("/ctrl/api/me", { cookie: other }))).user.id;
    const logOut = () => call(`/ctrl/api/users/${id}/log-out-everywhere`, { cookie: boss, body: {} });
    const signedInAt = (at: number) => env.DB.prepare("UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE email = 'log-out-boss@site.example')").bind(new Date(at).toISOString()).run();
    await signedInAt(Date.now() - 3600_000);
    expect((await logOut()).status).toBe(403);
    expect((await call("/ctrl/api/me", { cookie: other })).status).toBe(200);
    await signedInAt(Date.now());
    expect((await logOut()).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: other })).status).toBe(401);
  });

  it("lets an owner step down, ending their own sessions", async () => {
    await signedInAs("stays-owner@site.example", "owner");
    const cookie = await signedInAs("steps-down@site.example", "owner");
    const id = (await json<{ user: { id: string } }>(await call("/ctrl/api/me", { cookie }))).user.id;
    expect((await call(`/ctrl/api/users/${id}`, { method: "PUT", cookie, body: { role: "editor" } })).status).toBe(200);
    expect(await env.DB.prepare("SELECT role FROM users WHERE id = ?").bind(id).first()).toEqual({ role: "editor" });
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(401);
  });

  /** Sends the first part of a body and returns what sends the rest and gives the status. */
  async function slowPut(path: string, cookie: string, first: string, rest: string): Promise<() => Promise<number>> {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const headers = { Cookie: cookie, Origin: env.SITE_ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "2001:db8:dddd:1::1" };
    const held = exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api${path}`, { method: "PUT", headers, body: readable });
    const writer = writable.getWriter();
    await writer.write(new TextEncoder().encode(first));
    await new Promise((resolve) => setTimeout(resolve, 50));
    return async () => {
      await writer.write(new TextEncoder().encode(rest));
      await writer.close();
      return (await held).status;
    };
  }

  it("refuses a request whose body arrives after its owner was disabled", async () => {
    const boss = await signedInAs("slow-boss@site.example", "owner");
    const cookie = await signedInAs("slow-rogue@site.example", "owner");
    const id = (await json<{ user: { id: string } }>(await call("/ctrl/api/me", { cookie }))).user.id;
    const finishRole = await slowPut(`/users/${id}`, cookie, '{"role":"owner",', '"disabled":false}');
    // This route has no guard of its own, so only the order of body and session check refuses it.
    const finishName = await slowPut("/me", cookie, '{"adminTheme":"auto",', '"name":"Too late"}');
    expect((await call(`/ctrl/api/users/${id}`, { method: "PUT", cookie: boss, body: { disabled: true } })).status).toBe(200);
    expect([await finishRole(), await finishName()]).toEqual([401, 401]);
    expect((await env.DB.prepare("SELECT disabled_at FROM users WHERE id = ?").bind(id).first<{ disabled_at: string | null }>())?.disabled_at).not.toBeNull();
  });

  it("stores and mails no invite once the inviting owner's session has ended", async () => {
    const cookie = await signedInAs("late-inviter@site.example", "owner");
    const onlyWhile = ownerSessionLive(await sha256Hex(cookie.split("=")[1] ?? ""));
    const invite = (email: string) => createInvite(env, { email, role: "owner", invitedBy: null, adminPath: "/ctrl", siteName: "Site", onlyWhile }, (id, sent) => auditStatement(env.DB, { userId: null, action: "invite", target: id, outcome: "done" }, sent));
    expect(await invite("in-time@site.example")).not.toBeNull();
    await call("/ctrl/api/auth/logout", { cookie, body: {} });
    expect(await invite("too-late-guest@site.example")).toBeNull();
    expect(await openInvite("too-late-guest@site.example")).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM mail_outbox WHERE to_address = 'too-late-guest@site.example'").first()).toBeNull();
  });

  it("sends no invite without its audit row, and keeps one whose queue nudge failed", async () => {
    const cookie = await signedInAs("audited-inviter@site.example", "owner");
    await env.DB.prepare("CREATE TRIGGER refuse_invite_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'invite' BEGIN SELECT RAISE(ABORT, 'no audit'); END").run();
    try {
      expect((await call("/ctrl/api/users/invite", { cookie, body: { email: "unlogged@site.example", role: "editor" } })).status).toBe(500);
    } finally {
      await env.DB.prepare("DROP TRIGGER refuse_invite_audit").run();
    }
    expect(await openInvite("unlogged@site.example")).toBeNull();
    const queueDown = { ...env, MAIL_QUEUE: { sendBatch: () => Promise.reject(new Error("queue down")) } } as unknown as Env;
    const always = { sql: "1", bindings: [] };
    const id = await createInvite(queueDown, { email: "still-sent@site.example", role: "editor", invitedBy: null, adminPath: "/ctrl", siteName: "Site", onlyWhile: always }, (inviteId, sent) => auditStatement(env.DB, { userId: null, action: "invite", target: inviteId, outcome: "done" }, sent));
    expect(id).not.toBeNull();
    expect(await env.DB.prepare("SELECT status FROM mail_outbox WHERE to_address = 'still-sent@site.example'").first()).toEqual({ status: "queued" });
  });

  it("says an accepted invite was not cancelled, and logs no cancel", async () => {
    const cookie = await signedInAs("late-canceller@site.example", "owner");
    await signedInAs("just-joined@site.example", "editor");
    const { id } = (await env.DB.prepare("SELECT id FROM invites WHERE email = 'just-joined@site.example'").first<{ id: string }>())!;
    expect((await call(`/ctrl/api/invites/${id}`, { method: "DELETE", cookie })).status).toBe(409);
    expect((await call(`/ctrl/api/invites/${randomId()}`, { method: "DELETE", cookie })).status).toBe(404);
    expect(await env.DB.prepare("SELECT 1 FROM audit_log WHERE action = 'invite_cancelled' AND target = ?").bind(id).first()).toBeNull();
  });

  it("never writes access back when Disable lands while a role is being saved", async () => {
    const first = await signedInAs("race-first@site.example", "owner");
    const second = await signedInAs("race-second@site.example", "owner");
    const id = await addUser("race-target@site.example", "author");
    const role = await interleaved("PUT", `/users/${id}`, second, { role: "editor" }, () => call(`/ctrl/api/users/${id}`, { method: "PUT", cookie: first, body: { disabled: true } }));
    expect(role).toBe(409);
    expect(await env.DB.prepare("SELECT role, disabled_at IS NOT NULL AS disabled FROM users WHERE id = ?").bind(id).first()).toEqual({ role: "author", disabled: 1 });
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

  it("tells an editor which networks are filled in, without the handles", async () => {
    const owner = await signedInAs("social-owner@site.example", "owner");
    const editor = await signedInAs("social-editor@site.example", "editor");
    const { settings } = await json<{ settings: { general: { social: Record<string, string> } } }>(await call("/ctrl/api/settings", { cookie: owner }));
    expect((await call("/ctrl/api/settings/general", { method: "PUT", body: { ...settings.general, social: { mastodon: "@name@social.example", github: "yoursite" } }, cookie: owner })).status).toBe(200);
    const response = await call("/ctrl/api/appearance", { cookie: editor });
    const text = await response.text();
    expect((JSON.parse(text) as { socialNetworks: string[] }).socialNetworks).toEqual(["github", "mastodon"]);
    expect(text).not.toContain("@name@social.example");
  });

  it("saves Email and forms with an owner or editor to notify, and SEO with its new fields", async () => {
    const cookie = await signedInAs("email-tab@site.example", "owner");
    const data = await json<{ settings: { email: Record<string, unknown>; seo: Record<string, unknown> }; mailFrom: string }>(await call("/ctrl/api/settings", { cookie }));
    expect(data.mailFrom).toBe(`noreply@${env.SITE_HOST}`);
    expect(senderAddress("www.site.example")).toBe("noreply@site.example");
    expect(senderAddress("kaku.someone.workers.dev", "site.example")).toBe("noreply@site.example");
    expect(senderAddress("kaku.someone.workers.dev")).toBe("noreply@kaku.someone.workers.dev");
    expect(senderAddress("www.own.example", "site.example")).toBe("noreply@own.example");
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
