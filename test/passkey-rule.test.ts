// "Everyone must use a passkey" (Settings › Security) and lifting the block that wrong codes put on an
// address.

import { endSessionStatement, markReauthenticatedStatement, rotateSessionStatement } from "../src/auth/sessions";
import { sha256Hex } from "../src/lib/crypto";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { RATE_LIMITS } from "../src/config";
import { randomId } from "../src/lib/crypto";
import { COSE_ALG } from "../src/auth/cose";
import { DEFAULT_SETTINGS, replaceSettingsStatement, isSettingsConflict, storedSettings } from "../src/db/settings";
import { rateLimit, underLimit } from "../src/limiter";
import { addUser, call, cookieFrom, inviteToken, makeKey, makeRegistration, signedInAs } from "./helpers";

const RULE_ON = { adminPath: "/ctrl", ownerEmailCodes: false, requirePasskeys: true, newDeviceEmail: false };
const RULE_OFF = { ...RULE_ON, requirePasskeys: false };

// Delivery blanks the code, and the queue may deliver before a test looks, so a trigger keeps a copy.
beforeAll(async () => {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS test_codes (to_address TEXT, subject TEXT)").run();
  await env.DB.prepare("CREATE TRIGGER IF NOT EXISTS keep_test_code AFTER INSERT ON mail_outbox WHEN NEW.kind = 'sign_in_code' BEGIN INSERT INTO test_codes VALUES (NEW.to_address, NEW.subject); END").run();
});

afterEach(() => env.DB.prepare("DELETE FROM settings WHERE key = 'security'").run());

