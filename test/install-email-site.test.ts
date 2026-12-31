// About this install, the "This month" counts, changing the sign-in email, Cloudflare Web Analytics
// and the newsletter signup.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { version as packageVersion } from "../package.json";
import { confirmEmailChange, requestEmailChange } from "../src/auth/email-change";
import { createSession } from "../src/auth/sessions";
import { readSettings } from "../src/db/settings";
import { sha256Hex } from "../src/lib/crypto";
import { monthKey, monthStartIso } from "../src/lib/month";
import { deliverOutboxMail, outboxInsert } from "../src/mail/outbox";
import { call, cookieFrom, inviteToken, postForm, publishEntry, settleSite, signedInAs } from "./helpers";

const BUTTONDOWN_KEY = "buttondown-test-key";
const ANALYTICS_TOKEN = "0123456789abcdef0123456789abcdef";
const location = (response: Response) => response.headers.get("Location") ?? "";
const userIdOf = async (email: string) => (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!.id;

// Delivery blanks the text, and the queue may deliver before a test looks, so a trigger keeps a copy.
beforeAll(async () => {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS test_mail (to_address TEXT, kind TEXT, subject TEXT, body_text TEXT)").run();
  await env.DB.prepare("CREATE TRIGGER IF NOT EXISTS keep_test_mail AFTER INSERT ON mail_outbox BEGIN INSERT INTO test_mail VALUES (NEW.to_address, NEW.kind, NEW.subject, NEW.body_text); END").run();
});

describe("about this install", () => {
  it("tells owners the version, host, database, media and site versions, and no one else", async () => {
    const owner = await signedInAs("about-owner@site.example", "owner");
    const editor = await signedInAs("about-editor@site.example", "editor");
    await env.DB.prepare("INSERT INTO media (id, r2_key, filename, mime, bytes, sha256, uploaded_by, uploaded_at) VALUES ('m-about-1', 'media/a.png', 'a.png', 'image/png', 1500, 'x', 'u', ?), ('m-about-2', 'media/b.png', 'b.png', 'image/png', 500, 'y', 'u', ?)")
      .bind(new Date().toISOString(), new Date().toISOString())
      .run();
    const response = await call("/ctrl/api/about", { cookie: owner });
    expect(response.status).toBe(200);
    const about = (await response.json()) as { version: string; siteHost: string; databaseBytes: number | null; media: { files: number; bytes: number }; siteVersions: number };
    expect(about.version).toBe(packageVersion);
    expect(about.siteHost).toBe(env.SITE_HOST);
    expect(about.databaseBytes).toBeGreaterThan(0);
    expect(about.media.files).toBeGreaterThanOrEqual(2);
    expect(about.media.bytes).toBeGreaterThanOrEqual(2000);
    expect(about.siteVersions).toBeGreaterThanOrEqual(0);
    expect((await call("/ctrl/api/about", { cookie: editor })).status).toBe(403);
  });
});

describe("this month on Settings › Email", () => {
  it("finds the start of the month in the site's time zone", () => {
    const lateOnTheLastDay = Date.parse("2026-11-30T23:30:00Z");
    expect(monthKey("UTC", lateOnTheLastDay)).toBe("2026-11");
    // Already 1 December in Tokyo (UTC+9), whose month began at 15:00 UTC on 30 November.
    expect(monthKey("Asia/Tokyo", lateOnTheLastDay)).toBe("2026-12");
    expect(monthStartIso("Asia/Tokyo", lateOnTheLastDay)).toBe("2026-11-30T15:00:00.000Z");
    expect(monthStartIso("America/New_York", Date.parse("2026-07-15T12:00:00Z"))).toBe("2026-07-01T04:00:00.000Z");
    expect(monthStartIso("Not/AZone", lateOnTheLastDay)).toBe("2026-11-01T00:00:00.000Z");
  });

  it("counts this month's messages, spam and sign-in codes sent", async () => {
    const owner = await signedInAs("month-owner@site.example", "owner");
    const now = new Date().toISOString();
    const lastYear = new Date(Date.now() - 400 * 24 * 3600_000).toISOString();
    await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash) VALUES ('mm1', 'A', 'a@x.example', 'h', 'Hi', 'new', ?, 'i'), ('mm2', 'B', 'b@x.example', 'h', 'Hi', 'spam', ?, 'i'), ('mm3', 'C', 'c@x.example', 'h', 'Hi', 'spam', ?, 'i')")
      .bind(now, now, lastYear)
      .run();
    const before = (await (await call("/ctrl/api/email/this-month", { cookie: owner })).json()) as { codesSent: number };
    const utcCount = () => env.DB.prepare("SELECT count FROM monthly_counts WHERE month = ? AND name = 'mail_sent_utc'").bind(monthKey("UTC")).first<{ count: number }>().then((row) => row?.count ?? 0);
    const utcBefore = await utcCount();

    // A sent sign-in code adds one to this month's count, after the row is marked sent.
    const mail = outboxInsert(env.DB, { kind: "sign_in_code", to: "someone@x.example", subject: "Your sign-in code is 123456", text: "123456" });
    await mail.statement.run();
    // Simulate two queue deliveries that reach the Worker together.
    await Promise.all([deliverOutboxMail(env, mail.id), deliverOutboxMail(env, mail.id)]);
    // Nothing readable stays behind once it is sent.
    expect(await env.DB.prepare("SELECT subject, body_text, status FROM mail_outbox WHERE id = ?").bind(mail.id).first()).toEqual({ subject: "Your sign-in code", body_text: "", status: "sent" });

    const response = await call("/ctrl/api/email/this-month", { cookie: owner });
    expect(response.status).toBe(200);
    const counts = (await response.json()) as { month: string; messages: number; spam: number; codesSent: number };
    const { timeZone } = await readSettings(env.DB, "general");
    expect(counts.month).toBe(monthKey(timeZone));
    expect(counts.messages).toBe(2);
    expect(counts.spam).toBe(1);
    expect(counts.codesSent).toBe(before.codesSent + 1);
    // The same mail counts once more by UTC month, which is how Cloudflare bills Email Sending.
    expect(await utcCount()).toBe(utcBefore + 1);
    expect((await call("/ctrl/api/email/this-month", { cookie: await signedInAs("month-editor@site.example", "editor") })).status).toBe(403);
  });
});

