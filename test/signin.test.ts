import { env, exports } from "cloudflare:workers";
import commandSource from "../bin/kaku.mjs?raw";
import { beforeAll, describe, expect, it } from "vitest";
import { COSE_ALG, PASSKEY_ALGORITHMS } from "../src/auth/cose";
import { createSession } from "../src/auth/sessions";
import { verifyAssertion, verifyRegistration, WebAuthnError } from "../src/auth/webauthn";
import { emailHash } from "../src/forms/common";
import { DAY_MS, OWNER_PASSKEY_GRACE_MS, RATE_LIMITS, SESSION, SIGN_IN_CODE } from "../src/config";
import { approximatePlace } from "../src/http/request";
import { rateLimit } from "../src/limiter";
import { base64UrlDecode, randomId, sha256Hex } from "../src/lib/crypto";
import { addUser, call, cookieFrom, interleaved, inviteToken, makeAssertion, makeKey, makeRegistration, signedInAs } from "./helpers";

const rp = () => ({ id: env.SITE_HOST, origin: env.SITE_ORIGIN });

// Delivery blanks the code, and the queue may deliver before a test looks, so a trigger keeps a copy.
beforeAll(async () => {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS test_codes (to_address TEXT, subject TEXT)").run();
  await env.DB.prepare("CREATE TRIGGER IF NOT EXISTS keep_test_code AFTER INSERT ON mail_outbox WHEN NEW.kind = 'sign_in_code' BEGIN INSERT INTO test_codes VALUES (NEW.to_address, NEW.subject); END").run();
});

const latestCode = async (email: string) => {
  const row = await env.DB.prepare("SELECT subject FROM test_codes WHERE to_address = ? ORDER BY rowid DESC LIMIT 1").bind(email).first<{ subject: string }>();
  return row?.subject.match(/\d{6}/)?.[0] ?? null;
};

describe("WebAuthn ceremonies", () => {
  it("offers classical algorithms before post-quantum ones", () => {
    expect(PASSKEY_ALGORITHMS.slice(0, 3)).toEqual([COSE_ALG.ES256, COSE_ALG.EdDSA, COSE_ALG.RS256]);
    expect(PASSKEY_ALGORITHMS.slice(3).sort()).toEqual([COSE_ALG.MLDSA44, COSE_ALG.MLDSA65, COSE_ALG.MLDSA87].sort());
  });

  for (const [name, algorithm] of Object.entries(COSE_ALG)) {
    it(`registers and signs in with ${name}`, async () => {
      const key = await makeKey(algorithm);
      const registration = await makeRegistration(key, "reg-challenge");
      const verified = await verifyRegistration(registration.response, "reg-challenge", rp());
      expect(verified.key.algorithm).toBe(algorithm);
      const assertion = await makeAssertion(key, registration.credentialId, "get-challenge", null, { signCount: 3 });
      expect(await verifyAssertion(assertion.response, "get-challenge", rp(), { publicKey: verified.key.encoded, signCount: 1 })).toBe(3);
    });
  }

  it("refuses a wrong origin, relying party, ceremony type or missing user verification", async () => {
    const key = await makeKey(COSE_ALG.ES256);
    const cases = [{ origin: "https://evil.example" }, { rpId: "evil.example" }, { type: "webauthn.get" }, { flags: 0x41 }];
    for (const options of cases) await expect(verifyRegistration((await makeRegistration(key, "c", options)).response, "c", rp())).rejects.toThrow(WebAuthnError);
    await expect(verifyRegistration((await makeRegistration(key, "c")).response, "other", rp())).rejects.toThrow(WebAuthnError);
  });

  it("refuses a forged signature and a counter that goes backwards", async () => {
    const key = await makeKey(COSE_ALG.MLDSA65);
    const other = await makeKey(COSE_ALG.MLDSA65);
    const stored = (await verifyRegistration((await makeRegistration(key, "c")).response, "c", rp())).key.encoded;
    const forged = await makeAssertion(other, "id", "g", null);
    await expect(verifyAssertion(forged.response, "g", rp(), { publicKey: stored, signCount: 0 })).rejects.toThrow("Signature");
    const replayed = await makeAssertion(key, "id", "g", null, { signCount: 5 });
    await expect(verifyAssertion(replayed.response, "g", rp(), { publicKey: stored, signCount: 5 })).rejects.toThrow("counter");
  });
});

