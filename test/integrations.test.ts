import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { apiRouter } from "../src/api/index";
import { integrationRoutes } from "../src/api/integrations";
import { aiRoutes } from "../src/api/ai";
import { readProviderConfig } from "../src/ai/config";
import { validateCustomBaseUrl } from "../src/ai/custom-url";
import { openSecret, readIntegrationKey, holdIntegrationKey, deleteIntegrationKeyStatement, saveIntegrationKeyStatement, sealSecret } from "../src/ai/keys";
import { holdSettings, isSettingsConflict, readSettings, replaceSettingsStatement, type SettingsGroups, writeSettingsStatement } from "../src/db/settings";
import { call, interleaved, signedInAs } from "./helpers";

// The routes are registered here when src/api/index.ts does not yet register them itself.
if (apiRouter.match("GET", "/integrations") === null) integrationRoutes(apiRouter);
if (apiRouter.match("GET", "/ai/status") === null) aiRoutes(apiRouter);

const CLAUDE_KEY = "sk-ant-test-key";
const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

async function setIntegrations(patch: Partial<SettingsGroups["integrations"]>): Promise<void> {
  const current = await readSettings(env.DB, "integrations");
  await writeSettingsStatement(env.DB, "integrations", { ...current, ...patch }, null).run();
}

async function useClaude(cookie: string): Promise<void> {
  expect((await call("/ctrl/api/integrations/ai/claude", { method: "PUT", body: { key: CLAUDE_KEY, model: "claude-haiku-5-5" }, cookie })).status).toBe(200);
  expect((await call("/ctrl/api/integrations/ai/use", { body: { provider: "claude" }, cookie })).status).toBe(200);
}

describe("integration keys", () => {
  it("seals keys, opens them only under the same name, and never returns them", async () => {
    const cookie = await signedInAs("keys-owner@site.example", "owner");
    const saved = await call("/ctrl/api/integrations/ai/claude", { method: "PUT", body: { key: CLAUDE_KEY, model: "claude-haiku-5-5" }, cookie });
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain(CLAUDE_KEY);

    const overview = await call("/ctrl/api/integrations", { cookie });
    const overviewText = await overview.text();
    expect(overviewText).not.toContain(CLAUDE_KEY);
    const parsed = JSON.parse(overviewText) as { providers: { id: string; hasKey: boolean; model: string }[] };
    expect(parsed.providers.find((provider) => provider.id === "claude")).toMatchObject({ hasKey: true, model: "claude-haiku-5-5" });

    // The row holds no plain copy of the key, and the sealed value opens only under its own name.
    const row = await env.DB.prepare("SELECT iv, ciphertext FROM integration_keys WHERE name = 'ai:claude'").first<{ iv: ArrayBuffer; ciphertext: ArrayBuffer }>();
    expect(new TextDecoder().decode(new Uint8Array(row!.ciphertext))).not.toContain(CLAUDE_KEY);
    await (await saveIntegrationKeyStatement(env, "akismet", "akismet-round-trip")).run();
    expect(await readIntegrationKey(env, "akismet")).toBe("akismet-round-trip");
    const sealed = await sealSecret(env.HASH_SECRET, "akismet", "value");
    expect(await openSecret(env.HASH_SECRET, "akismet", sealed)).toBe("value");
    expect(await openSecret(env.HASH_SECRET, "ai:claude", sealed)).toBeNull();
    expect(await openSecret("another-hash-secret-that-is-long-enough-0123", "akismet", sealed)).toBeNull();

    // Saving without a key keeps the stored one.
    expect((await call("/ctrl/api/integrations/ai/claude", { method: "PUT", body: { model: "claude-sonnet-5-5" }, cookie })).status).toBe(200);
    const models = await json<{ models: { id: string; label: string }[] }>(await call("/ctrl/api/integrations/ai/claude/models", { cookie }));
    expect(models.models).toContainEqual({ id: "claude-haiku-5-5", label: "Claude Haiku 5.5" });
  });

  it("refuses a switch that relies on a key changed or removed since it was read", async () => {
    await (await saveIntegrationKeyStatement(env, "akismet", "first")).run();
    const settingsHeld = await holdSettings(env.DB, "integrations");
    const keyHeld = await holdIntegrationKey(env, "akismet");
    const save = () => replaceSettingsStatement(env.DB, "integrations", settingsHeld.stored, settingsHeld.value, "", keyHeld.unchanged).run();
    await (await saveIntegrationKeyStatement(env, "akismet", "second")).run();
    expect(isSettingsConflict(await save().catch((error: unknown) => error))).toBe(true);
    await deleteIntegrationKeyStatement(env.DB, "akismet").run();
    expect(isSettingsConflict(await save().catch((error: unknown) => error))).toBe(true);
  });

  it("never switches a service on while its key is being removed", async () => {
    const cookie = await signedInAs("keys-race@site.example", "owner");
    // Off to begin with, so removing the key leaves the settings as they were and only the key's own guard notices.
    expect((await call("/ctrl/api/integrations/newsletter", { method: "PUT", body: { key: "bd-key", enabled: false }, cookie })).status).toBe(200);
    expect(await interleaved("PUT", "/integrations/newsletter", cookie, { enabled: true }, () => call("/ctrl/api/integrations/newsletter", { method: "DELETE", cookie }))).toBe(409);
    expect((await readSettings(env.DB, "integrations")).newsletter).toBe(false);
  });

  it("lets only owners see or change integrations", async () => {
    const editor = await signedInAs("keys-editor@site.example", "editor");
    const author = await signedInAs("keys-author@site.example", "author");
    expect((await call("/ctrl/api/integrations", { cookie: editor })).status).toBe(403);
    expect((await call("/ctrl/api/integrations/ai/claude", { method: "PUT", body: { key: CLAUDE_KEY, model: "claude-haiku-5-5" }, cookie: author })).status).toBe(403);
    expect((await call("/ctrl/api/integrations/akismet", { method: "DELETE", cookie: editor })).status).toBe(403);
    expect((await call("/ctrl/api/integrations/support", { method: "PUT", body: {}, cookie: author })).status).toBe(403);
  });
});

