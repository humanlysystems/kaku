// How long a session lasts (Settings › Security): the idle limit, the longest session, and what the
// admin's own polling and idle watch do to them.

import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { HOUR_MS, MINUTE_MS, SESSION } from "../src/config";
import { endLapsedSessionsStatement } from "../src/auth/session-limits";
import { readSettings } from "../src/db/settings";
import { idleStep } from "#admin/idle";
import { call, interleaved, inviteToken, signedInAs } from "./helpers";

const SECURITY = { adminPath: "/ctrl", ownerEmailCodes: false, requirePasskeys: false, newDeviceEmail: false };

afterEach(() => env.DB.prepare("DELETE FROM settings WHERE key = 'security'").run());

let people = 0;
const someone = async (role: "owner" | "author" = "author") => {
  const email = `limits-${(people += 1)}@site.example`;
  return { email, cookie: await signedInAs(email, role) };
};
const setTime = (email: string, column: "last_seen_at" | "created_at", agoMs: number) =>
  env.DB.prepare(`UPDATE sessions SET ${column} = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)`).bind(new Date(Date.now() - agoMs).toISOString(), email).run();
const lastSeen = async (email: string) => Date.parse((await env.DB.prepare("SELECT last_seen_at FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(email).first<{ last_seen_at: string }>())!.last_seen_at);
const me = (cookie: string) => call("/ctrl/api/me", { cookie });
const polledMe = (cookie: string) => exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api/me`, { headers: { Cookie: cookie, [SESSION.backgroundHeader]: "1" } });
const storeLimits = (sessionIdleMinutes: unknown, sessionMaxHours: unknown) =>
  env.DB.prepare("INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES ('security', ?, ?)").bind(JSON.stringify({ ...SECURITY, sessionIdleMinutes, sessionMaxHours }), new Date().toISOString()).run();
const saveLimits = (cookie: string, body: Record<string, unknown>) => call("/ctrl/api/settings/security", { method: "PUT", cookie, body: { ...SECURITY, ...body } });

describe("how long a session lasts", () => {
  it("ends after 15 minutes without activity by default", async () => {
    const { email, cookie } = await someone();
    await setTime(email, "last_seen_at", 14 * MINUTE_MS);
    expect((await me(cookie)).status).toBe(200);
    await setTime(email, "last_seen_at", 15 * MINUTE_MS + 1000);
    expect((await me(cookie)).status).toBe(401);
  });

  it("ends 24 hours after sign-in by default, however busy the person is", async () => {
    const { email, cookie } = await someone();
    await setTime(email, "created_at", 24 * HOUR_MS - MINUTE_MS);
    expect((await me(cookie)).status).toBe(200);
    await setTime(email, "created_at", 24 * HOUR_MS + 1000);
    expect((await me(cookie)).status).toBe(401);
  });

  it("follows the owner's choice, and falls back to the default for any other stored value", async () => {
    const { email, cookie } = await someone();
    await storeLimits(60, 72);
    await setTime(email, "last_seen_at", 50 * MINUTE_MS);
    await setTime(email, "created_at", 48 * HOUR_MS);
    expect((await me(cookie)).status).toBe(200);
    await setTime(email, "last_seen_at", 50 * MINUTE_MS);
    await storeLimits(100_000, 72);
    expect((await me(cookie)).status).toBe(401);
    await storeLimits("60", 72);
    expect((await me(cookie)).status).toBe(401);
  });

  it("does not count the admin's own polling as activity", async () => {
    const { email, cookie } = await someone();
    await setTime(email, "last_seen_at", 10 * MINUTE_MS);
    const before = await lastSeen(email);
    const polled = await polledMe(cookie);
    expect(await lastSeen(email)).toBe(before);
    const { signsOutInMs } = (await polled.json()) as { signsOutInMs: number };
    expect(signsOutInMs).toBeGreaterThan(4 * MINUTE_MS);
    expect(signsOutInMs).toBeLessThanOrEqual(5 * MINUTE_MS);
    await me(cookie);
    expect(await lastSeen(email)).toBeGreaterThan(before);
  });

  it("leaves sessions that ran out off the person's list and an owner's count", async () => {
    const { email, cookie } = await someone();
    await env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix)
       SELECT 'ran-out', user_id, created_at, ?, expires_at, authenticated_at, method, '', '' FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)`,
    )
      .bind(new Date(Date.now() - HOUR_MS).toISOString(), email)
      .run();
    const { sessions } = (await (await call("/ctrl/api/me/sessions", { cookie })).json()) as { sessions: unknown[] };
    expect(sessions).toHaveLength(1);
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const owner = await someone("owner");
    expect(((await (await call(`/ctrl/api/users/${id}`, { cookie: owner.cookie })).json()) as { sessions: number }).sessions).toBe(1);
  });
});