describe("sign-in over the API", () => {
  it("gives the same answer for invited and unknown addresses and mails only the invited", async () => {
    await addUser("known@site.example", "editor");
    const request = async (email: string) => {
      const start = Date.now();
      const result = await call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
      expect(result.status).toBe(200);
      expect(Date.now() - start).toBeGreaterThanOrEqual(SIGN_IN_CODE.minResponseMs);
      return result;
    };
    const known = await request("Known@Site.example");
    const unknown = await request("nobody@site.example");
    expect(await known.json()).toEqual(await unknown.json());
    expect(await latestCode("known@site.example")).toMatch(/^\d{6}$/);
    expect(await latestCode("nobody@site.example")).toBeNull();
  });

  it("signs in with a correct code once, and locks a code after 5 wrong tries", async () => {
    await addUser("coder@site.example", "author");
    await call("/ctrl/api/auth/code", { body: { email: "coder@site.example", turnstileToken: "t" } });
    const code = (await latestCode("coder@site.example")) as string;
    const ok = await call("/ctrl/api/auth/code/verify", { body: { email: "coder@site.example", code } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Set-Cookie")).toMatch(/^__Host-hp_session=.+; Path=\/; HttpOnly; Secure; SameSite=Strict/);
    expect((await call("/ctrl/api/auth/code/verify", { body: { email: "coder@site.example", code } })).status).toBe(401);

    await call("/ctrl/api/auth/code", { body: { email: "coder@site.example", turnstileToken: "t" } });
    const fresh = (await latestCode("coder@site.example")) as string;
    const wrong = fresh === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++) expect((await call("/ctrl/api/auth/code/verify", { body: { email: "coder@site.example", code: wrong } })).status).toBe(401);
    expect((await call("/ctrl/api/auth/code/verify", { body: { email: "coder@site.example", code: fresh } })).status).toBe(401);
  });

  it("stops mailing codes to an owner who has a passkey", async () => {
    const id = await addUser("owner-pk@site.example", "owner");
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(randomId(), id, randomId(), new Date().toISOString()).run();
    await call("/ctrl/api/auth/code", { body: { email: "owner-pk@site.example", turnstileToken: "t" } });
    expect(await latestCode("owner-pk@site.example")).toBeNull();
  });

  it("stops codes once an editor has a passkey, even one already sent, until an owner removes it", async () => {
    const email = "editor-pk@site.example";
    const id = await addUser(email, "editor");
    const ask = () => call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
    const enter = (code: string) => call("/ctrl/api/auth/code/verify", { body: { email, code } });
    const answer = await (await ask()).json();
    const sentBefore = (await latestCode(email)) as string;
    const passkeyId = randomId();
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(passkeyId, id, randomId(), new Date().toISOString()).run();
    expect((await enter(sentBefore)).status).toBe(401);
    await env.DB.prepare("DELETE FROM test_codes WHERE to_address = ?").bind(email).run();
    expect(await (await ask()).json()).toEqual(answer);
    expect(await latestCode(email)).toBeNull();

    const owner = await signedInAs("removes-pk@site.example", "owner");
    expect((await call(`/ctrl/api/users/${id}/passkeys/${passkeyId}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    await ask();
    expect((await enter((await latestCode(email)) as string)).status).toBe(200);
  });

  it("refuses changes without the site's Origin", async () => {
    expect((await call("/ctrl/api/auth/code", { body: { email: "a@b.example", turnstileToken: "t" }, origin: null })).status).toBe(403);
    expect((await call("/ctrl/api/auth/code", { body: { email: "a@b.example", turnstileToken: "t" }, origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("invites, passkeys and sessions", () => {
  it("accepts an invite once and signs the person in", async () => {
    const token = await inviteToken("new@site.example", "editor");
    const first = await call("/ctrl/api/auth/invite", { body: { token, name: "New" } });
    expect(first.status).toBe(200);
    const me = await call("/ctrl/api/me", { cookie: cookieFrom(first) });
    expect(((await me.json()) as { user: { role: string } }).user.role).toBe("editor");
    expect((await call("/ctrl/api/auth/invite", { body: { token, name: "Again" } })).status).toBe(400);
  });

  it("counts a first sign-in only once someone got in", async () => {
    const id = await addUser("first-refused@site.example", "owner");
    const nobody = { userAgent: "", ipPrefix: "", place: "" };
    const firstSignIn = async () => (await env.DB.prepare("SELECT first_sign_in_at AS at FROM users WHERE id = ?").bind(id).first<{ at: string | null }>())!.at;
    expect(await createSession(env.DB, id, { method: "passkey", passkeyId: "removed-meanwhile" }, nobody)).toBeNull();
    expect(await firstSignIn()).toBeNull();
    expect(await createSession(env.DB, id, { method: "invite" }, nobody)).not.toBeNull();
    expect(await firstSignIn()).not.toBeNull();
  });

  it("registers a post-quantum passkey and signs in with it", async () => {
    const cookie = await signedInAs("pq@site.example", "owner");
    const options = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie })).json()) as { challenge: string; pubKeyCredParams: { alg: number }[]; user: { id: string } };
    expect(options.pubKeyCredParams[0]?.alg).toBe(COSE_ALG.ES256);
    const key = await makeKey(COSE_ALG.MLDSA65);
    const registration = await makeRegistration(key, options.challenge);
    const added = await call("/ctrl/api/me/passkeys", { body: { credential: { id: registration.credentialId, response: registration.response }, label: "Laptop" }, cookie });
    expect(added.status).toBe(200);
    expect(((await added.json()) as { algorithm: number }).algorithm).toBe(COSE_ALG.MLDSA65);

    const signInStart = await call("/ctrl/api/auth/passkey/options", { body: {} });
    const flow = cookieFrom(signInStart);
    const { challenge } = (await signInStart.json()) as { challenge: string };
    const userId = new TextDecoder().decode(base64UrlDecode(options.user.id));
    const assertion = await makeAssertion(key, registration.credentialId, challenge, userId, { signCount: 1 });
    // A confirmation renews a session; without one, as after a log-out in another tab, it signs nobody in.
    const confirming = await call("/ctrl/api/auth/passkey/verify", { body: { credential: assertion, confirming: true }, cookie: flow });
    expect([confirming.status, confirming.headers.get("Set-Cookie")]).toEqual([401, null]);
    // Nor does it replace the session of someone who signed in from another tab meanwhile.
    const other = await signedInAs("pq-other@site.example", "author");
    const confirmAs = (person: string, session: string) =>
      exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api/auth/passkey/verify`, { method: "POST", headers: { Cookie: `${session}; ${flow}`, Origin: env.SITE_ORIGIN, "Content-Type": "application/json", [SESSION.personHeader]: person }, body: JSON.stringify({ credential: assertion, confirming: true }) });
    expect((await confirmAs(userId, other)).status).toBe(401);
    expect((await call("/ctrl/api/me", { cookie: other })).status).toBe(200);
    const signedIn = await call("/ctrl/api/auth/passkey/verify", { body: { credential: assertion }, cookie: flow });
    expect(signedIn.status).toBe(200);

    // The owner's passkey, picked in the other person's popup on a shared computer, changes nothing for them.
    let signCount = 1;
    const confirmWith = async (person: string, session: string) => {
      const started = await call("/ctrl/api/auth/passkey/options", { body: {} });
      const asked = ((await started.json()) as { challenge: string }).challenge;
      const credential = await makeAssertion(key, registration.credentialId, asked, userId, { signCount: ++signCount });
      return exports.default.fetch(`${env.SITE_ORIGIN}/ctrl/api/auth/passkey/verify`, { method: "POST", headers: { Cookie: `${session}; ${cookieFrom(started)}`, Origin: env.SITE_ORIGIN, "Content-Type": "application/json", [SESSION.personHeader]: person }, body: JSON.stringify({ credential, confirming: true }) });
    };
    const { user: otherUser } = (await (await call("/ctrl/api/me", { cookie: other })).json()) as { user: { id: string } };
    const borrowed = await confirmWith(otherUser.id, other);
    expect([borrowed.status, borrowed.headers.get("Set-Cookie")]).toEqual([401, null]);
    expect((await call("/ctrl/api/me", { cookie: other })).status).toBe(200);
    // It is a refused confirmation of the person whose popup it was.
    expect(await env.DB.prepare("SELECT action FROM audit_log WHERE user_id = ? AND target = 'passkey' AND outcome = 'refused'").bind(otherUser.id).first()).toEqual({ action: "reauth" });

    // Their own confirmation goes on as the same sign-in, so signing it out from an older list still ends it.
    const second = await call("/ctrl/api/auth/passkey/options", { body: {} });
    const secondChallenge = ((await second.json()) as { challenge: string }).challenge;
    const elsewhere = cookieFrom(await call("/ctrl/api/auth/passkey/verify", { body: { credential: await makeAssertion(key, registration.credentialId, secondChallenge, userId, { signCount: ++signCount }) }, cookie: cookieFrom(second) }));
    const listed = (await sha256Hex(elsewhere.split("=")[1] as string)).slice(0, 16);
    const signOut = () => call(`/ctrl/api/me/sessions/${listed}`, { method: "DELETE", cookie: cookieFrom(signedIn) });
    // It does not extend the longest session either: an hour is left before and after.
    const HOUR_MS = 3600_000;
    const startedAt = new Date(Date.now() - 23 * HOUR_MS).toISOString();
    await env.DB.prepare("UPDATE sessions SET created_at = ? WHERE token_hash = ?").bind(startedAt, await sha256Hex(elsewhere.split("=")[1] as string)).run();
    // The browser was updated since: the session goes on, and nobody is told of a new sign-in.
    await env.DB.prepare("UPDATE sessions SET user_agent = 'Older browser' WHERE user_id = ?").bind(userId).run();
    const notices = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE kind = 'new_device' AND to_address = 'pq@site.example'").first<{ n: number }>())?.n;
    const noticesBefore = await notices();
    const confirmed = await confirmWith(userId, elsewhere);
    expect(await notices()).toBe(noticesBefore);
    expect(confirmed.status).toBe(200);
    // The history calls it a confirmation, as it does for an emailed code, and the two sign-ins before it sign-ins.
    const { results: history } = await env.DB.prepare("SELECT action FROM audit_log WHERE user_id = ? AND target LIKE 'passkey:%' AND outcome = 'done' AND action IN ('sign_in', 'reauth') ORDER BY rowid").bind(userId).all<{ action: string }>();
    expect(history.map((row) => row.action)).toEqual(["sign_in", "sign_in", "reauth"]);
    const goesOn = cookieFrom(confirmed);
    const renewed = await env.DB.prepare("SELECT created_at, authenticated_at FROM sessions WHERE token_hash = ?").bind(await sha256Hex(goesOn.split("=")[1] as string)).first<{ created_at: string; authenticated_at: string }>();
    expect(renewed?.created_at).toBe(startedAt);
    expect(Date.parse(renewed?.authenticated_at ?? "")).toBeGreaterThan(Date.now() - HOUR_MS);
    expect(Number(/Max-Age=(\d+)/.exec(confirmed.headers.get("Set-Cookie") ?? "")?.[1])).toBeLessThanOrEqual(3600);
    expect((await call("/ctrl/api/me", { cookie: goesOn })).status).toBe(200);
    // The session it confirms ends in the same step as the new one starts, so a second confirmation of it is refused.
    const { id: heldKey } = (await env.DB.prepare("SELECT id FROM passkeys WHERE user_id = ?").bind(userId).first<{ id: string }>())!;
    const nobody = { userAgent: "", ipPrefix: "", place: "" };
    const brief = (await createSession(env.DB, userId, { method: "passkey", passkeyId: heldKey }, nobody))!;
    const confirmsBrief = { method: "passkey", passkeyId: heldKey, confirms: await sha256Hex(brief) } as const;
    const replaced = await createSession(env.DB, userId, confirmsBrief, nobody);
    expect(replaced).not.toBeNull();
    const isOpen = async (token: string) => (await env.DB.prepare("SELECT ended_at IS NULL AS open FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).first<{ open: number }>())?.open;
    expect([await isOpen(brief), await isOpen(replaced!)]).toEqual([0, 1]);
    expect(await createSession(env.DB, userId, confirmsBrief, nobody)).toBeNull();
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash IN (?, ?)").bind(await sha256Hex(brief), await sha256Hex(replaced!)).run();
    expect((await signOut()).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: goesOn })).status).toBe(401);
    // Signed out while its passkey was being checked, a session is not brought back.
    const { id: passkeyId } = (await env.DB.prepare("SELECT id FROM passkeys WHERE user_id = ?").bind(userId).first<{ id: string }>())!;
    const confirms = await sha256Hex(goesOn.split("=")[1] as string);
    expect(await createSession(env.DB, userId, { method: "passkey", passkeyId, confirms }, { userAgent: "", ipPrefix: "", place: "" })).toBeNull();
    // The history names the passkey while it is on the account.
    const newest = async () => ((await (await call(`/ctrl/api/users/${userId}/sign-ins`, { cookie: cookieFrom(signedIn) })).json()) as { signIns: { passkey_label: string | null }[] }).signIns[0];
    expect(await newest()).toMatchObject({ passkey_label: "Laptop" });
    // The same challenge cannot be used twice.
    expect((await call("/ctrl/api/auth/passkey/verify", { body: { credential: assertion }, cookie: flow })).status).toBe(401);
  });

  it("emails an owner about a new browser even when none of their old sessions are left", async () => {
    const email = "long-away@site.example";
    const notices = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE to_address = ? AND kind = 'new_device'").bind(email).first<{ n: number }>())?.n;
    await addUser(email, "owner");
    const signIn = async () => {
      await call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
      expect((await call("/ctrl/api/auth/code/verify", { body: { email, code: await latestCode(email) } })).status).toBe(200);
    };
    await signIn();
    expect(await notices()).toBe(0);
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(email).run();
    await signIn();
    expect(await notices()).toBe(1);
  });

  it("emails nobody about a sign-in that was refused in the end", async () => {
    const email = "first-key-meanwhile@site.example";
    const id = await addUser(email, "owner");
    await env.DB.prepare("UPDATE users SET first_sign_in_at = ? WHERE id = ?").bind(new Date().toISOString(), id).run();
    await call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
    const addKey = () => env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, '')").bind(randomId(), id, randomId()).run();
    expect(await interleaved("POST", "/auth/code/verify", "", { email, code: await latestCode(email) }, addKey)).toBe(401);
    expect(await env.DB.prepare("SELECT target FROM audit_log WHERE user_id = ? AND action = 'sign_in'").bind(id).first()).toEqual({ target: "code:not_allowed" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_outbox WHERE to_address = ? AND kind = 'new_device'").bind(email).first()).toEqual({ n: 0 });
  });

  it("starts no session when the passkey is removed while it signs in", async () => {
    const cookie = await signedInAs("removed-meanwhile@site.example", "editor");
    const options = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie })).json()) as { challenge: string; user: { id: string } };
    const key = await makeKey(COSE_ALG.ES256);
    const registration = await makeRegistration(key, options.challenge);
    const { id } = (await (await call("/ctrl/api/me/passkeys", { body: { credential: { response: registration.response }, label: "Lost phone" }, cookie })).json()) as { id: string };
    const userId = new TextDecoder().decode(base64UrlDecode(options.user.id));
    const signIn = async () => {
      const start = await call("/ctrl/api/auth/passkey/options", { body: {} });
      const { challenge } = (await start.json()) as { challenge: string };
      return call("/ctrl/api/auth/passkey/verify", { body: { credential: await makeAssertion(key, registration.credentialId, challenge, userId) }, cookie: cookieFrom(start) });
    };
    expect((await signIn()).status).toBe(200);
    // Recording the use is the last step of checking the passkey, so this removes it right after the check passed.
    await env.DB.prepare(`CREATE TRIGGER remove_after_check AFTER UPDATE OF last_used_at ON passkeys WHEN NEW.id = '${id}' BEGIN DELETE FROM passkeys WHERE id = NEW.id; END`).run();
    try {
      const refused = await signIn();
      expect(refused.status).toBe(401);
      expect(refused.headers.get("Set-Cookie")).toBeNull();
    } finally {
      await env.DB.prepare("DROP TRIGGER remove_after_check").run();
    }
  });

  it("signs out a person's other sessions when they add their first passkey", async () => {
    const email = "first-key@site.example";
    let mine = await signedInAs(email, "editor");
    const elsewhere = `other${randomId()}`;
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const openElsewhere = async (token: string) => {
      const now = new Date().toISOString();
      await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, authenticated_at, method, user_agent, ip_prefix) VALUES (?, ?, ?, ?, ?, ?, 'code', '', '')")
        .bind(await sha256Hex(token), id, now, now, new Date(Date.now() + 3600_000).toISOString(), now)
        .run();
      return `__Host-hp_session=${token}`;
    };
    const addKey = async () => {
      const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: mine })).json()) as { challenge: string };
      const registration = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
      const added = await call("/ctrl/api/me/passkeys", { body: { credential: { id: registration.credentialId, response: registration.response }, label: "Key" }, cookie: mine });
      expect(added.status).toBe(200);
      return cookieFrom(added);
    };
    const status = async (cookie: string) => (await call("/ctrl/api/me", { cookie })).status;
    const byCode = await openElsewhere(elsewhere);
    expect(await status(byCode)).toBe(200);
    // The session that adds it goes on under a new token, and its old cookie stops working.
    const before = mine;
    mine = await addKey();
    expect([await status(byCode), await status(before), await status(mine)]).toEqual([401, 401, 200]);
    // A second passkey changes nothing about how the person signs in, so other devices stay signed in.
    const second = await openElsewhere(`second${randomId()}`);
    expect(await addKey()).toBe("");
    expect(await status(second)).toBe(200);
  });

  it("cancels the invites sent from other emailed-code sign-ins with the first passkey, however late they arrive", async () => {
    const mine = await signedInAs("first-key-invites@site.example", "owner");
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = 'first-key-invites@site.example'").first<{ id: string }>())!;
    const codeSession = async () => `__Host-hp_session=${await createSession(env.DB, id, { method: "code", email: "first-key-invites@site.example" }, { userAgent: "Stolen", ipPrefix: "", place: "" })}`;
    const inviteFrom = async (cookie: string, email: string) => expect((await call("/ctrl/api/users/invite", { body: { email, role: "owner" }, cookie })).status).toBe(200);
    const loggedOut = await codeSession();
    // The invite arrives after the log out was asked for and before it is written.
    expect(await interleaved("POST", "/auth/logout", loggedOut, {}, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await inviteFrom(loggedOut, "with-log-out@site.example");
    })).toBe(200);
    const stolen = await codeSession();
    // Sign-ins that start in the same millisecond are still two.
    await env.DB.prepare("UPDATE sessions SET created_at = (SELECT MIN(created_at) FROM sessions WHERE user_id = ?) WHERE user_id = ?").bind(id, id).run();
    const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: mine })).json()) as { challenge: string };
    const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
    const lateInvite = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await inviteFrom(stolen, "late-back-door@site.example");
    };
    expect(await interleaved("POST", "/me/passkeys", mine, { credential: { response }, label: "Key" }, lateInvite)).toBe(200);
    const { results } = await env.DB.prepare("SELECT email FROM invites WHERE invited_by = ? AND used_at IS NULL").bind(id).all();
    expect(results).toEqual([]);
  });

  it("adds no first passkey for a session that runs out while the passkey is checked", async () => {
    const email = "runs-out@site.example";
    const mine = await signedInAs(email, "editor");
    const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: mine })).json()) as { challenge: string };
    const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
    const runOut = async () => void (await env.DB.prepare("UPDATE sessions SET created_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 25 * 3600_000).toISOString(), email).run());
    expect(await interleaved("POST", "/me/passkeys", mine, { credential: { response }, label: "Key" }, runOut)).toBeGreaterThanOrEqual(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(email).first("n")).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(email).first("n")).toBe(1);
  });

  it("keeps an invite sent right after signing in again when the first passkey is added", async () => {
    const email = "signs-in-again@site.example";
    const id = await addUser(email, "owner");
    const signIn = async () => `__Host-hp_session=${await createSession(env.DB, id, { method: "code", email }, { userAgent: "", ipPrefix: "", place: "" })}`;
    const earlier = await signIn();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await call("/ctrl/api/auth/logout", { body: {}, cookie: earlier });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const mine = await signIn();
    expect((await call("/ctrl/api/users/invite", { body: { email: "own-guest@site.example", role: "editor" }, cookie: mine })).status).toBe(200);
    const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: mine })).json()) as { challenge: string };
    const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
    expect((await call("/ctrl/api/me/passkeys", { body: { credential: { response }, label: "Key" }, cookie: mine })).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 AS open FROM invites WHERE email = 'own-guest@site.example' AND used_at IS NULL").first()).toEqual({ open: 1 });
  });

  it("lets the database stamp the sessions that the end-sessions command ends", async () => {
    // The command's own statement: a time written into it would be older than an invite sent while wrangler starts.
    const statement = commandSource.match(/UPDATE sessions SET ended_at = [^;]+/)?.[0] ?? "";
    expect(statement).not.toContain("${");
    const cookie = await signedInAs("ended-by-command@site.example", "author");
    const before = new Date().toISOString();
    await env.DB.prepare(statement).run();
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(401);
    const ended = await env.DB.prepare("SELECT ended_at FROM sessions WHERE token_hash = ?").bind(await sha256Hex(cookie.split("=")[1] ?? "")).first<{ ended_at: string }>();
    expect(ended?.ended_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(ended!.ended_at >= before).toBe(true);
  });

  it("keeps the invites a person sent when their only sign-in adds the first passkey", async () => {
    const mine = await signedInAs("own-invites@site.example", "owner");
    await env.DB.prepare("UPDATE sessions SET method = 'code' WHERE user_id = (SELECT id FROM users WHERE email = 'own-invites@site.example')").run();
    expect((await call("/ctrl/api/users/invite", { body: { email: "wanted-guest@site.example", role: "editor" }, cookie: mine })).status).toBe(200);
    const moved = cookieFrom(await call("/ctrl/api/me/sessions/end-others", { body: {}, cookie: mine }));
    const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie: moved })).json()) as { challenge: string };
    const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
    expect((await call("/ctrl/api/me/passkeys", { body: { credential: { response }, label: "Key" }, cookie: moved })).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 AS open FROM invites WHERE email = 'wanted-guest@site.example' AND used_at IS NULL").first()).toEqual({ open: 1 });
  });

  it("does not run out of passkey sign-ins on a shared network after 20", async () => {
    const ip = "2001:db8:5a5a:1::1";
    for (let count = 0; count < RATE_LIMITS.signInAttempt.limit + 5; count++) expect((await call("/ctrl/api/auth/passkey/options", { body: {}, ip })).status).toBe(200);
  });

  it("makes someone an owner only once they have a passkey, unless owners may use codes", async () => {
    const owner = await signedInAs("promoter@site.example", "owner");
    const id = await addUser("promoted@site.example", "editor");
    const promote = () => call(`/ctrl/api/users/${id}`, { method: "PUT", body: { role: "owner" }, cookie: owner });
    const refused = await promote();
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("needs a passkey");
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(randomId(), id, randomId(), new Date().toISOString()).run();
    expect((await promote()).status).toBe(200);
  });

  it("keeps at least one active owner", async () => {
    const cookie = await signedInAs("solo-owner@site.example", "owner");
    const { results } = await env.DB.prepare("SELECT id FROM users WHERE role = 'owner' AND disabled_at IS NULL").all<{ id: string }>();
    // Leave only the signed-in owner active, then try to demote them.
    const me = ((await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string } }).user.id;
    for (const row of results) if (row.id !== me) await env.DB.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").bind(new Date().toISOString(), row.id).run();
    expect((await call(`/ctrl/api/users/${me}`, { method: "PUT", body: { role: "editor" }, cookie })).status).toBe(409);
  });

  it("ends the session on log out and blocks an author from Users", async () => {
    const cookie = await signedInAs("author@site.example", "author");
    expect((await call("/ctrl/api/users", { cookie })).status).toBe(403);
    expect((await call("/ctrl/api/auth/logout", { body: {}, cookie })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(401);
  });

  it("limits someone who lost every passkey to adding one", async () => {
    const cookie = await signedInAs("lost@site.example", "editor");
    await env.DB.prepare("UPDATE users SET passkey_required = 1 WHERE email = 'lost@site.example'").run();
    expect((await call("/ctrl/api/users", { cookie })).status).toBe(403);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(200);
  });
});