describe("AI models and spam protection", () => {
  it("refuses the AI spam check while no AI model works", async () => {
    const cookie = await signedInAs("spam-owner@site.example", "owner");
    // Claude chosen but its settings gone: nothing works until it is set up again.
    await env.DB.prepare("DELETE FROM integration_keys WHERE name = 'ai:claude'").run();
    await setIntegrations({ ai: { provider: "claude", model: "claude-haiku-5-5", baseUrl: "" }, aiSpam: { comments: false, messages: false } });
    const refused = await call("/ctrl/api/integrations/spam-ai", { method: "PUT", body: { comments: true, messages: false }, cookie });
    expect(refused.status).toBe(409);
    expect((await json<{ error: string }>(refused)).error).toBe("needs_ai_model");
    expect((await json<{ ai: unknown }>(await call("/ctrl/api/integrations", { cookie }))).ai).toBeNull();
    expect((await call("/ctrl/api/integrations/spam-ai", { method: "PUT", body: { comments: false, messages: false }, cookie })).status).toBe(200);

    await useClaude(cookie);
    expect((await call("/ctrl/api/integrations/spam-ai", { method: "PUT", body: { comments: true, messages: true }, cookie })).status).toBe(200);
    const tested = await json<{ ok: boolean; message: string }>(await call("/ctrl/api/integrations/ai/claude/test", { body: {}, cookie }));
    expect(tested.ok).toBe(true);
    expect(tested.message).toMatch(/^Connected\. Claude Haiku 5\.5 answered in \d+\.\d seconds\.$/);
  });

  it("accepts only public HTTPS addresses for a custom server, and treats a redirect as a failure", async () => {
    for (const bad of ["http://llm.example.com/v1", "https://localhost/v1", "https://box.local/v1", "https://127.0.0.1/v1", "https://10.0.0.5/v1", "https://169.254.169.254/v1", "https://[::1]/v1", "https://[fe80::1]/v1", "https://[::ffff:127.0.0.1]/v1", "https://user:secret@llm.example.com/v1", "https://llm.example.com/v1?x=1"]) {
      expect(() => validateCustomBaseUrl(bad), bad).toThrow();
    }
    expect(validateCustomBaseUrl("https://llm.example.com/v1/")).toBe("https://llm.example.com/v1");
    expect(validateCustomBaseUrl("https://203.0.114.9/v1")).toBe("https://203.0.114.9/v1");

    const cookie = await signedInAs("custom-owner@site.example", "owner");
    const refused = await call("/ctrl/api/integrations/ai/custom", { method: "PUT", body: { baseUrl: "https://127.0.0.1/v1", model: "llama-test" }, cookie });
    expect(refused.status).toBe(400);
    expect((await json<{ field: string }>(refused)).field).toBe("baseUrl");

    expect((await call("/ctrl/api/integrations/ai/custom", { method: "PUT", body: { baseUrl: "https://llm.example.com/v1", model: "llama-test" }, cookie })).status).toBe(200);
    expect((await json<{ ok: boolean }>(await call("/ctrl/api/integrations/ai/custom/test", { body: {}, cookie }))).ok).toBe(true);
    expect((await json<{ models: { id: string }[] }>(await call("/ctrl/api/integrations/ai/custom/models", { cookie }))).models).toEqual([{ id: "llama-test", label: "llama-test" }]);

    expect((await call("/ctrl/api/integrations/ai/custom", { method: "PUT", body: { baseUrl: "https://redirect.example.com/v1", model: "llama-test" }, cookie })).status).toBe(200);
    const redirected = await json<{ ok: boolean; message: string }>(await call("/ctrl/api/integrations/ai/custom/test", { body: {}, cookie }));
    expect(redirected.ok).toBe(false);
    expect(redirected.message).toContain("redirect");
  });

  it("needs an Akismet key before checking with it, and never returns the key", async () => {
    const cookie = await signedInAs("akismet-owner@site.example", "owner");
    await env.DB.prepare("DELETE FROM integration_keys WHERE name = 'akismet'").run();
    const missing = await call("/ctrl/api/integrations/akismet", { method: "PUT", body: { comments: true, messages: false }, cookie });
    expect(missing.status).toBe(400);
    const saved = await call("/ctrl/api/integrations/akismet", { method: "PUT", body: { key: "akismet-test-key", comments: true, messages: false }, cookie });
    expect(saved.status).toBe(200);
    const savedText = await saved.text();
    expect(savedText).not.toContain("akismet-test-key");
    expect(JSON.parse(savedText)).toEqual({ akismet: { comments: true, messages: false, hasKey: true } });
    expect(await json<{ ok: boolean; message: string }>(await call("/ctrl/api/integrations/akismet/verify", { body: {}, cookie }))).toEqual({ ok: true, message: "Key is valid." });
    expect((await call("/ctrl/api/integrations/akismet", { method: "DELETE", cookie })).status).toBe(200);
    expect((await json<{ akismet: unknown }>(await call("/ctrl/api/integrations", { cookie }))).akismet).toEqual({ comments: false, messages: false, hasKey: false });
  });
});