const idOf = async (email: string) => (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!.id;
const givePasskey = async (email: string) =>
  env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(randomId(), await idOf(email), randomId(), new Date().toISOString()).run();
const saveSecurity = (cookie: string, body: Record<string, unknown>) => call("/ctrl/api/settings/security", { method: "PUT", cookie, body });
const mustAdd = async (cookie: string) => ((await (await call("/ctrl/api/me", { cookie })).json()) as { mustAddPasskey: boolean; passkeysForAll: boolean });

async function ownerWithPasskey(email: string): Promise<string> {
  const cookie = await signedInAs(email, "owner");
  await givePasskey(email);
  return cookie;
}

async function codeSignIn(email: string): Promise<Response> {
  await call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
  const row = await env.DB.prepare("SELECT subject FROM test_codes WHERE to_address = ? ORDER BY rowid DESC LIMIT 1").bind(email).first<{ subject: string }>();
  return call("/ctrl/api/auth/code/verify", { body: { email, code: row?.subject.match(/\d{6}/)?.[0] ?? "" } });
}

describe("everyone must use a passkey", () => {
  it("is refused while the owner turning it on has no passkey", async () => {
    const cookie = await signedInAs("no-key-owner@site.example", "owner");
    expect((await saveSecurity(cookie, RULE_ON)).status).toBe(409);
    await givePasskey("no-key-owner@site.example");
    expect((await saveSecurity(cookie, RULE_ON)).status).toBe(200);
  });

  it("stops people who are already signed in at their next request, until they add a passkey", async () => {
    const owner = await ownerWithPasskey("rule-owner@site.example");
    const author = await signedInAs("signed-in@site.example", "author");
    expect((await call("/ctrl/api/entries?type=post", { cookie: author })).status).toBe(200);
    await saveSecurity(owner, RULE_ON);
    expect((await call("/ctrl/api/entries?type=post", { cookie: author })).status).toBe(403);
    expect(await mustAdd(author)).toMatchObject({ mustAddPasskey: true, passkeysForAll: true });
    expect((await call("/ctrl/api/entries?type=post", { cookie: owner })).status).toBe(200);

    const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: author })).json()) as { challenge: string };
    const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
    const added = await call("/ctrl/api/me/passkeys", { cookie: author, body: { credential: { response }, label: "Mac" } });
    expect(added.status).toBe(200);
    expect((await call("/ctrl/api/entries?type=post", { cookie: cookieFrom(added) })).status).toBe(200);
  });

  it("holds an invited person at the same step", async () => {
    await saveSecurity(await ownerWithPasskey("inviter@site.example"), RULE_ON);
    const invited = cookieFrom(await call("/ctrl/api/auth/invite", { body: { token: await inviteToken("invited@site.example", "editor"), name: "New" } }));
    expect((await mustAdd(invited)).mustAddPasskey).toBe(true);
    expect((await call("/ctrl/api/dashboard", { cookie: invited })).status).toBe(403);
  });

  it("lets an emailed code reach only that step, for an owner past the first 7 days too", async () => {
    await saveSecurity(await ownerWithPasskey("codes-owner@site.example"), RULE_ON);
    for (const role of ["author", "owner"] as const) {
      const email = `code-${role}@site.example`;
      await addUser(email, role);
      await env.DB.prepare("UPDATE users SET first_sign_in_at = '2020-01-01T00:00:00.000Z' WHERE email = ?").bind(email).run();
      const signedIn = await codeSignIn(email);
      expect(signedIn.status, role).toBe(200);
      expect((await call("/ctrl/api/dashboard", { cookie: cookieFrom(signedIn) })).status, role).toBe(403);
    }
  });

  it("turns codes for owners off, stays on when a save leaves it out, and is written to the audit log", async () => {
    const owner = await ownerWithPasskey("audited@site.example");
    await saveSecurity(owner, { ...RULE_OFF, ownerEmailCodes: true });
    const { settings } = (await (await saveSecurity(owner, { ...RULE_ON, ownerEmailCodes: true })).json()) as { settings: Record<string, unknown> };
    expect(settings).toMatchObject({ requirePasskeys: true, ownerEmailCodes: false });
    const row = await env.DB.prepare("SELECT target FROM audit_log WHERE user_id = ? AND action = 'settings_saved' ORDER BY rowid DESC LIMIT 1").bind(await idOf("audited@site.example")).first<{ target: string }>();
    expect(row?.target).toContain("requirePasskeys=true");

    const { requirePasskeys: _omitted, ...without } = RULE_ON;
    expect(((await (await saveSecurity(owner, without)).json()) as { settings: Record<string, unknown> }).settings.requirePasskeys).toBe(true);
    expect((await codeSignIn("audited@site.example")).status).toBe(401);
  });

  it("is not lifted by a tab that saves another switch without having seen the rule", async () => {
    const owner = await ownerWithPasskey("stale-tab@site.example");
    await saveSecurity(owner, RULE_ON);
    const { settings } = (await (await saveSecurity(owner, { newDeviceEmail: true })).json()) as { settings: Record<string, unknown> };
    expect(settings).toEqual({ ...RULE_ON, newDeviceEmail: true, sessionIdleMinutes: 15, sessionMaxHours: 24 });
  });

  it("ends what an emailed code opened for owners with a passkey, but not the session saving it", async () => {
    const saver = await ownerWithPasskey("ends-codes@site.example");
    await saveSecurity(saver, { ...RULE_OFF, ownerEmailCodes: true });
    const email = "mailbox-owner@site.example";
    const byInvite = await ownerWithPasskey(email);
    const byCode = cookieFrom(await codeSignIn(email));
    const status = async (cookie: string) => (await call("/ctrl/api/me", { cookie })).status;
    expect(await status(byCode)).toBe(200);
    expect((await saveSecurity(saver, { requirePasskeys: true })).status).toBe(200);
    expect([await status(byCode), await status(byInvite), await status(saver)]).toEqual([401, 200, 200]);
  });

  it("cancels an email change asked for from such a session, even one logged out since, and no other", async () => {
    const saver = await ownerWithPasskey("cancels-change@site.example");
    await saveSecurity(saver, { ...RULE_OFF, ownerEmailCodes: true });
    const askFor = async (cookie: string, address: string) => expect((await call("/ctrl/api/account/email", { cookie, body: { email: address } })).status).toBe(200);
    const byCode = "moved-by-code@site.example";
    const byInvite = "moved-by-invite@site.example";
    await ownerWithPasskey(byCode);
    const mailbox = cookieFrom(await codeSignIn(byCode));
    await askFor(mailbox, "attacker@site.example");
    await call("/ctrl/api/auth/logout", { cookie: mailbox, body: {} });
    await askFor(await ownerWithPasskey(byInvite), "own-new-address@site.example");
    await askFor(saver, "saver-new-address@site.example");

    expect((await saveSecurity(saver, { ownerEmailCodes: false })).status).toBe(200);
    const pending = async (email: string) => env.DB.prepare("SELECT 1 AS found FROM email_changes WHERE user_id = ? AND used_at IS NULL").bind(await idOf(email)).first();
    expect([await pending(byCode), await pending(byInvite), await pending("cancels-change@site.example")]).toEqual([null, { found: 1 }, { found: 1 }]);
  });

  it("cancels the invites sent from such a session, and no others", async () => {
    const saver = await ownerWithPasskey("cancels-invites@site.example");
    await saveSecurity(saver, { ...RULE_OFF, ownerEmailCodes: true });
    const email = "invites-by-code@site.example";
    const byPasskey = await ownerWithPasskey(email);
    const invite = async (cookie: string, address: string) => expect((await call("/ctrl/api/users/invite", { cookie, body: { email: address, role: "owner" } })).status).toBe(200);
    await invite(byPasskey, "before-code@site.example");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await invite(cookieFrom(await codeSignIn(email)), "from-code@site.example");
    await invite(saver, "from-saver@site.example");
    expect((await saveSecurity(saver, { ownerEmailCodes: false })).status).toBe(200);
    const { results } = await env.DB.prepare("SELECT email FROM invites WHERE used_at IS NULL AND email IN ('before-code@site.example', 'from-code@site.example', 'from-saver@site.example') ORDER BY email").all<{ email: string }>();
    expect(results.map((row) => row.email)).toEqual(["before-code@site.example", "from-saver@site.example"]);
  });

  it("keeps an invite sent under a passkey before the same session was confirmed with a code", async () => {
    const saver = await ownerWithPasskey("confirmed-saver@site.example");
    await saveSecurity(saver, { ...RULE_OFF, ownerEmailCodes: true });
    const email = "confirmed-later@site.example";
    let cookie = await ownerWithPasskey(email);
    const invite = async (address: string) => expect((await call("/ctrl/api/users/invite", { cookie, body: { email: address, role: "owner" } })).status).toBe(200);
    await invite("under-passkey@site.example");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const old = await sha256Hex(cookie.split("=")[1] ?? "");
    const rotated = await rotateSessionStatement(env.DB, old);
    await env.DB.batch([rotated.statement, markReauthenticatedStatement(env.DB, rotated.tokenHash, "code"), endSessionStatement(env.DB, old)]);
    cookie = `__Host-hp_session=${rotated.token}`;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await invite("after-code@site.example");
    expect((await saveSecurity(saver, { ownerEmailCodes: false })).status).toBe(200);
    const { results } = await env.DB.prepare("SELECT email FROM invites WHERE used_at IS NULL AND email IN ('under-passkey@site.example', 'after-code@site.example')").all<{ email: string }>();
    expect(results).toEqual([{ email: "under-passkey@site.example" }]);
  });

  it("is never lost to another owner saving a different switch at the same moment", async () => {
    const one = await ownerWithPasskey("saves-first@site.example");
    const two = await ownerWithPasskey("saves-second@site.example");
    for (let round = 0; round < 10; round++) {
      await saveSecurity(one, RULE_OFF);
      const [rule, notice] = await Promise.all([saveSecurity(one, { requirePasskeys: true }), saveSecurity(two, { newDeviceEmail: true })]);
      expect([200, 409]).toContain(rule.status);
      expect([200, 409]).toContain(notice.status);
      const stored = JSON.parse((await storedSettings(env.DB, "security")) ?? "{}") as Record<string, unknown>;
      expect(stored).toMatchObject({ requirePasskeys: rule.status === 200, newDeviceEmail: notice.status === 200 });
    }
  });

  it("undoes the whole save when the stored settings are not the ones it was built from", async () => {
    const userId = await addUser("conflict@site.example", "owner");
    const save = (expected: string | null) =>
      env.DB.batch([env.DB.prepare("UPDATE users SET name = 'Changed' WHERE id = ?").bind(userId), replaceSettingsStatement(env.DB, "security", expected, { ...DEFAULT_SETTINGS.security, ...RULE_ON }, userId)]);
    const error = await save("{}").catch((reason: unknown) => reason);
    expect(isSettingsConflict(error)).toBe(true);
    expect(await env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(userId).first()).toEqual({ name: "Test" });
    await save(null);
    expect(isSettingsConflict(await save(null).catch((reason: unknown) => reason))).toBe(true);
    await save(await storedSettings(env.DB, "security"));
  });

  it("changes nothing while it is off", async () => {
    await saveSecurity(await ownerWithPasskey("off-owner@site.example"), RULE_OFF);
    const author = await signedInAs("code-only@site.example", "author");
    expect(await mustAdd(author)).toMatchObject({ mustAddPasskey: false, passkeysForAll: false });
  });
});