describe("a first passkey and an emailed code at the same moment", () => {
  it("starts no session from a code once the person has a passkey, unless owners may use codes", async () => {
    const id = await addUser("late-code@site.example", "owner");
    const start = () => createSession(env.DB, id, { method: "code", email: "late-code@site.example" }, { userAgent: "", ipPrefix: "", place: "" });
    expect(await start()).not.toBeNull();
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(randomId(), id, randomId(), new Date().toISOString()).run();
    expect(await start()).toBeNull();
    await env.DB.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('security', '{\"ownerEmailCodes\":true}', '')").run();
    expect(await start()).not.toBeNull();
    await env.DB.prepare("DELETE FROM settings WHERE key = 'security'").run();
  });

  it("starts no session from a code sent to an address the person has since changed", async () => {
    const id = await addUser("old-mailbox@site.example", "author");
    await env.DB.prepare("UPDATE users SET email = 'new-mailbox@site.example' WHERE id = ?").bind(id).run();
    const start = (email: string) => createSession(env.DB, id, { method: "code", email }, { userAgent: "", ipPrefix: "", place: "" });
    expect(await start("old-mailbox@site.example")).toBeNull();
    expect(await start("new-mailbox@site.example")).not.toBeNull();
  });

  it("keeps only one of two first passkeys added at once from two sessions", async () => {
    const email = "two-firsts@site.example";
    const mine = await signedInAs(email, "editor");
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const other = `__Host-hp_session=${await createSession(env.DB, id, { method: "code", email }, { userAgent: "", ipPrefix: "", place: "" })}`;
    const prepare = async (cookie: string) => {
      const { challenge } = (await (await call("/ctrl/api/me/passkeys/options", { body: {}, cookie })).json()) as { challenge: string };
      const { response } = await makeRegistration(await makeKey(COSE_ALG.ES256), challenge);
      return () => call("/ctrl/api/me/passkeys", { body: { credential: { response }, label: "Key" }, cookie });
    };
    const adds = [await prepare(mine), await prepare(other)];
    const statuses = await Promise.all(adds.map(async (add) => (await add()).status));
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    const left = async (sql: string) => (await env.DB.prepare(sql).bind(id).first<{ n: number }>())?.n;
    expect(await left("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?")).toBe(1);
    expect(await left("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND ended_at IS NULL")).toBe(1);
  });
});

