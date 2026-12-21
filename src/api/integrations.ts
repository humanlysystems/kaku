// Integrations (owners): AI models, spam protection and the support link. Keys are write-only: a
// request may set or replace one, and every answer says only whether one is stored (hasKey).

import type { ApiContext } from "./context";
import { auditFor, requireCapability } from "./context";
import { AI_PROVIDERS, type AiProvider, readSettings, type SettingsGroups, SUPPORT_PROVIDERS, type SupportLink, type SupportProvider, writeSettingsStatement } from "../db/settings";
import { activeConnection, connectionFor, deleteProviderConfig, readProviderConfig, saveProviderConfig, type StoredProviderConfig } from "../ai/config";
import { completeChat, listProviderModels, type ModelConnection } from "../ai/client";
import { CustomUrlError, validateCustomBaseUrl } from "../ai/custom-url";
import { ProviderError } from "../ai/http";
import { deleteIntegrationKey, saveIntegrationKey } from "../ai/keys";
import { CLAUDE_MODEL_LABELS, DEFAULT_MODELS, MODEL_ID_PATTERN, PROVIDERS } from "../ai/providers";
import { AKISMET_KEY_NAME, akismetVerifyKey, readAkismetKey } from "../checks/akismet";
import { sendJob } from "../publisher/ops";
import { settingsChange } from "../publisher/site-changes";
import { badRequest, HttpError, json, notFound, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, type Body, bool, oneOf, text } from "../http/validate";

const INTEGRATIONS_BODY_BYTES = 16_000;
const MAX_KEY_CHARS = 500;
/** API keys are printable ASCII without spaces; anything else is a paste mistake. */
const API_KEY_PATTERN = /^[\x21-\x7e]+$/;

// ---------------------------------------------------------------------------------------------------
// Support link

export { SUPPORT_PROVIDERS, type SupportProvider } from "../db/settings";
/** The support link as Integrations › Manage saves it; the stored shape is SupportLink in src/db/settings.ts. */
export type SupportSettings = SupportLink;

const SUPPORT_PLACEMENTS = ["end-of-post", "block-only"] as const;
const SUPPORT_BUTTON_TEXT_MAX = 30;
const SUPPORT_USERNAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SUPPORT_LINK_MAX = 300;
/** Where a username becomes a page address. */
const SUPPORT_PAGE_BASES: Partial<Record<SupportProvider, string>> = { buymeacoffee: "https://buymeacoffee.com/", kofi: "https://ko-fi.com/", paypal: "https://paypal.me/" };
/** The only hosts a pasted payment link may point at. */
const SUPPORT_LINK_HOSTS: Partial<Record<SupportProvider, readonly string[]>> = { stripe: ["buy.stripe.com"], razorpay: ["pages.razorpay.com", "rzp.io"] };
const DEFAULT_BUTTON_TEXT: Record<SupportProvider, string> = { buymeacoffee: "Buy me a coffee", kofi: "Support me on Ko-fi", paypal: "Support me", stripe: "Support", razorpay: "Support" };

/** Reads the stored support link, filling fields an older save did not have. */
function storedSupport(stored: SettingsGroups["integrations"]["support"]): SupportSettings | null {
  if (!stored) return null;
  const partial = stored as Partial<SupportSettings> & { provider: SupportProvider; url: string };
  return {
    provider: partial.provider,
    username: partial.username ?? "",
    url: partial.url,
    buttonText: partial.buttonText ?? DEFAULT_BUTTON_TEXT[partial.provider],
    placement: partial.placement ?? "end-of-post",
    enabled: partial.enabled ?? true,
  };
}

function supportLink(body: Body, provider: SupportProvider): { username: string; url: string } {
  const pageBase = SUPPORT_PAGE_BASES[provider];
  if (pageBase) {
    const username = text(body, "username", { max: 64, min: 1 }).replace(/^@/, "");
    if (!SUPPORT_USERNAME.test(username)) throw badRequest("Enter the name from your page's address only, such as yourname.", { field: "username" });
    return { username, url: `${pageBase}${username}` };
  }
  const raw = text(body, "url", { max: SUPPORT_LINK_MAX, min: 1 });
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest("Paste the full link, starting with https://.", { field: "url" });
  }
  const hosts = SUPPORT_LINK_HOSTS[provider] ?? [];
  if (url.protocol !== "https:" || url.username || url.password || !hosts.includes(url.hostname) || url.pathname.length < 2) {
    throw badRequest(`Paste a link that starts with https://${hosts[0] ?? ""}/.`, { field: "url" });
  }
  return { username: "", url: url.href };
}

