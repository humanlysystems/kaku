import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { apiRouter } from "../src/api/index";
import { integrationRoutes } from "../src/api/integrations";
import { aiRoutes } from "../src/api/ai";
import { validateCustomBaseUrl } from "../src/ai/custom-url";
import { openSecret, readIntegrationKey, saveIntegrationKey, sealSecret } from "../src/ai/keys";
import { readSettings, type SettingsGroups, writeSettingsStatement } from "../src/db/settings";
import { call, signedInAs } from "./helpers";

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
    await saveIntegrationKey(env, "akismet", "akismet-round-trip");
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