describe("recovery and limits", () => {
  it("does not count an unreachable bot check against the network", async () => {
    const ip = "2001:db8:cccc:1::1";
    const ask = (turnstileToken: string) => call("/ctrl/api/auth/code", { body: { email: "outage@site.example", turnstileToken }, ip });
    for (let request = 0; request <= RATE_LIMITS.botCheckFailure.limit; request++) expect((await ask("unreachable-token")).status).toBe(503);
    expect((await ask("t")).status).toBe(200);
  });

  it("asks an unreachable bot check only so often for one network, even when the tries arrive together", async () => {
    const ip = "2001:db8:cccc:2::1";
    const room = 3;
    for (let count = room; count < RATE_LIMITS.botCheckTry.limit; count++) await rateLimit(env, "botCheckTry", [{ ip }]);
    const tries = Array.from({ length: 10 }, () => call("/ctrl/api/auth/code", { body: { email: "outage@site.example", turnstileToken: "unreachable-token" }, ip }));
    const statuses = (await Promise.all(tries)).map((response) => response.status);
    expect(statuses.filter((status) => status === 503)).toHaveLength(room);
    expect(statuses.filter((status) => status === 429)).toHaveLength(10 - room);
  });

  it("recovers an owner only with a printed reset invite, ending their old sessions and passkeys", async () => {
    const oldSession = await signedInAs("recover@site.example", "owner");
    const userId = ((await (await call("/ctrl/api/me", { cookie: oldSession })).json()) as { user: { id: string } }).user.id;
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(randomId(), userId, randomId(), new Date().toISOString()).run();

    // An invite sent from the admin does not recover an existing account.
    expect((await call("/ctrl/api/auth/invite", { body: { token: await inviteToken("recover@site.example", "owner"), name: "X" } })).status).toBe(400);

    // Whoever held the old account may have left an invite open to come back by.
    expect((await call("/ctrl/api/users/invite", { body: { email: "left-open@site.example", role: "owner" }, cookie: oldSession })).status).toBe(200);
    const token = `tok${randomId()}`;
    await env.DB.prepare("INSERT INTO invites (id, email, role, token_hash, delivery_status, expires_at, created_at) VALUES (?, ?, 'owner', ?, 'printed', ?, ?)")
      .bind(randomId(), "recover@site.example", await sha256Hex(token), new Date(Date.now() + 3600_000).toISOString(), new Date().toISOString())
      .run();
    const recovered = await call("/ctrl/api/auth/invite", { body: { token, name: "X" } });
    expect(recovered.status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: oldSession })).status).toBe(401);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?").bind(userId).first<{ n: number }>();
    expect(left?.n).toBe(0);
    expect(await env.DB.prepare("SELECT 1 FROM invites WHERE email = 'left-open@site.example' AND used_at IS NULL").first()).toBeNull();
  });

  it("keeps an owner's last passkey when two removals race", async () => {
    const cookie = await signedInAs("two-keys@site.example", "owner");
    const userId = ((await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string } }).user.id;
    const ids = [randomId(), randomId()];
    for (const id of ids) await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(id, userId, randomId(), new Date().toISOString()).run();
    const results = await Promise.all(ids.map((id) => call(`/ctrl/api/me/passkeys/${id}`, { method: "DELETE", cookie })));
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  });

  it("mails three codes, then none for the address, known or not, and records who asked", async () => {
    const known = "asks-often@site.example";
    const userId = await addUser(known, "editor");
    const ask = (email: string) => call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
    const answers = async (email: string) => {
      const seen: string[] = [];
      for (let request = 0; request < 4; request++) {
        const response = await ask(email);
        seen.push(`${response.status} ${await response.text()}`);
      }
      return seen;
    };
    const forKnown = await answers(known);
    expect(forKnown.map((answer) => answer.slice(0, 3))).toEqual(["200", "200", "200", "429"]);
    expect(forKnown[3]).toContain("30 minutes");
    expect(await answers("asks-nobody@site.example")).toEqual(forKnown);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM test_codes WHERE to_address = ?").bind(known).first<{ n: number }>())?.n).toBe(3);
    // The last code still works during the pause.
    expect((await call("/ctrl/api/auth/code/verify", { body: { email: known, code: "x" } })).status).toBe(401);
    expect((await call("/ctrl/api/auth/code/verify", { body: { email: known, code: (await latestCode(known)) as string } })).status).toBe(200);
    const { results } = await env.DB.prepare("SELECT action, target, outcome FROM audit_log WHERE user_id = ? ORDER BY rowid").bind(userId).all();
    expect(results).toEqual([
      ...[1, 2, 3].map(() => ({ action: "sign_in_code", target: "", outcome: "done" })),
      { action: "sign_in_code", target: "rate_limited", outcome: "refused" },
      { action: "sign_in", target: "code", outcome: "refused" },
      { action: "sign_in", target: "code", outcome: "done" },
    ]);
    const unknown = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE target = ? AND user_id IS NULL AND outcome = 'refused'").bind(await emailHash(env, "asks-nobody@site.example")).first<{ n: number }>();
    expect(unknown?.n).toBe(3);
  });

  it("pauses a network after three codes, whatever addresses it asks for", async () => {
    const ip = "2001:db8:99:1::1";
    const ask = (email: string, from: string) => call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" }, ip: from });
    for (const name of ["one", "two", "three"]) expect((await ask(`${name}@probe.example`, ip)).status).toBe(200);
    const paused = await ask("four@probe.example", "2001:db8:99:1::2");
    expect(paused.status).toBe(429);
    expect(await paused.json()).toMatchObject({ error: "codes_paused", message: expect.stringContaining("30 minutes") });
    // The paused network used none of the fourth address's own codes.
    for (let request = 0; request < 3; request++) expect((await ask("four@probe.example", `2001:db8:99:${request + 2}::1`)).status).toBe(200);
    expect((await ask("four@probe.example", "2001:db8:99:9::1")).status).toBe(429);
  });

  it("keeps real sign-ins in the history however many tries were refused", async () => {
    const email = "history@site.example";
    const cookie = await signedInAs(email, "editor");
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const row = (outcome: string, at: number) => env.DB.prepare("INSERT INTO audit_log (id, user_id, action, target, outcome, ip_prefix, user_agent, at) VALUES (?, ?, 'sign_in', 'code', ?, '', '', ?)").bind(randomId(), id, outcome, new Date(at).toISOString());
    await env.DB.prepare("DELETE FROM audit_log WHERE user_id = ?").bind(id).run();
    await env.DB.batch([row("done", Date.now() - 100_000), ...Array.from({ length: 60 }, (_, index) => row("refused", Date.now() - index * 1000))]);
    const { signIns } = (await (await call(`/ctrl/api/users/${id}/sign-ins`, { cookie })).json()) as { signIns: { outcome: string }[] };
    expect(signIns.map((item) => item.outcome)).toEqual([...Array<string>(10).fill("refused"), "done"]);
  });

  it("does not let codes nobody asked for lock an address out", async () => {
    const address = "targeted@site.example";
    await addUser(address, "editor");
    for (let failure = 1; failure < RATE_LIMITS.codeFailure.limit; failure++) await rateLimit(env, "codeFailure", [{ email: address }]);
    const enter = (code: string) => call("/ctrl/api/auth/code/verify", { body: { email: address, code } });
    expect((await enter("123456")).status).toBe(401);
    await call("/ctrl/api/auth/code", { body: { email: address, turnstileToken: "t" } });
    const code = (await latestCode(address)) as string;
    // One wrong guess at a live code is the hundredth, so it does count.
    expect((await enter(code === "000000" ? "111111" : "000000")).status).toBe(401);
    expect((await enter(code)).status).toBe(429);
  });

  it("stops accepting codes for an address after 100 wrong ones", async () => {
    await addUser("guessed@site.example", "editor");
    for (let failure = 0; failure < RATE_LIMITS.codeFailure.limit; failure++) await rateLimit(env, "codeFailure", [{ email: "guessed@site.example" }]);
    await call("/ctrl/api/auth/code", { body: { email: "guessed@site.example", turnstileToken: "t" } });
    const code = (await latestCode("guessed@site.example")) as string;
    expect((await call("/ctrl/api/auth/code/verify", { body: { email: "guessed@site.example", code } })).status).toBe(429);
  });
});