function supportFromBody(body: Body): SupportSettings {
  const provider = oneOf(body, "provider", SUPPORT_PROVIDERS);
  return {
    provider,
    ...supportLink(body, provider),
    buttonText: text(body, "buttonText", { max: SUPPORT_BUTTON_TEXT_MAX, min: 1 }),
    placement: oneOf(body, "placement", SUPPORT_PLACEMENTS),
    enabled: bool(body, "enabled"),
  };
}

/**
 * Saves the integrations group and, because the support link shows on the public site, records a
 * site operation so the next site version carries it.
 */
async function saveSupportChange(context: ApiContext, next: SettingsGroups["integrations"], action: string): Promise<void> {
  const userId = requireCapability(context, "settings").user.id;
  const db = context.env.DB;
  const recorded = await settingsChange(db, "integrations", next, userId);
  await db.batch([writeSettingsStatement(db, "integrations", next, userId), ...recorded.statements, auditFor(context, { action, target: "support", outcome: "done" })]);
  await sendJob(context.env, recorded.jobId);
}

async function putSupport(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const support = supportFromBody(asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES)));
  const current = await readSettings(context.env.DB, "integrations");
  await saveSupportChange(context, { ...current, support }, "support_saved");
  return json({ support });
}

async function deleteSupport(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const current = await readSettings(context.env.DB, "integrations");
  await saveSupportChange(context, { ...current, support: null }, "support_removed");
  return json({ ok: true });
}

// ---------------------------------------------------------------------------------------------------
// AI models

function providerParam(params: Record<string, string>): AiProvider {
  const provider = params.provider ?? "";
  if (!(AI_PROVIDERS as readonly string[]).includes(provider)) throw notFound("No such AI provider.");
  return provider as AiProvider;
}

function apiKeyField(body: Body, field: string): string | null {
  if (body[field] === undefined || body[field] === null || body[field] === "") return null;
  const key = text(body, field, { max: MAX_KEY_CHARS, min: 1 });
  if (!API_KEY_PATTERN.test(key)) throw badRequest("The key has spaces or characters keys never have. Copy it again.", { field });
  return key;
}

function modelField(body: Body, provider: AiProvider): string {
  const model = text(body, "model", { max: 200, optional: provider === "workers-ai" }) || DEFAULT_MODELS[provider];
  if (!MODEL_ID_PATTERN.test(model)) throw badRequest("Enter the model name exactly as the provider lists it.", { field: "model" });
  return model;
}

function baseUrlField(body: Body, provider: AiProvider): string {
  if (provider !== "custom") return "";
  try {
    return validateCustomBaseUrl(text(body, "baseUrl", { max: 500, min: 1 }));
  } catch (error) {
    if (error instanceof CustomUrlError) throw badRequest(error.message, { field: "baseUrl" });
    throw error;
  }
}

const modelLabel = (connection: ModelConnection): string => (connection.provider === "claude" ? (CLAUDE_MODEL_LABELS[connection.model] ?? connection.model) : connection.model);

interface ProviderSummary {
  id: AiProvider;
  label: string;
  hasKey: boolean;
  model: string;
  baseUrl: string;
  inUse: boolean;
}

function summarizeProvider(provider: AiProvider, config: StoredProviderConfig | null, inUseProvider: AiProvider | null): ProviderSummary {
  return {
    id: provider,
    label: PROVIDERS[provider].label,
    hasKey: Boolean(config?.key),
    model: config?.model || (provider === "workers-ai" ? DEFAULT_MODELS["workers-ai"] : ""),
    baseUrl: provider === "custom" ? (config?.baseUrl ?? "") : "",
    inUse: provider === inUseProvider,
  };
}