describe("the person's own list of sessions", () => {
  it("shows a sign-in once, as this browser, while a confirmation moves it to a new token", async () => {
    const { email, cookie } = await someone();
    await env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix, sign_in_id)
       SELECT ?, user_id, created_at, ?, expires_at, authenticated_at, method, '', '', sign_in_id FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)`,
    )
      .bind(`fedcba9876543210-${email}`, new Date(Date.now() + 1000).toISOString(), email)
      .run();
    const { sessions } = (await (await call("/ctrl/api/me/sessions", { cookie })).json()) as { sessions: { id: string; current: boolean }[] };
    expect(sessions.map(({ id, current }) => ({ id, current }))).toEqual([{ id: "fedcba9876543210", current: true }]);
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const owner = await someone("owner");
    const seen = (await (await call(`/ctrl/api/users/${id}`, { cookie: owner.cookie })).json()) as { sessions: number };
    expect(seen.sessions).toBe(1);
  });
});

describe("signing out a listed session", () => {
  it("finds nothing once it has run out, though the clean-up has not marked it yet", async () => {
    const { email, cookie } = await someone();
    await env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix)
       SELECT 'abcdef0123456789-lapsed', user_id, ?, ?, expires_at, authenticated_at, method, '', '' FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)`,
    )
      .bind(new Date(Date.now() - 2 * HOUR_MS).toISOString(), new Date(Date.now() - HOUR_MS).toISOString(), email)
      .run();
    expect((await call("/ctrl/api/me/sessions/abcdef0123456789", { method: "DELETE", cookie })).status).toBe(404);
    expect(await env.DB.prepare("SELECT 1 FROM audit_log WHERE action = 'session_ended' AND target = 'abcdef0123456789'").first()).toBeNull();
  });
});

describe("a stored limit that is not one of the choices", () => {
  it("is shown in Settings as the default that is in force", async () => {
    for (const stored of [0, null, "12"]) {
      await storeLimits(stored, stored);
      expect(await readSettings(env.DB, "security")).toMatchObject({ sessionIdleMinutes: 15, sessionMaxHours: 24 });
    }
  });
});

describe("the cookie of a new sign-in", () => {
  it("lasts the default 24 hours when the stored limit is not one of the choices", async () => {
    for (const stored of [0, null, "12"]) {
      await storeLimits(15, stored);
      const token = await inviteToken(`limit-${String(stored)}@site.example`, "author");
      const signedIn = await call("/ctrl/api/auth/invite", { body: { token, name: "New" } });
      const seconds = Number(/Max-Age=(\d+)/.exec(signedIn.headers.get("Set-Cookie") ?? "")?.[1]);
      expect(Math.abs(seconds - 24 * 3600)).toBeLessThan(60);
    }
  });
});