describe("support link", () => {
  it("validates the link, saves it and records a site operation", async () => {
    const cookie = await signedInAs("support-owner@site.example", "owner");
    const opsBefore = (await env.DB.prepare("SELECT COUNT(*) AS n FROM site_ops").first<{ n: number }>())!.n;
    const body = { provider: "buymeacoffee", username: "someone", buttonText: "Buy me a coffee", placement: "end-of-post", enabled: true };
    const saved = await call("/ctrl/api/integrations/support", { method: "PUT", body, cookie });
    expect(saved.status).toBe(200);
    expect((await json<{ support: { url: string } }>(saved)).support.url).toBe("https://buymeacoffee.com/someone");
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM site_ops").first<{ n: number }>())!.n).toBe(opsBefore + 1);
    expect((await json<{ support: unknown }>(await call("/ctrl/api/integrations", { cookie }))).support).toEqual({ ...body, url: "https://buymeacoffee.com/someone" });

    const wrongHost = await call("/ctrl/api/integrations/support", { method: "PUT", body: { provider: "stripe", url: "https://evil.example/pay", buttonText: "Support", placement: "block-only", enabled: true }, cookie });
    expect(wrongHost.status).toBe(400);
    expect((await call("/ctrl/api/integrations/support", { method: "PUT", body: { ...body, buttonText: "x".repeat(31) }, cookie })).status).toBe(400);
    expect((await call("/ctrl/api/integrations/support", { method: "PUT", body: { provider: "stripe", url: "https://buy.stripe.com/test_abc", buttonText: "Support", placement: "block-only", enabled: false }, cookie })).status).toBe(200);
    expect((await call("/ctrl/api/integrations/support", { method: "DELETE", cookie })).status).toBe(200);
    expect((await json<{ support: unknown }>(await call("/ctrl/api/integrations", { cookie }))).support).toBeNull();
  });
});