async function putProvider(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const provider = providerParam(params);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const model = modelField(body, provider);
  const baseUrl = baseUrlField(body, provider);
  const existing = await readProviderConfig(context.env, provider);
  // A key left out keeps the stored one, so the admin never needs to read a key back to save a model change.
  const key = provider === "workers-ai" ? "" : (apiKeyField(body, "key") ?? existing?.key ?? "");
  if (PROVIDERS[provider].needsKey && !key) throw badRequest("Enter the API key.", { field: "key" });
  await saveProviderConfig(context.env, provider, { key, model, baseUrl });
  const integrations = await readSettings(context.env.DB, "integrations");
  const statements = [auditFor(context, { action: "ai_provider_saved", target: provider, outcome: "done" })];
  // The provider in use keeps its mirror in settings current, so the model shown there matches what runs.
  if (integrations.ai?.provider === provider) statements.push(writeSettingsStatement(context.env.DB, "integrations", { ...integrations, ai: { provider, model, baseUrl } }, session.user.id));
  await context.env.DB.batch(statements);
  return json({ provider: summarizeProvider(provider, { key, model, baseUrl }, integrations.ai?.provider ?? "workers-ai") });
}

async function testProvider(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const provider = providerParam(params);
  const connection = connectionFor(context.env, provider, await readProviderConfig(context.env, provider));
  if (!connection) throw new HttpError(400, "not_set_up", "Save the key and model first.");
  const started = Date.now();
  try {
    await completeChat(context.env, connection, { system: "Reply with the single word OK.", user: "Are you there?", maxTokens: 1024 });
    const ms = Date.now() - started;
    return json({ ok: true, model: connection.model, ms, message: `Connected. ${modelLabel(connection)} answered in ${(ms / 1000).toFixed(1)} seconds.` });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return json({ ok: false, model: connection.model, ms: Date.now() - started, message: `Couldn't connect. ${error.message}` });
  }
}

async function providerModels(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "settings");
  const provider = providerParam(params);
  const config = await readProviderConfig(context.env, provider);
  // Listing does not depend on the model, so a provider saved before its model was chosen can still list them.
  const connection = connectionFor(context.env, provider, config ? { ...config, model: config.model || "listing" } : null);
  if (!connection) throw new HttpError(400, "not_set_up", provider === "custom" ? "Save the server's address first." : "Save the API key first.");
  try {
    return json({ models: await listProviderModels(context.env, connection) });
  } catch (error) {
    if (error instanceof ProviderError) throw new HttpError(502, "provider_unreachable", error.message);
    throw error;
  }
}

async function useProvider(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "settings");
  const provider = oneOf(asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES)), "provider", AI_PROVIDERS);
  const config = await readProviderConfig(context.env, provider);
  const connection = connectionFor(context.env, provider, config);
  if (!connection) throw new HttpError(400, "not_set_up", provider === "workers-ai" ? "Workers AI is not bound to this Worker." : "Save the key and model first.");
  const integrations = await readSettings(context.env.DB, "integrations");
  // Workers AI is the default, stored as no choice at all, so removing every other provider lands there too.
  const ai = provider === "workers-ai" ? null : { provider, model: connection.model, baseUrl: provider === "custom" ? connection.baseUrl : "" };
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, "integrations", { ...integrations, ai }, session.user.id),
    auditFor(context, { action: "ai_provider_used", target: provider, outcome: "done" }),
  ]);
  return json({ ok: true });
}

async function deleteProvider(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const provider = providerParam(params);
  await deleteProviderConfig(context.env.DB, provider);
  const integrations = await readSettings(context.env.DB, "integrations");
  let next = integrations.ai?.provider === provider ? { ...integrations, ai: null } : integrations;
  // With no AI model left working, the AI spam check cannot run, so its switches go off as the design says.
  if (!(await activeConnectionAfter(context.env, next))) next = { ...next, aiSpam: { comments: false, messages: false } };
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, "integrations", next, session.user.id),
    auditFor(context, { action: "ai_provider_removed", target: provider, outcome: "done" }),
  ]);
  return json({ ok: true });
}

async function activeConnectionAfter(env: Env, next: SettingsGroups["integrations"]): Promise<ModelConnection | null> {
  const chosen = next.ai?.provider ?? "workers-ai";
  return connectionFor(env, chosen, await readProviderConfig(env, chosen));
}

// ---------------------------------------------------------------------------------------------------
// Spam protection