/** Stores a pending change with a known token, as requestEmailChange does with a random one. */
async function pendingChange(userId: string, oldEmail: string, newEmail: string, options: { expiresAt?: string } = {}): Promise<string> {
  const token = `chg${crypto.randomUUID().replaceAll("-", "")}`;
  await env.DB.prepare("INSERT INTO email_changes (id, user_id, old_email, new_email, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), userId, oldEmail, newEmail, await sha256Hex(token), options.expiresAt ?? new Date(Date.now() + 3600_000).toISOString(), new Date().toISOString())
    .run();
  return token;
}

describe("changing the sign-in email", () => {
  it("mails a link to the new address and a notice to the old one, and changes nothing yet", async () => {
    const cookie = await signedInAs("change-me@site.example", "author");
    const response = await call("/ctrl/api/account/email", { cookie, body: { email: "Changed@Site.example" } });
    expect(response.status).toBe(200);
    const mails = await env.DB.prepare("SELECT kind, to_address FROM mail_outbox WHERE to_address IN ('changed@site.example', 'change-me@site.example') ORDER BY kind").all<{ kind: string; to_address: string }>();
    expect(mails.results).toEqual([
      { kind: "email_change", to_address: "changed@site.example" },
      { kind: "email_change_notice", to_address: "change-me@site.example" },
    ]);
    const stored = await env.DB.prepare("SELECT new_email, token_hash, used_at FROM email_changes WHERE old_email = 'change-me@site.example'").first<{ new_email: string; token_hash: string; used_at: string | null }>();
    expect(stored).toMatchObject({ new_email: "changed@site.example", used_at: null });
    expect(stored?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await env.DB.prepare("SELECT 1 FROM users WHERE email = 'change-me@site.example'").first()).not.toBeNull();
    // A second request replaces the first.
    expect((await call("/ctrl/api/account/email", { cookie, body: { email: "second@site.example" } })).status).toBe(200);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM email_changes WHERE old_email = 'change-me@site.example' AND used_at IS NULL").first<{ n: number }>())?.n).toBe(1);
  });

  it("refuses the current address and an old sign-in", async () => {
    const cookie = await signedInAs("keep-me@site.example", "editor");
    expect((await call("/ctrl/api/account/email", { cookie, body: { email: "keep-me@site.example" } })).status).toBe(400);
    await env.DB.prepare("UPDATE sessions SET authenticated_at = ? WHERE user_id = ?").bind(new Date(Date.now() - 3600_000).toISOString(), await userIdOf("keep-me@site.example")).run();
    const stale = await call("/ctrl/api/account/email", { cookie, body: { email: "elsewhere@site.example" } });
    expect(stale.status).toBe(403);
    expect(((await stale.json()) as { error: string }).error).toBe("recent_sign_in");
  });

  it("stores and mails nothing for a session that ended while it was asking", async () => {
    const cookie = await signedInAs("logged-out-meanwhile@site.example", "editor");
    const userId = await userIdOf("logged-out-meanwhile@site.example");
    const sessionTokenHash = await sha256Hex(cookie.split("=")[1] ?? "");
    const ask = (newEmail: string) => requestEmailChange(env, { userId, sessionTokenHash, oldEmail: "logged-out-meanwhile@site.example", newEmail, adminPath: "/ctrl", siteName: "Site" }, () => env.DB.prepare("SELECT 1"));
    const mails = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE to_address IN ('logged-out-meanwhile@site.example', 'too-late@site.example')").first<{ n: number }>())?.n;
    expect((await call("/ctrl/api/auth/logout", { cookie, body: {} })).status).toBe(200);
    expect(await ask("too-late@site.example")).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM email_changes WHERE user_id = ?").bind(userId).first()).toBeNull();
    expect(await mails()).toBe(0);
  });

  it("changes the address once from the link, keeps the confirming session and ends the others", async () => {
    const cookie = await signedInAs("before@site.example", "editor");
    const userId = await userIdOf("before@site.example");
    const otherDevice = `__Host-hp_session=${await createSession(env.DB, userId, { method: "invite" }, { userAgent: "Other", ipPrefix: "", place: "" })}`;
    const token = await pendingChange(userId, "before@site.example", "after@site.example");

    const confirmed = await call("/ctrl/api/account/email/confirm", { cookie, body: { token } });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ ok: true, email: "after@site.example", signedIn: true });
    expect((await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first<{ email: string }>())?.email).toBe("after@site.example");
    // The confirming session continues under a new cookie; the one it had before stops working.
    const rotated = cookieFrom(confirmed);
    expect(rotated).toMatch(/^__Host-hp_session=/);
    expect(rotated).not.toBe(cookie);
    expect((await call("/ctrl/api/me", { cookie: rotated })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(401);
    expect((await call("/ctrl/api/me", { cookie: otherDevice })).status).toBe(401);
    const audited = await env.DB.prepare("SELECT outcome FROM audit_log WHERE action = 'email_changed' AND user_id = ?").bind(userId).first<{ outcome: string }>();
    expect(audited?.outcome).toBe("done");
    // The old address hears that the change is done and the other sessions were signed out.
    const notice = await env.DB.prepare("SELECT kind, body_text FROM test_mail WHERE to_address = 'before@site.example' AND subject LIKE '%changed'").first<{ kind: string; body_text: string }>();
    expect(notice?.kind).toBe("email_change_notice");
    expect(notice?.body_text).toContain("after@site.example");
    expect(notice?.body_text).toContain("signed out");

    // The link works once.
    expect((await call("/ctrl/api/account/email/confirm", { cookie: rotated, body: { token } })).status).toBe(400);
  });

  it("changes the address but signs nobody in when the confirming session runs out meanwhile", async () => {
    const cookie = await signedInAs("runs-out-before@site.example", "editor");
    const userId = await userIdOf("runs-out-before@site.example");
    const token = await pendingChange(userId, "runs-out-before@site.example", "runs-out-after@site.example");
    await env.DB.prepare(`CREATE TRIGGER run_out_meanwhile AFTER UPDATE OF email ON users WHEN NEW.id = '${userId}' BEGIN UPDATE sessions SET created_at = '2020-01-01T00:00:00.000Z' WHERE user_id = NEW.id; END`).run();
    try {
      const confirmed = await call("/ctrl/api/account/email/confirm", { cookie, body: { token } });
      expect(await confirmed.json()).toEqual({ ok: true, email: "runs-out-after@site.example", signedIn: false });
      expect(confirmed.headers.get("Set-Cookie")).toBeNull();
    } finally {
      await env.DB.prepare("DROP TRIGGER run_out_meanwhile").run();
    }
  });

  it("signs nobody in when the confirming session is ended just after the change", async () => {
    const cookie = await signedInAs("ended-before@site.example", "editor");
    const userId = await userIdOf("ended-before@site.example");
    const token = await pendingChange(userId, "ended-before@site.example", "ended-after@site.example");
    await env.DB.prepare(`CREATE TRIGGER ended_meanwhile AFTER INSERT ON sessions WHEN NEW.user_id = '${userId}' BEGIN UPDATE sessions SET ended_at = NEW.last_seen_at WHERE token_hash = NEW.token_hash; END`).run();
    try {
      const confirmed = await call("/ctrl/api/account/email/confirm", { cookie, body: { token } });
      expect(await confirmed.json()).toEqual({ ok: true, email: "ended-after@site.example", signedIn: false });
      expect(confirmed.headers.get("Set-Cookie")).toBeNull();
    } finally {
      await env.DB.prepare("DROP TRIGGER ended_meanwhile").run();
    }
  });

  it("works signed out, and fails closed on expired, stale, taken and malformed links", async () => {
    await signedInAs("signed-out@site.example", "author");
    const userId = await userIdOf("signed-out@site.example");
    const token = await pendingChange(userId, "signed-out@site.example", "signed-out-new@site.example");
    const confirmed = await call("/ctrl/api/account/email/confirm", { body: { token } });
    expect(confirmed.status).toBe(200);
    expect(((await confirmed.json()) as { signedIn: boolean }).signedIn).toBe(false);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND ended_at IS NULL").bind(userId).first<{ n: number }>())?.n).toBe(0);

    const expired = await pendingChange(userId, "signed-out-new@site.example", "later@site.example", { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await call("/ctrl/api/account/email/confirm", { body: { token: expired } })).status).toBe(400);
    // A link asked for under an address the account no longer has must not undo the newer change.
    const stale = await pendingChange(userId, "signed-out@site.example", "older-request@site.example");
    expect((await call("/ctrl/api/account/email/confirm", { body: { token: stale } })).status).toBe(400);
    await signedInAs("already-here@site.example", "author");
    const taken = await pendingChange(userId, "signed-out-new@site.example", "already-here@site.example");
    expect((await call("/ctrl/api/account/email/confirm", { body: { token: taken } })).status).toBe(400);
    // An open invite holds its address too, since accepting it creates an account with it.
    await inviteToken("invited-here@site.example", "author");
    const invited = await pendingChange(userId, "signed-out-new@site.example", "invited-here@site.example");
    expect((await call("/ctrl/api/account/email/confirm", { body: { token: invited } })).status).toBe(400);
    expect((await call("/ctrl/api/account/email/confirm", { body: { token: "short" } })).status).toBe(400);
    expect((await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first<{ email: string }>())?.email).toBe("signed-out-new@site.example");
  });
});

describe("email change hardening", () => {
  const mailsTo = async (address: string) =>
    (await env.DB.prepare("SELECT kind, subject, body_text FROM test_mail WHERE to_address = ? ORDER BY rowid").bind(address).all<{ kind: string; subject: string; body_text: string }>()).results;
  const pendingFor = async (userId: string) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM email_changes WHERE user_id = ? AND used_at IS NULL").bind(userId).first<{ n: number }>())?.n;

  it("answers an address another account or an open invite holds as if it were free, and mails a notice instead of a link", async () => {
    const cookie = await signedInAs("prober@site.example", "editor");
    const userId = await userIdOf("prober@site.example");
    await signedInAs("has-account@site.example", "author");
    await inviteToken("has-invite@site.example", "author");

    const free = await call("/ctrl/api/account/email", { cookie, body: { email: "free-address@site.example" } });
    expect(free.status).toBe(200);
    const freeBody = await free.json();
    expect(await pendingFor(userId)).toBe(1);

    for (const address of ["HAS-ACCOUNT@site.example", "has-invite@site.example"]) {
      const response = await call("/ctrl/api/account/email", { cookie, body: { email: address } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(freeBody);
      const mails = await mailsTo(address.toLowerCase());
      const latest = mails.at(-1);
      expect(latest?.kind).toBe("email_change_notice");
      expect(latest?.body_text).toContain("Nothing changed");
      expect(latest?.body_text).not.toContain("/confirm-email#");
    }
    // No link exists for a taken address, and the earlier request is replaced as a free one would be.
    expect(await pendingFor(userId)).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM email_changes WHERE new_email IN ('has-account@site.example', 'has-invite@site.example')").first<{ n: number }>())?.n).toBe(0);
  });

  it("still counts taken addresses against the hourly limit", async () => {
    const cookie = await signedInAs("limited-prober@site.example", "editor");
    await signedInAs("limit-taken@site.example", "author");
    for (let attempt = 0; attempt < 5; attempt++) expect((await call("/ctrl/api/account/email", { cookie, body: { email: "limit-taken@site.example" } })).status).toBe(200);
    expect((await call("/ctrl/api/account/email", { cookie, body: { email: "limit-taken@site.example" } })).status).toBe(429);
  });

  it("cancels a pending change whenever every session of the account ends", async () => {
    const owner = await signedInAs("cancel-owner@site.example", "owner");
    const cases: Array<{ email: string; end: (userId: string) => Promise<Response> }> = [
      { email: "cancel-logout@site.example", end: (userId) => call(`/ctrl/api/users/${userId}/log-out-everywhere`, { cookie: owner, body: {} }) },
      { email: "cancel-disable@site.example", end: (userId) => call(`/ctrl/api/users/${userId}`, { method: "PUT", cookie: owner, body: { disabled: true } }) },
      {
        email: "cancel-passkey@site.example",
        end: async (userId) => {
          await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, sign_count, label, created_at) VALUES (?, ?, ?, 'key', -7, 0, 'Lost', ?)")
            .bind(`pk-${userId}`, userId, `cred-${userId}`, new Date().toISOString())
            .run();
          return call(`/ctrl/api/users/${userId}/passkeys/pk-${userId}`, { method: "DELETE", cookie: owner });
        },
      },
    ];
    for (const { email, end } of cases) {
      await signedInAs(email, "author");
      const userId = await userIdOf(email);
      const token = await pendingChange(userId, email, `moved-${email}`);
      expect(await pendingFor(userId)).toBe(1);
      expect((await end(userId)).status).toBe(200);
      expect(await pendingFor(userId)).toBe(0);
      expect((await call("/ctrl/api/account/email/confirm", { body: { token } })).status).toBe(400);
    }
  });

  it("cancels a pending change when the person signs out another of their sessions, but not this one", async () => {
    const mine = await signedInAs("ends-other@site.example", "author");
    const userId = await userIdOf("ends-other@site.example");
    const stolen = (await createSession(env.DB, userId, { method: "invite" }, { userAgent: "Stolen", ipPrefix: "", place: "" })) ?? "";
    const sessionId = async (token: string) => (await sha256Hex(token)).slice(0, 16);
    const token = await pendingChange(userId, "ends-other@site.example", "thief@site.example");
    expect((await call(`/ctrl/api/me/sessions/${await sessionId(stolen)}`, { method: "DELETE", cookie: mine })).status).toBe(200);
    expect((await call("/ctrl/api/account/email/confirm", { body: { token } })).status).toBe(400);
    await pendingChange(userId, "ends-other@site.example", "own-new@site.example");
    expect((await call(`/ctrl/api/me/sessions/${await sessionId(mine.split("=")[1] ?? "")}`, { method: "DELETE", cookie: mine })).status).toBe(200);
    expect(await pendingFor(userId)).toBe(1);
  });

  it("cancels a pending change and says so when the other session has ended since it was listed", async () => {
    const mine = await signedInAs("ended-since@site.example", "author");
    const userId = await userIdOf("ended-since@site.example");
    const stolen = (await createSession(env.DB, userId, { method: "invite" }, { userAgent: "Stolen", ipPrefix: "", place: "" })) ?? "";
    const remove = async (id: string) => (await call(`/ctrl/api/me/sessions/${id}`, { method: "DELETE", cookie: mine })).status;
    const listed = (await sha256Hex(stolen)).slice(0, 16);
    await env.DB.prepare("UPDATE sessions SET ended_at = ? WHERE token_hash = ?").bind(new Date().toISOString(), await sha256Hex(stolen)).run();
    await pendingChange(userId, "ended-since@site.example", "thief-since@site.example");
    // An id that was never theirs changes nothing.
    expect(await remove("0123456789abcdef")).toBe(404);
    expect(await pendingFor(userId)).toBe(1);
    expect(await remove(listed)).toBe(200);
    expect(await pendingFor(userId)).toBe(0);
    expect(await remove(listed)).toBe(404);
    // The cancelled change is in the log once; the tries that changed nothing are not.
    const { results } = await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'session_ended' AND user_id = ?").bind(userId).all<{ target: string }>();
    expect(results).toEqual([{ target: listed }]);
    // A link that ran out leaves nothing to cancel.
    await pendingChange(userId, "ended-since@site.example", "thief-later@site.example");
    await env.DB.prepare("UPDATE email_changes SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ? AND used_at IS NULL").bind(userId).run();
    expect(await remove(listed)).toBe(404);
  });

  it("cancels a pending change with Sign out everywhere else, also when whoever asked has logged out", async () => {
    const mine = await signedInAs("sole-session@site.example", "author");
    const userId = await userIdOf("sole-session@site.example");
    const token = await pendingChange(userId, "sole-session@site.example", "gone-thief@site.example");
    const ended = await call("/ctrl/api/me/sessions/end-others", { cookie: mine, body: {} });
    expect(ended.status).toBe(200);
    expect((await call("/ctrl/api/account/email/confirm", { body: { token } })).status).toBe(400);
    expect([(await call("/ctrl/api/me", { cookie: mine })).status, (await call("/ctrl/api/me", { cookie: cookieFrom(ended) })).status]).toEqual([401, 200]);
    expect((await call("/ctrl/api/me/sessions/end-others", { cookie: mine, body: {} })).status).toBe(401);
  });

  it("changes nothing when any part of the confirmation fails", async () => {
    const cookie = await signedInAs("half-done@site.example", "author");
    const userId = await userIdOf("half-done@site.example");
    const token = await pendingChange(userId, "half-done@site.example", "half-moved@site.example");
    const failing = confirmEmailChange(env.DB, token, async () => [env.DB.prepare("INSERT INTO users (id) VALUES (NULL)")]);
    await expect(failing).rejects.toThrow();
    expect(await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first()).toEqual({ email: "half-done@site.example" });
    expect(await pendingFor(userId)).toBe(1);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(200);
  });

  it("leaves sessions alone when a log-out everywhere cancels the link during the confirmation", async () => {
    const cookie = await signedInAs("cancelled-meanwhile@site.example", "author");
    const userId = await userIdOf("cancelled-meanwhile@site.example");
    const token = await pendingChange(userId, "cancelled-meanwhile@site.example", "too-late-move@site.example");
    const outcome = await confirmEmailChange(env.DB, token, async (change, applied) => {
      await env.DB.prepare("UPDATE email_changes SET used_at = 'now' WHERE user_id = ?").bind(change.userId).run();
      return [env.DB.prepare(`UPDATE sessions SET ended_at = 'now' WHERE user_id = ? AND ${applied.sql}`).bind(change.userId, ...applied.bindings)];
    });
    expect(outcome).toEqual({ ok: false, reason: "stale" });
    expect(await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first()).toEqual({ email: "cancelled-meanwhile@site.example" });
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(200);
  });

  it("moves the address once when the link is confirmed twice at the same moment", async () => {
    await signedInAs("twice@site.example", "author");
    const token = await pendingChange(await userIdOf("twice@site.example"), "twice@site.example", "twice-moved@site.example");
    const answers = await Promise.all([1, 2].map(async () => (await call("/ctrl/api/account/email/confirm", { body: { token } })).status));
    expect(answers.sort()).toEqual([200, 400]);
    expect(await mailsTo("twice@site.example")).toHaveLength(1);
  });

  it("cancels a pending change when an owner reset signs the owner in again", async () => {
    await signedInAs("reset-pending@site.example", "owner");
    const userId = await userIdOf("reset-pending@site.example");
    await pendingChange(userId, "reset-pending@site.example", "attacker-held@site.example");
    const token = `reset${crypto.randomUUID().replaceAll("-", "")}`;
    await env.DB.prepare("INSERT INTO invites (id, email, role, token_hash, delivery_status, expires_at, invited_by, created_at) VALUES (?, ?, 'owner', ?, 'printed', ?, NULL, ?)")
      .bind(crypto.randomUUID(), "reset-pending@site.example", await sha256Hex(token), new Date(Date.now() + 3600_000).toISOString(), new Date().toISOString())
      .run();
    expect((await call("/ctrl/api/auth/invite", { body: { token, name: "Owner" } })).status).toBe(200);
    expect(await pendingFor(userId)).toBe(0);
  });
});

describe("Cloudflare Web Analytics", () => {
  it("stores the token from the snippet, adds the beacon and widens the policy only while it is on", async () => {
    const owner = await signedInAs("analytics-owner@site.example", "owner");
    await publishEntry(owner, "page", "analytics-page");
    await settleSite();
    const before = await call("/analytics-page");
    expect(before.headers.get("Content-Security-Policy")).not.toContain("cloudflareinsights.com");
    expect(await before.text()).not.toContain("beacon.min.js");

    expect((await call("/ctrl/api/integrations/web-analytics", { method: "PUT", cookie: owner, body: { token: "not a token" } })).status).toBe(400);
    const snippet = `<script defer src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "${ANALYTICS_TOKEN}"}'></script>`;
    const saved = await call("/ctrl/api/integrations/web-analytics", { method: "PUT", cookie: owner, body: { token: snippet } });
    expect(saved.status).toBe(200);
    expect((await readSettings(env.DB, "integrations")).webAnalyticsToken).toBe(ANALYTICS_TOKEN);
    await settleSite();

    const page = await call("/analytics-page");
    const policy = page.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toContain("script-src 'self' https://static.cloudflareinsights.com");
    expect(policy).toContain("connect-src 'self' https://cloudflareinsights.com");
    expect(await page.text()).toContain(`<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;${ANALYTICS_TOKEN}&quot;}"></script>`);
    const missing = await call("/no-such-page-here");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Security-Policy")).toContain("cloudflareinsights.com");

    expect((await call("/ctrl/api/integrations/web-analytics", { method: "DELETE", cookie: owner })).status).toBe(200);
    await settleSite();
    const after = await call("/analytics-page");
    expect(after.headers.get("Content-Security-Policy")).not.toContain("cloudflareinsights.com");
    expect(await after.text()).not.toContain("beacon.min.js");
  });
});

describe("newsletter signup", () => {
  const signup = (fields: Record<string, string> = {}) => ({ email: "reader@mail.example", page: "/news-post", website: "", "cf-turnstile-response": "test-token", ...fields });

  it("needs a key to turn on, keeps the key sealed and never returns it", async () => {
    const owner = await signedInAs("newsletter-key@site.example", "owner");
    await env.DB.prepare("DELETE FROM integration_keys WHERE name = 'buttondown'").run();
    const refused = await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: owner, body: { enabled: true } });
    expect(refused.status).toBe(400);
    const saved = await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: owner, body: { enabled: true, key: BUTTONDOWN_KEY } });
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain(BUTTONDOWN_KEY);
    const overview = await (await call("/ctrl/api/integrations", { cookie: owner })).text();
    expect(overview).not.toContain(BUTTONDOWN_KEY);
    expect(JSON.parse(overview).newsletter).toEqual({ enabled: true, hasKey: true });
    const row = await env.DB.prepare("SELECT ciphertext FROM integration_keys WHERE name = 'buttondown'").first<{ ciphertext: ArrayBuffer }>();
    expect(new TextDecoder().decode(new Uint8Array(row!.ciphertext))).not.toContain(BUTTONDOWN_KEY);
    expect((await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: await signedInAs("newsletter-editor@site.example", "editor"), body: { enabled: false } })).status).toBe(403);
  });

  it("subscribes through Buttondown and sends the visitor back to the page with a notice", async () => {
    const owner = await signedInAs("newsletter-owner@site.example", "owner");
    expect((await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: owner, body: { enabled: true, key: BUTTONDOWN_KEY } })).status).toBe(200);
    const sent = await postForm("/_kaku/forms/newsletter", signup());
    expect(sent.status).toBe(303);
    expect(location(sent)).toBe("/news-post?newsletter=sent#newsletter-sent");
    // An address already on the list gets the same answer, so the form says nothing about who subscribes.
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ email: "already@mail.example" })))).toBe("/news-post?newsletter=sent#newsletter-sent");
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ email: "bot@mail.example", website: "x" })))).toBe("/news-post?newsletter=sent#newsletter-sent");
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ email: "nope" })))).toBe("/news-post?newsletter-error=invalid#newsletter-error-invalid");
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ "cf-turnstile-response": "" })))).toContain("newsletter-error=turnstile_failed");
    // A page that could lead off the site sends the visitor home instead.
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ page: "//elsewhere.example/x" })))).toBe("/elsewhere.example/x?newsletter=sent#newsletter-sent");
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ page: "https://elsewhere.example/" })))).toMatch(/^\/[^/]/);
    expect(location(await postForm("/_kaku/forms/newsletter", signup({ page: "/a?b#c" })))).toBe("/?newsletter=sent#newsletter-sent");

    const ip = "2001:db8:cccc:3::1";
    for (let attempt = 0; attempt < 3; attempt++) expect(location(await postForm("/_kaku/forms/newsletter", signup({ email: `limit${attempt}@mail.example` }), { ip }))).toContain("newsletter=sent");
    expect(location(await postForm("/_kaku/forms/newsletter", signup(), { ip }))).toContain("newsletter-error=rate_limited");
    expect((await postForm("/_kaku/forms/newsletter", signup(), { origin: "https://elsewhere.example" })).status).toBe(403);
  });

  it("answers unavailable when Buttondown refuses the key, and 404 once the signup is off", async () => {
    const owner = await signedInAs("newsletter-off@site.example", "owner");
    expect((await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: owner, body: { enabled: true, key: "wrong-key" } })).status).toBe(200);
    expect(location(await postForm("/_kaku/forms/newsletter", signup()))).toBe("/news-post?newsletter-error=unavailable#newsletter-error-unavailable");
    expect((await call("/ctrl/api/integrations/newsletter", { method: "DELETE", cookie: owner })).status).toBe(200);
    expect((await postForm("/_kaku/forms/newsletter", signup())).status).toBe(404);
    expect(await env.DB.prepare("SELECT 1 FROM integration_keys WHERE name = 'buttondown'").first()).toBeNull();
  });

  it("puts the form on posts and the home page with the Turnstile policy, and leaves pages alone", async () => {
    const owner = await signedInAs("newsletter-pages@site.example", "owner");
    expect((await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: owner, body: { enabled: true, key: BUTTONDOWN_KEY } })).status).toBe(200);
    const postId = await publishEntry(owner, "post", "news-post");
    await publishEntry(owner, "page", "news-page");
    await settleSite();
    const postPath = (await env.DB.prepare("SELECT public_path FROM entries WHERE id = ?").bind(postId).first<{ public_path: string }>())!.public_path;
    const post = await call(postPath);
    expect(post.status).toBe(200);
    expect(post.headers.get("Content-Security-Policy")).toContain("challenges.cloudflare.com");
    const postHtml = await post.text();
    expect(postHtml).toContain('action="/_kaku/forms/newsletter"');
    expect(postHtml).toContain('data-action="newsletter"');
    expect(postHtml).toContain(`name="page" value="${postPath}"`);
    expect(postHtml).toContain('id="newsletter-sent"');
    const home = await call("/");
    expect(home.headers.get("Content-Security-Policy")).toContain("challenges.cloudflare.com");
    expect(await home.text()).toContain('action="/_kaku/forms/newsletter"');
    const page = await call("/news-page");
    expect(page.headers.get("Content-Security-Policy")).not.toContain("challenges.cloudflare.com");
    expect(await page.text()).not.toContain("/_kaku/forms/newsletter");
  });
});

describe("newsletter settings", () => {
  it("publishes only whether the form shows, never the key", async () => {
    const owner = await signedInAs("newsletter-publish@site.example", "owner");
    expect((await call("/ctrl/api/integrations/newsletter", { method: "PUT", cookie: owner, body: { enabled: false } })).status).toBe(200);
    await settleSite();
    const published = await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>();
    expect(published?.value_json).not.toContain(BUTTONDOWN_KEY);
    expect(JSON.parse(published?.value_json ?? "{}").settings.integrations.newsletter).toBeUndefined();
  });
});
