import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MAINTENANCE_ROUTES } from "../src/api/maintenance";
import { maskedAddress } from "../src/api/reauth";
import { deleteCodesStatement, issueSignInCode, redeemWithinLimit } from "../src/auth/codes";
import { codeStillAllowed, createSession, rotateSessionStatement } from "../src/auth/sessions";
import { sha256Hex } from "../src/lib/crypto";
import { emailHash } from "../src/forms/common";
import { RATE_LIMITS } from "../src/config";
import { rateLimit, underLimit } from "../src/limiter";
import { call, cookieFrom, interleaved, signedInAs } from "./helpers";

// Delivery blanks the code, and the queue may deliver before a test looks, so a trigger keeps a copy.
beforeAll(async () => {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS test_codes (to_address TEXT, subject TEXT)").run();
  await env.DB.prepare("CREATE TRIGGER IF NOT EXISTS keep_test_code AFTER INSERT ON mail_outbox WHEN NEW.kind = 'sign_in_code' BEGIN INSERT INTO test_codes VALUES (NEW.to_address, NEW.subject); END").run();
});

const latestCode = async (email: string) => {
  const row = await env.DB.prepare("SELECT subject FROM test_codes WHERE to_address = ? ORDER BY rowid DESC LIMIT 1").bind(email).first<{ subject: string }>();
  return row?.subject.match(/\d{6}/)?.[0] ?? null;
};