async function putSpamAi(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "settings");
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const aiSpam = { comments: bool(body, "comments"), messages: bool(body, "messages") };
  if ((aiSpam.comments || aiSpam.messages) && !(await activeConnection(context.env))) {
    throw new HttpError(409, "needs_ai_model", "No AI model is set up, so these are off. Set one up under AI models to use them.");
  }
  const integrations = await readSettings(context.env.DB, "integrations");
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, "integrations", { ...integrations, aiSpam }, session.user.id),
    auditFor(context, { action: "spam_ai_saved", target: "aiSpam", outcome: "done" }),
  ]);
  return json({ aiSpam });
}

async function putAkismet(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "settings");
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const akismet = { comments: bool(body, "comments"), messages: bool(body, "messages") };
  const newKey = apiKeyField(body, "key");
  if (newKey) await saveIntegrationKey(context.env, AKISMET_KEY_NAME, newKey);
  const hasKey = Boolean(newKey) || Boolean(await readAkismetKey(context.env));
  if ((akismet.comments || akismet.messages) && !hasKey) throw badRequest("Enter your Akismet API key.", { field: "key" });
  const integrations = await readSettings(context.env.DB, "integrations");
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, "integrations", { ...integrations, akismet }, session.user.id),
    auditFor(context, { action: "akismet_saved", target: "akismet", outcome: "done" }),
  ]);
  return json({ akismet: { ...akismet, hasKey } });
}

/** Check key on the Akismet page: tries the key in the request, or the stored one. */
async function verifyAkismet(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const key = apiKeyField(body, "key") ?? (await readAkismetKey(context.env));
  if (!key) throw badRequest("Enter your Akismet API key.", { field: "key" });
  try {
    const valid = await akismetVerifyKey(context.env, key);
    return json({ ok: valid, message: valid ? "Key is valid." : "Akismet did not accept this key." });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return json({ ok: false, message: `Couldn't reach Akismet. ${error.message}` });
  }
}

async function deleteAkismet(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "settings");
  await deleteIntegrationKey(context.env.DB, AKISMET_KEY_NAME);
  const integrations = await readSettings(context.env.DB, "integrations");
  await context.env.DB.batch([
    writeSettingsStatement(context.env.DB, "integrations", { ...integrations, akismet: { comments: false, messages: false } }, session.user.id),
    auditFor(context, { action: "akismet_removed", target: "akismet", outcome: "done" }),
  ]);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------------------------------
// Overview

async function listIntegrations(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const integrations = await readSettings(context.env.DB, "integrations");
  const configs = await Promise.all(AI_PROVIDERS.map(async (provider) => [provider, await readProviderConfig(context.env, provider)] as const));
  const configByProvider = new Map<AiProvider, StoredProviderConfig | null>(configs);
  const active = await activeConnection(context.env);
  const providers = AI_PROVIDERS.map((provider) => summarizeProvider(provider, configByProvider.get(provider) ?? null, active?.provider ?? null));
  const activeSummary = active ? providers.find((provider) => provider.id === active.provider) : undefined;
  return json({
    // Null when no AI model works: the admin then shows Needs an AI model and keeps the AI spam switches off.
    ai: activeSummary ? { provider: activeSummary.id, model: active?.model ?? activeSummary.model, baseUrl: activeSummary.baseUrl, hasKey: activeSummary.hasKey, inUse: true } : null,
    providers,
    aiSpam: integrations.aiSpam,
    akismet: { ...integrations.akismet, hasKey: Boolean(await readAkismetKey(context.env)) },
    support: storedSupport(integrations.support),
  });
}

export function integrationRoutes(router: Router<ApiContext>): void {
  router.get("/integrations", listIntegrations);
  router.post("/integrations/ai/use", useProvider);
  router.put("/integrations/ai/:provider", putProvider);
  router.delete("/integrations/ai/:provider", deleteProvider);
  router.post("/integrations/ai/:provider/test", testProvider);
  router.get("/integrations/ai/:provider/models", providerModels);
  router.put("/integrations/spam-ai", putSpamAi);
  router.put("/integrations/akismet", putAkismet);
  router.delete("/integrations/akismet", deleteAkismet);
  router.post("/integrations/akismet/verify", verifyAkismet);
  router.put("/integrations/support", putSupport);
  router.delete("/integrations/support", deleteSupport);
}