describe("an owner past the first 7 days without a passkey", () => {
  const lateOwner = async (email: string): Promise<string> => {
    await addUser(email, "owner");
    await env.DB.prepare("UPDATE users SET first_sign_in_at = '2020-01-01T00:00:00.000Z' WHERE email = ?").bind(email).run();
    const signedIn = await codeSignIn(email);
    expect(signedIn.status).toBe(200);
    return cookieFrom(signedIn);
  };

  it("still signs in with a code, but only to add a passkey, and what it is refused is recorded", async () => {
    const email = "late-owner@site.example";
    const cookie = await lateOwner(email);
    expect(await mustAdd(cookie)).toMatchObject({ mustAddPasskey: true, passkeysForAll: false });
    expect((await call("/ctrl/api/dashboard", { cookie })).status).toBe(403);
    expect((await call("/ctrl/api/me", { method: "PUT", cookie, body: { name: "Changed", adminTheme: "dark" } })).status).toBe(403);
    const { results } = await env.DB.prepare("SELECT target, outcome FROM audit_log WHERE user_id = ? AND action = 'permission' ORDER BY rowid").bind(await idOf(email)).all();
    expect(results).toEqual([{ target: "GET /dashboard", outcome: "refused" }, { target: "PUT /me", outcome: "refused" }]);
  });

  it("can add the passkey during maintenance, which only a full sign-in can end", async () => {
    const cookie = await lateOwner("maintenance-owner@site.example");
    const other = await ownerWithPasskey("maintenance-on@site.example");
    const setMaintenance = (on: boolean) => call("/ctrl/api/maintenance", { method: "PUT", cookie: other, body: { on } });
    expect((await setMaintenance(true)).status).toBe(200);
    try {
      const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie })).json()) as { challenge: string };
      const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
      expect((await call("/ctrl/api/me/passkeys", { cookie, body: { credential: { response }, label: "Mac" } })).status).toBe(200);
      expect((await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: other })).status).toBe(503);
    } finally {
      expect((await setMaintenance(false)).status).toBe(200);
    }
  });
});