/** Moves the user's sign-in an hour back, past the 10 minutes integrations changes need. */
const ageSignIn = (email: string) => env.DB.prepare("UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 3600_000).toISOString(), email).run();

const saveCloudflareUsage = (cookie: string) => call("/ctrl/api/integrations/cloudflare-usage", { method: "PUT", cookie, body: { accountId: "0123456789abcdef0123456789abcdef" } });

describe("Confirm it's you with an emailed code, inside the dialog", () => {
  it("accepts a correct code, moves the session to a new token and lets the waiting save through", async () => {
    const email = `reauth-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "editor");
    await env.DB.prepare("UPDATE users SET role = 'owner' WHERE email = ?").bind(email).run();
    await ageSignIn(email);
    expect((await saveCloudflareUsage(cookie)).status).toBe(403);

    const sent = await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    expect(sent.status).toBe(200);
    expect(((await sent.json()) as { sentTo: string }).sentTo).toBe(maskedAddress(email));
    const code = await latestCode(email);
    expect(code).toMatch(/^\d{6}$/);

    const verified = await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code }, cf: { city: "Leeds", country: "GB" } });
    expect(verified.status).toBe(200);
    const renewed = cookieFrom(verified);
    expect(renewed).not.toBe(cookie);
    // A copy of the cookie from before the check is worth nothing after it.
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(401);
    // Past the sign-in check: what answers now is the form's own validation, never recent_sign_in.
    expect((await call("/ctrl/api/me", { cookie: renewed })).status).toBe(200);
    expect((await saveCloudflareUsage(renewed)).status).toBe(400);
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const { signIns } = (await (await call(`/ctrl/api/users/${id}/sign-ins`, { cookie: renewed })).json()) as { signIns: { action: string; target: string }[] };
    expect(signIns).toContainEqual(expect.objectContaining({ action: "reauth", target: "code", outcome: "done", place: "Leeds, GB" }));
  });

  it("tells the dialog whether a code may be used at all", async () => {
    const email = `reauth-allowed-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "editor");
    const allowed = async () => ((await (await call("/ctrl/api/me", { cookie })).json()) as { codesAllowed: boolean }).codesAllowed;
    expect(await allowed()).toBe(true);
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) SELECT ?, id, ?, 'x', -7, '' FROM users WHERE email = ?").bind(crypto.randomUUID(), crypto.randomUUID(), email).run();
    expect(await allowed()).toBe(false);
  });

  it("refuses a wrong code and leaves the sign-in time old", async () => {
    const email = `reauth-wrong-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "owner");
    await ageSignIn(email);
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    const real = await latestCode(email);
    const wrong = real === "000000" ? "111111" : "000000";
    expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: wrong } })).status).toBe(400);
    // The code still works, so the person is told to look again, not to use up another one.
    const again = await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: wrong } });
    expect(await again.json()).toMatchObject({ field: "code", message: "That code is not right. Check the email and try again." });
    expect((await saveCloudflareUsage(cookie)).status).toBe(403);
  });

  it("says to ask for a new code once the last try is used", async () => {
    const email = `reauth-tries-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    const real = await latestCode(email);
    const wrong = real === "000000" ? "111111" : "000000";
    const messages: string[] = [];
    for (let tries = 0; tries < 5; tries += 1) messages.push(((await (await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: wrong } })).json()) as { message: string }).message);
    expect(messages.slice(0, 4).every((message) => message.endsWith("try again."))).toBe(true);
    expect(messages[4]).toContain("Ask for a new one");
    expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: real } })).status).toBe(400);
  });

  it("stores nothing when codes stop for the person after the code was read", async () => {
    const email = `reauth-late-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    const { id } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const held = await sha256Hex(cookie.split("=")[1] ?? "");
    const rotated = await rotateSessionStatement(env.DB, held, codeStillAllowed(id, email));
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, 'x', -7, ?)").bind(crypto.randomUUID(), id, crypto.randomUUID(), new Date().toISOString()).run();
    expect((await rotated.statement.run()).meta.changes).toBe(0);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(200);
  });

  it("stores nothing when the session runs out while the code is checked", async () => {
    const email = `reauth-lapsed-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    const held = await sha256Hex(cookie.split("=")[1] ?? "");
    const rotated = await rotateSessionStatement(env.DB, held);
    await env.DB.prepare("UPDATE sessions SET created_at = ? WHERE token_hash = ?").bind(new Date(Date.now() - 25 * 3600_000).toISOString(), held).run();
    expect((await rotated.statement.run()).meta.changes).toBe(0);
  });

  it("records a session that ran out meanwhile as that, not as codes being off", async () => {
    const email = `reauth-ran-out-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    const runOut = () => env.DB.prepare("UPDATE sessions SET created_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 25 * 3600_000).toISOString(), email).run();
    expect(await interleaved("POST", "/me/reauth/code/verify", cookie, { code: await latestCode(email) }, runOut)).toBe(409);
    expect(await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'reauth' AND user_id = (SELECT id FROM users WHERE email = ?)").bind(email).first("target")).toBe("code:session_ended");
  });

  it("lets another browser sign this one out by the row it listed before the code was entered", async () => {
    const email = `reauth-listed-${crypto.randomUUID()}@site.example`;
    const confirming = await signedInAs(email, "author");
    const { id: userId } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const other = `__Host-hp_session=${await createSession(env.DB, userId, { method: "invite" }, { userAgent: "", ipPrefix: "", place: "" })}`;
    const listed = (await sha256Hex(confirming.split("=")[1] ?? "")).slice(0, 16);
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie: confirming });
    const renewed = cookieFrom(await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie: confirming, body: { code: await latestCode(email) } }));
    const signOut = () => call(`/ctrl/api/me/sessions/${listed}`, { method: "DELETE", cookie: other });
    expect((await signOut()).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: renewed })).status).toBe(401);
    expect((await call("/ctrl/api/me", { cookie: other })).status).toBe(200);
    // Nothing is left to end, so neither the answer nor the audit log says something was.
    expect((await signOut()).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'session_ended' AND target = ?").bind(listed).first("n")).toBe(1);
  });

  it("follows a session stored before sign-ins had an id through a confirmation", async () => {
    const email = `reauth-old-moved-${crypto.randomUUID()}@site.example`;
    const confirming = await signedInAs(email, "author");
    const { id: userId } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    await env.DB.prepare("UPDATE sessions SET sign_in_id = NULL, created_at = ? WHERE user_id = ?").bind(new Date(Date.now() - 60_000).toISOString(), userId).run();
    const other = `__Host-hp_session=${await createSession(env.DB, userId, { method: "invite" }, { userAgent: "", ipPrefix: "", place: "" })}`;
    const listed = (await sha256Hex(confirming.split("=")[1] ?? "")).slice(0, 16);
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie: confirming });
    const renewed = cookieFrom(await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie: confirming, body: { code: await latestCode(email) } }));
    expect((await call("/ctrl/api/me", { cookie: renewed })).status).toBe(200);
    expect((await call(`/ctrl/api/me/sessions/${listed}`, { method: "DELETE", cookie: other })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: renewed })).status).toBe(401);
    expect((await call("/ctrl/api/me", { cookie: other })).status).toBe(200);
  });

  it("signs out one session stored before sign-ins had an id, and no other", async () => {
    const email = `reauth-old-rows-${crypto.randomUUID()}@site.example`;
    const mine = await signedInAs(email, "author");
    // Without an id the start time tells two sign-ins apart.
    await env.DB.prepare("UPDATE sessions SET created_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 60_000).toISOString(), email).run();
    const { id: userId } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const old = (await createSession(env.DB, userId, { method: "invite" }, { userAgent: "", ipPrefix: "", place: "" })) ?? "";
    await env.DB.prepare("UPDATE sessions SET sign_in_id = NULL WHERE user_id = ?").bind(userId).run();
    expect((await call(`/ctrl/api/me/sessions/${(await sha256Hex(old)).slice(0, 16)}`, { method: "DELETE", cookie: mine })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie: `__Host-hp_session=${old}` })).status).toBe(401);
    expect((await call("/ctrl/api/me", { cookie: mine })).status).toBe(200);
  });

  it("keeps confirmation codes and sign-in codes apart", async () => {
    const email = `reauth-apart-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    const confirmation = await latestCode(email);
    expect((await call("/ctrl/api/auth/code/verify", { body: { email, code: confirmation } })).status).toBe(401);
    await call("/ctrl/api/auth/code", { body: { email, turnstileToken: "t" } });
    const signIn = await latestCode(email);
    if (signIn !== confirmation) expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: signIn } })).status).toBe(400);
    expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: confirmation } })).status).toBe(200);
  });

  it("goes with everything else when the address is erased", async () => {
    const email = `reauth-erase-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    const code = await latestCode(email);
    await deleteCodesStatement(env.DB, await emailHash(env, email)).run();
    expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code } })).status).toBe(400);
  });

  it("says when no more codes go out, so the last one can still be entered", async () => {
    const email = `reauth-paused-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    for (let sent = 0; sent < 3; sent += 1) expect((await call("/ctrl/api/me/reauth/code", { method: "POST", cookie })).status).toBe(200);
    const paused = await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    expect(paused.status).toBe(429);
    expect(((await paused.json()) as { error: string }).error).toBe("codes_paused");
    // An added passkey, or an owner who turns codes off, makes the last one useless too.
    const { id: userId } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) VALUES (?, ?, ?, '', -7, ?)").bind(crypto.randomUUID(), userId, crypto.randomUUID(), new Date().toISOString()).run();
    const off = await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    expect([off.status, ((await off.json()) as { message: string }).message]).toEqual([409, "Emailed codes are off for your account. Use your passkey."]);
  });

  it("lets no more than the last free try through when wrong codes come in together", async () => {
    const email = `reauth-together-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    const wrong = (await latestCode(email)) === "000000" ? "111111" : "000000";
    for (let failure = 1; failure < RATE_LIMITS.codeFailure.limit; failure += 1) await rateLimit(env, "codeFailure", [{ email }]);
    const answers = await Promise.all([1, 2, 3].map(() => call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: wrong } })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([400, 429, 429]);
  });

  it("gives the try back when the database does not answer", async () => {
    const email = `reauth-down-${crypto.randomUUID()}@site.example`;
    for (let failure = 1; failure < RATE_LIMITS.codeFailure.limit; failure += 1) await rateLimit(env, "codeFailure", [{ email }]);
    const down = { ...env, DB: { prepare: () => { throw new Error("down"); } } } as unknown as Env;
    await expect(redeemWithinLimit(down, () => undefined, email, "123456")).rejects.toThrow("down");
    expect(await underLimit(env, "codeFailure", { email })).toBe(true);
  });

  it("keeps the check going until the try is given back, also when nobody waits for the answer", async () => {
    let refund: () => void = () => undefined;
    let refunding = false;
    const slow = { ...env, LIMITER: { getByName: () => ({ hit: async () => ({ allowed: true }), refund: () => ((refunding = true), new Promise<void>((resolve) => (refund = resolve))) }) } } as unknown as Env;
    const kept: Promise<unknown>[] = [];
    void redeemWithinLimit(slow, (work) => void kept.push(work), "nobody@site.example", "123456");
    expect(kept).toHaveLength(1);
    let isOver = false;
    void kept[0]!.then(() => (isOver = true));
    await vi.waitFor(() => expect(refunding).toBe(true));
    expect(isOver).toBe(false);
    refund();
    await vi.waitFor(() => expect(isOver).toBe(true));
  });

  it("accepts a right code when giving the try back fails, since the code is spent by then", async () => {
    const email = `reauth-refund-${crypto.randomUUID()}@site.example`;
    await signedInAs(email, "author");
    const mailed: Promise<unknown>[] = [];
    await issueSignInCode(env, email, (work) => void mailed.push(work));
    await Promise.all(mailed);
    const failing = {
      ...env,
      LIMITER: {
        getByName: () => ({ hit: async () => ({ allowed: true }), refund: async () => { throw new Error("reset"); } }),
      },
    } as unknown as Env;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await redeemWithinLimit(failing, () => undefined, email, (await latestCode(email))!))?.userId).toBeTruthy();
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("code_refund_failed"));
    } finally {
      logged.mockRestore();
    }
  });

  it("waits for no code that would be refused, once the address or the network has used up its tries", async () => {
    const start = async () => {
      const email = `reauth-used-up-${crypto.randomUUID()}@site.example`;
      const cookie = await signedInAs(email, "author");
      const ask = async (ip: string) => ((await (await call("/ctrl/api/me/reauth/code", { method: "POST", cookie, ip })).json()) as { error?: string }).error;
      return { email, ask };
    };
    const blocked = await start();
    expect(await blocked.ask("192.0.2.11")).toBeUndefined();
    for (let failure = 0; failure < RATE_LIMITS.codeFailure.limit; failure += 1) await rateLimit(env, "codeFailure", [{ email: blocked.email }]);
    expect(await blocked.ask("192.0.2.11")).toBe("rate_limited");

    const busy = await start();
    for (let sent = 0; sent < 3; sent += 1) await busy.ask("192.0.2.12");
    expect(await busy.ask("192.0.2.12")).toBe("codes_paused");
    for (let tried = 0; tried < RATE_LIMITS.signInAttempt.limit; tried += 1) await rateLimit(env, "signInAttempt", [{ ip: "192.0.2.12" }]);
    expect(await busy.ask("192.0.2.12")).toBe("rate_limited");

    // Also when another code could still be asked for.
    const late = await start();
    for (let tried = 0; tried < RATE_LIMITS.signInAttempt.limit; tried += 1) await rateLimit(env, "signInAttempt", [{ ip: "192.0.2.13" }]);
    expect(await late.ask("192.0.2.13")).toBe("rate_limited");
    expect(await latestCode(late.email)).toBeNull();
  });

  it("gives the try back for a right code", async () => {
    const email = `reauth-right-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    for (let failure = 1; failure < RATE_LIMITS.codeFailure.limit; failure += 1) await rateLimit(env, "codeFailure", [{ email }]);
    expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", cookie, body: { code: await latestCode(email) } })).status).toBe(200);
    expect(await underLimit(env, "codeFailure", { email })).toBe(true);
  });

  it("asks for no code when none was sent to this session before codes were paused", async () => {
    const email = `reauth-never-sent-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    const { id: userId } = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
    const other = `__Host-hp_session=${await createSession(env.DB, userId, { method: "invite" }, { userAgent: "", ipPrefix: "", place: "" })}`;
    for (let sent = 0; sent < 3; sent += 1) await call("/ctrl/api/me/reauth/code", { method: "POST", cookie: other });
    const paused = await call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    expect(paused.status).toBe(429);
    const { error, message } = (await paused.json()) as { error: string; message: string };
    expect(error).not.toBe("codes_paused");
    expect(message).toMatch(/minutes before asking for another\.$/);
  });

  it("says codes are off, not to wait for one, also once the requests are used up", async () => {
    const email = `reauth-off-paused-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "owner");
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) SELECT ?, id, ?, 'x', -7, ? FROM users WHERE email = ?").bind(crypto.randomUUID(), crypto.randomUUID(), new Date().toISOString(), email).run();
    const ask = () => call("/ctrl/api/me/reauth/code", { method: "POST", cookie });
    for (let tries = 0; tries < 4; tries += 1) expect((await ask()).status).toBe(409);
  });

  it("says codes are off for someone with a passkey, without ending their session", async () => {
    const email = `reauth-off-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "owner");
    await env.DB.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, created_at) SELECT ?, id, ?, 'x', -7, ? FROM users WHERE email = ?").bind(crypto.randomUUID(), crypto.randomUUID(), new Date().toISOString(), email).run();
    expect((await call("/ctrl/api/me/reauth/code", { method: "POST", cookie })).status).toBe(409);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(200);
  });

  it("works for someone who must add a passkey first", async () => {
    const email = `reauth-owes-${crypto.randomUUID()}@site.example`;
    const cookie = await signedInAs(email, "author");
    await env.DB.prepare("UPDATE users SET passkey_required = 1 WHERE email = ?").bind(email).run();
    expect((await call("/ctrl/api/entries?type=post", { cookie })).status).toBe(403);
    expect((await call("/ctrl/api/me/reauth/code", { method: "POST", cookie })).status).toBe(200);
  });

  it("stays open during maintenance, which only a recent sign-in can turn off", () => {
    expect(MAINTENANCE_ROUTES.has("/me/reauth/code")).toBe(true);
    expect(MAINTENANCE_ROUTES.has("/me/reauth/code/verify")).toBe(true);
  });

  it("needs a session", async () => {
    expect((await call("/ctrl/api/me/reauth/code", { method: "POST" })).status).toBe(401);
    expect((await call("/ctrl/api/me/reauth/code/verify", { method: "POST", body: { code: "123456" } })).status).toBe(401);
  });

  it("masks the address shown in the dialog", () => {
    expect(maskedAddress("asha@yoursite.example")).toBe("a••••@yoursite.example");
  });
});