describe("where a sign-in came from", () => {
  it("records the approximate place Cloudflare gives and lists it in the sign-in history", async () => {
    const response = await call("/ctrl/api/auth/invite", { body: { token: await inviteToken("placed@site.example", "editor"), name: "Placed" }, cf: { city: "Leeds", country: "GB" } });
    expect(response.status).toBe(200);
    const cookie = cookieFrom(response);
    const { user } = (await (await call("/ctrl/api/me", { cookie })).json()) as { user: { id: string } };
    const { signIns } = (await (await call(`/ctrl/api/users/${user.id}/sign-ins`, { cookie })).json()) as { signIns: { place: string; target: string }[] };
    expect(signIns[0]).toMatchObject({ target: "invite", place: "Leeds, GB" });
    // Apart from confirmations, other actions keep no place.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE place != '' AND action NOT IN ('sign_in', 'reauth')").first("n")).toBe(0);
  });

  it("writes the place as the city and country code, or what is known of them", () => {
    const place = (cf?: Record<string, unknown>) => approximatePlace(new Request(env.SITE_ORIGIN, cf ? { cf } : {}));
    expect(place({ city: "London", country: "GB" })).toBe("London, GB");
    expect(place({ country: "NL" })).toBe("NL");
    expect(place({ city: "Oxford", country: "not a code" })).toBe("Oxford");
    expect(place()).toBe("");
  });
});