describe("a page left open by someone else", () => {
  it("is refused once another person holds the cookie, for reads and changes", async () => {
    const { email, cookie } = await someone();
    const { user } = (await (await me(cookie)).json()) as { user: { id: string } };
    const as = (person: string, method: string, path = "/me") => exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api${path}`, { method, headers: { Cookie: cookie, Origin: env.SITE_ORIGIN, "Content-Type": "application/json", [SESSION.personHeader]: person }, ...(method === "PUT" ? { body: JSON.stringify({ name: "Changed" }) } : {}) });
    expect((await as(user.id, "GET")).status).toBe(200);
    await setTime(email, "last_seen_at", 10 * MINUTE_MS);
    const seen = await lastSeen(email);
    expect((await as("someone-else", "GET")).status).toBe(401);
    expect((await as("someone-else", "PUT")).status).toBe(401);
    expect(await env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(user.id).first("name")).not.toBe("Changed");
    // Neither does it log the other person out, or count as something they did.
    expect((await as("someone-else", "POST", "/auth/logout")).status).toBe(401);
    expect(await lastSeen(email)).toBe(seen);
    expect((await me(cookie)).status).toBe(200);
  });
});

describe("saving the limits", () => {
  it("takes the listed times only", async () => {
    const { cookie } = await someone("owner");
    const saved = await saveLimits(cookie, { sessionIdleMinutes: 30, sessionMaxHours: 12 });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { settings: unknown }).settings).toMatchObject({ sessionIdleMinutes: 30, sessionMaxHours: 12 });
    const logged = await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'settings_saved' ORDER BY rowid DESC LIMIT 1").first<{ target: string }>();
    expect(logged?.target).toContain("sessionIdleMinutes=30");
    for (const wrong of [{ sessionIdleMinutes: 45 }, { sessionIdleMinutes: "30" }, { sessionMaxHours: 720 }, { sessionMaxHours: 0 }, { sessionIdleMinutes: null }, { sessionMaxHours: null }]) expect((await saveLimits(cookie, wrong)).status).toBe(400);
  });

  it("ends a session that ran out while the save was waiting", async () => {
    const { email, cookie } = await someone();
    await setTime(email, "last_seen_at", 15 * MINUTE_MS - 40);
    const waiting = endLapsedSessionsStatement(env.DB);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await waiting.run();
    await storeLimits(480, 168);
    expect((await me(cookie)).status).toBe(401);
  });

  it("stops a request already under way when its session is past a shorter limit", async () => {
    const { email, cookie } = await someone("owner");
    await setTime(email, "created_at", 13 * HOUR_MS);
    const guest = `guest-of-${email}`;
    await interleaved("POST", "/users/invite", cookie, { email: guest, role: "editor" }, () => storeLimits(15, 12));
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE email = ?").bind(guest).first("n")).toBe(0);
  });

  it("gives the browser a cookie that ends with the longest session", async () => {
    const { email, cookie } = await someone();
    await setTime(email, "created_at", 23 * HOUR_MS);
    const renewed = await call("/ctrl/api/me/sessions/end-others", { method: "POST", cookie });
    const seconds = Number(/Max-Age=(\d+)/.exec(renewed.headers.get("Set-Cookie") ?? "")?.[1]);
    expect(seconds).toBeGreaterThan(3500);
    expect(seconds).toBeLessThanOrEqual(3600);
  });

  it("never brings back a session that had already run out", async () => {
    const owner = await someone("owner");
    const { email, cookie } = await someone();
    await setTime(email, "last_seen_at", 20 * MINUTE_MS);
    expect((await saveLimits(owner.cookie, { sessionIdleMinutes: 480, sessionMaxHours: 168 })).status).toBe(200);
    expect((await me(cookie)).status).toBe(401);
    expect((await me(owner.cookie)).status).toBe(200);
  });
});

describe("a report of activity", () => {
  it("counts when it comes a little less than a minute after the last one, as it may have travelled faster", async () => {
    const { cookie, email } = await someone();
    await setTime(email, "last_seen_at", MINUTE_MS - 10_000);
    await me(cookie);
    expect(Date.now() - (await lastSeen(email))).toBeLessThan(10_000);
  });
});

describe("the idle watch in the admin", () => {
  const now = 10 * HOUR_MS;
  const ago = (ms: number) => now - ms;
  const quiet = { lastInputAt: ago(HOUR_MS), reportedAt: ago(2 * MINUTE_MS), askedAt: 0, signsOutAt: now + HOUR_MS };
  it("reports someone who is typing without saving, right up to the limit", () => {
    expect(idleStep(now, { ...quiet, lastInputAt: ago(1000) })).toBe("report");
    expect(idleStep(now, { ...quiet, lastInputAt: now, reportedAt: ago(15 * MINUTE_MS - 1000), signsOutAt: now + 1000 })).toBe("report");
  });
  it("says nothing when a request has just gone out, or nobody is there", () => {
    expect(idleStep(now, { ...quiet, lastInputAt: ago(1000), reportedAt: ago(5000) })).toBeNull();
    expect(idleStep(now, quiet)).toBeNull();
  });

  it("reports typing whenever it falls between two reports, and not what was typed before a sleep", () => {
    const start = 1_000_000_000_000;
    for (let typedAfter = 1000; typedAfter < MINUTE_MS; typedAfter += 1000)
      for (let firstCheck = 1000; firstCheck <= 30_000; firstCheck += 1000) {
        const checks = Array.from({ length: 6 }, (_, turn) => start + firstCheck + turn * 30_000).filter((at) => at > start + typedAfter);
        const steps = checks.map((at) => idleStep(at, { lastInputAt: start + typedAfter, reportedAt: start, askedAt: start, signsOutAt: start + 15 * MINUTE_MS }));
        expect(steps, `typed after ${typedAfter} ms, first check after ${firstCheck} ms`).toContain("report");
      }
    expect(idleStep(start + 10 * MINUTE_MS, { lastInputAt: start + 1000, reportedAt: start, askedAt: start, signsOutAt: start + 15 * MINUTE_MS })).toBe("ask");
  });
  it("asks without counting as activity once the time is up, old input included", () => {
    expect(idleStep(now, { ...quiet, signsOutAt: ago(1) })).toBe("ask");
  });
  it("asks every few minutes, so a limit made shorter elsewhere reaches an open page", () => {
    expect(idleStep(now, { ...quiet, reportedAt: ago(5 * MINUTE_MS) })).toBe("ask");
    expect(idleStep(now, { ...quiet, reportedAt: ago(5 * MINUTE_MS), askedAt: ago(MINUTE_MS) })).toBeNull();
  });
});