describe("two owners saving integrations at the same moment", () => {
  it("never undoes one service's save with another's", async () => {
    const cookie = await signedInAs("pair-saver@site.example", "owner");
    const put = (path: string, body: unknown) => call(`/ctrl/api/integrations/${path}`, { method: "PUT", body, cookie });
    for (let round = 0; round < 10; round++) {
      await setIntegrations({ googleAnalyticsId: "", webAnalyticsToken: "" });
      const [google, web] = await Promise.all([put("google-analytics", { measurementId: "G-PAIR123456" }), put("web-analytics", { token: "a".repeat(32) })]);
      expect([200, 409]).toContain(google.status);
      expect([200, 409]).toContain(web.status);
      const stored = await readSettings(env.DB, "integrations");
      expect([stored.googleAnalyticsId !== "", stored.webAnalyticsToken !== ""]).toEqual([google.status === 200, web.status === 200]);
    }
    await setIntegrations({ googleAnalyticsId: "", webAnalyticsToken: "" });
  });
});

describe("integrations review fixes", () => {
  /** Moves the user's sign-in an hour back, past the 10 minutes changes here need. */
  const ageSignIn = (email: string) => env.DB.prepare("UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").bind(new Date(Date.now() - 3600_000).toISOString(), email).run();

  it("needs a recent sign-in for every integrations change, but not to read or test", async () => {
    const email = "stale-owner@site.example";
    const cookie = await signedInAs(email, "owner");
    await useClaude(cookie);
    await ageSignIn(email);
    const writes: [string, string, unknown][] = [
      ["/ctrl/api/integrations/ai/claude", "PUT", { model: "claude-haiku-5-5" }],
      ["/ctrl/api/integrations/ai/use", "POST", { provider: "claude" }],
      ["/ctrl/api/integrations/ai/claude", "DELETE", undefined],
      ["/ctrl/api/integrations/spam-ai", "PUT", { comments: false, messages: false }],
      ["/ctrl/api/integrations/akismet", "PUT", { comments: false, messages: false }],
      ["/ctrl/api/integrations/akismet", "DELETE", undefined],
      ["/ctrl/api/integrations/akismet/verify", "POST", { key: "akismet-test-key" }],
      ["/ctrl/api/integrations/support", "PUT", { provider: "kofi", username: "someone", buttonText: "Support", placement: "end-of-post", enabled: true }],
      ["/ctrl/api/integrations/support", "DELETE", undefined],
    ];
    for (const [path, method, body] of writes) {
      const response = await call(path, { method, body, cookie });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect((await json<{ error: string }>(response)).error, `${method} ${path}`).toBe("recent_sign_in");
    }
    expect((await call("/ctrl/api/integrations", { cookie })).status).toBe(200);
    expect((await call("/ctrl/api/integrations/ai/claude/test", { body: {}, cookie })).status).toBe(200);
  });

  it("publishes which services check the forms when a spam check is switched", async () => {
    const cookie = await signedInAs("checks-publish@site.example", "owner");
    await useClaude(cookie);
    const lastOp = () => env.DB.prepare("SELECT kind, payload_json FROM site_ops ORDER BY seq DESC LIMIT 1").first<{ kind: string; payload_json: string }>();
    expect((await call("/ctrl/api/integrations/spam-ai", { method: "PUT", body: { comments: true, messages: false }, cookie })).status).toBe(200);
    const op = await lastOp();
    expect(op?.kind).toBe("settings");
    expect(JSON.parse(op?.payload_json ?? "{}").settings.integrations.checks).toEqual({ comments: { akismet: false, ai: true }, messages: { akismet: false, ai: false } });
    // Saving the same switches again changes nothing visitors see, so no build is asked for.
    const seq = (await env.DB.prepare("SELECT MAX(seq) AS seq FROM site_ops").first<{ seq: number }>())?.seq;
    expect((await call("/ctrl/api/integrations/spam-ai", { method: "PUT", body: { comments: true, messages: false }, cookie })).status).toBe(200);
    expect((await env.DB.prepare("SELECT MAX(seq) AS seq FROM site_ops").first<{ seq: number }>())?.seq).toBe(seq);
    await setIntegrations({ aiSpam: { comments: false, messages: false } });
  });

  it("lists a custom server's models before anything is saved, and sends the stored key only to its own server", async () => {
    const cookie = await signedInAs("custom-check@site.example", "owner");
    const check = (body: Record<string, string>) => call("/ctrl/api/integrations/ai/custom/models", { body, cookie });
    await call("/ctrl/api/integrations/ai/custom", { method: "DELETE", cookie });
    const found = await check({ baseUrl: "https://llm.example.com/v1" });
    expect((await json<{ models: { id: string }[] }>(found)).models).toEqual([{ id: "llama-test", label: "llama-test" }]);
    expect(await readProviderConfig(env, "custom")).toBeNull();

    for (const baseUrl of ["https://127.0.0.1/v1", "https://redirect.example.com/v1"]) {
      const refused = await check({ baseUrl });
      expect(refused.status).toBe(400);
      expect((await json<{ field: string }>(refused)).field).toBe("baseUrl");
    }

    await call("/ctrl/api/integrations/ai/custom", { method: "PUT", body: { baseUrl: "https://keyed.example.com/v1", model: "llama-test", key: "sk-keyed" }, cookie });
    const models = async (response: Response) => (await json<{ models: { id: string }[] }>(response)).models[0]?.id;
    expect(await models(await check({ baseUrl: "https://keyed.example.com/v1" }))).toBe("saw-sk-keyed");
    expect(await models(await check({ baseUrl: "https://keyed-two.example.com/v1" }))).toBe("saw-no-key");
    expect((await check({ baseUrl: "https://llm.example.com/v1" })).status).toBe(200);
    const author = await signedInAs("custom-check-author@site.example", "author");
    expect((await call("/ctrl/api/integrations/ai/custom/models", { body: { baseUrl: "https://llm.example.com/v1" }, cookie: author })).status).toBe(403);
    await call("/ctrl/api/integrations/ai/custom", { method: "DELETE", cookie });
  });

  it("drops the stored key when the custom server's address changes", async () => {
    const cookie = await signedInAs("custom-move@site.example", "owner");
    const save = (body: Record<string, string>) => call("/ctrl/api/integrations/ai/custom", { method: "PUT", body: { model: "llama-test", ...body }, cookie });
    expect((await save({ baseUrl: "https://llm.example.com/v1", key: "sk-custom-one" })).status).toBe(200);
    expect((await save({ baseUrl: "https://llm.example.com/v1" })).status).toBe(200);
    expect((await readProviderConfig(env, "custom"))?.key).toBe("sk-custom-one");
    expect((await save({ baseUrl: "https://other.example.com/v1" })).status).toBe(200);
    expect((await readProviderConfig(env, "custom"))?.key).toBe("");
  });

  it("limits provider calls per user", async () => {
    const cookie = await signedInAs("limit-owner@site.example", "owner");
    await useClaude(cookie);
    for (let attempt = 0; attempt < 30; attempt++) expect((await call("/ctrl/api/integrations/ai/claude/models", { cookie })).status).toBe(200);
    expect((await call("/ctrl/api/integrations/ai/claude/test", { body: {}, cookie })).status).toBe(429);
    expect((await call("/ctrl/api/integrations/akismet/verify", { body: { key: "akismet-test-key" }, cookie })).status).toBe(429);
    // Another owner has a window of their own.
    expect((await call("/ctrl/api/integrations/ai/claude/test", { body: {}, cookie: await signedInAs("limit-other@site.example", "owner") })).status).toBe(200);
  });

  it("tries the key derivation again after it fails once", async () => {
    const secret = `fresh-secret-${crypto.randomUUID()}`;
    const importKey = vi.spyOn(crypto.subtle, "importKey").mockRejectedValueOnce(new Error("derivation failed"));
    await expect(sealSecret(secret, "ai:test", "value")).rejects.toThrow("derivation failed");
    importKey.mockRestore();
    const sealed = await sealSecret(secret, "ai:test", "value");
    expect(await openSecret(secret, "ai:test", sealed)).toBe("value");
  });

  it("refuses a trailing-dot local name and IPv6 forms that carry an IPv4 address", () => {
    for (const bad of ["https://localhost./v1", "https://box.local./v1", "https://[2002:a00:1::1]/v1", "https://[64:ff9b::a00:1]/v1", "https://[::ffff:10.0.0.1]/v1", "https://[2001:0:4136:e378::1]/v1", "https://[2001:db8::1]/v1"]) {
      expect(() => validateCustomBaseUrl(bad), bad).toThrow();
    }
    expect(validateCustomBaseUrl("https://[2606:4700:4700::1111]/v1")).toBe("https://[2606:4700:4700::1111]/v1");
    expect(validateCustomBaseUrl("https://llm.example.com./v1")).toBe("https://llm.example.com./v1");
  });
});