describe("allowing codes again", () => {
  const block = async (email: string) => {
    for (let failure = 0; failure < RATE_LIMITS.codeFailure.limit; failure++) await rateLimit(env, "codeFailure", [{ email }]);
  };

  it("shows an owner who is blocked and lets them lift it, with an audit row", async () => {
    const owner = await ownerWithPasskey("lifts@site.example");
    const email = "blocked@site.example";
    const id = await addUser(email, "author");
    const isBlocked = async () => {
      const { users } = (await (await call("/ctrl/api/users", { cookie: owner })).json()) as { users: { id: string; codesBlocked: boolean }[] };
      const one = (await (await call(`/ctrl/api/users/${id}`, { cookie: owner })).json()) as { codesBlocked: boolean };
      expect(one.codesBlocked).toBe(users.find((person) => person.id === id)?.codesBlocked);
      return one.codesBlocked;
    };
    expect(await isBlocked()).toBe(false);
    await block(email);
    expect(await isBlocked()).toBe(true);
    expect((await codeSignIn(email)).status).not.toBe(200);

    expect((await call(`/ctrl/api/users/${id}/allow-codes`, { body: {}, cookie: owner })).status).toBe(200);
    expect(await isBlocked()).toBe(false);
    expect((await codeSignIn(email)).status).toBe(200);
    expect(await env.DB.prepare("SELECT outcome FROM audit_log WHERE action = 'codes_allowed' AND target = ?").bind(id).first()).toEqual({ outcome: "done" });
    expect(await env.DB.prepare("SELECT kind FROM mail_outbox WHERE to_address = ? AND subject = 'Sign-in codes work for your account again'").bind(email).first()).toEqual({ kind: "new_device" });
  });

  it("does not call someone with a passkey blocked, since codes are off for them anyway", async () => {
    const owner = await ownerWithPasskey("sees-keys@site.example");
    const email = "has-key@site.example";
    const id = await addUser(email, "author");
    await givePasskey(email);
    await block(email);
    expect(((await (await call(`/ctrl/api/users/${id}`, { cookie: owner })).json()) as { codesBlocked: boolean }).codesBlocked).toBe(false);
  });

  it("is refused to anyone but an owner", async () => {
    const editor = await signedInAs("not-owner@site.example", "editor");
    const email = "still-blocked@site.example";
    const id = await addUser(email, "author");
    await block(email);
    expect((await call(`/ctrl/api/users/${id}/allow-codes`, { body: {}, cookie: editor })).status).toBe(403);
    expect(await underLimit(env, "codeFailure", { email })).toBe(false);
  });
});