describe("an owner's passkey grace period", () => {
  const readMe = async (cookie: string) => (await (await call("/ctrl/api/me", { cookie })).json()) as { passkeyDeadline: string | null; mustAddPasskey: boolean };

  it("gives an owner without a passkey the last day of their 7 days, and nobody else one", async () => {
    const owner = await signedInAs("grace-owner@site.example", "owner");
    const { user } = (await (await call("/ctrl/api/me", { cookie: owner })).json()) as { user: { id: string } };
    const firstSignIn = new Date(Date.now() - DAY_MS).toISOString();
    await env.DB.prepare("UPDATE users SET first_sign_in_at = ? WHERE id = ?").bind(firstSignIn, user.id).run();
    expect(await readMe(owner)).toMatchObject({ passkeyDeadline: new Date(Date.parse(firstSignIn) + OWNER_PASSKEY_GRACE_MS).toISOString(), mustAddPasskey: false });

    // Once the 7 days are over the passkey step takes over, and the reminder has no date to give.
    await env.DB.prepare("UPDATE users SET first_sign_in_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(user.id).run();
    expect(await readMe(owner)).toMatchObject({ passkeyDeadline: null, mustAddPasskey: true });

    const editor = await signedInAs("grace-editor@site.example", "editor");
    expect((await readMe(editor)).passkeyDeadline).toBeNull();
  });
});
