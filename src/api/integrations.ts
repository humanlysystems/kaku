// Integrations (owners): AI models, spam protection, the support link, Cloudflare Web Analytics, Cloudflare usage,
// Google Analytics and the newsletter signup. Keys are write-only: a request may set or replace one, and every answer
// says only whether one is stored (hasKey).
//
// Every change here needs a sign-in in the last 10 minutes, as security settings do: these routes
// store keys that cost money and choose where visitors' text is sent. Calls that reach a provider
// (Test connection, the model list, Check key) count against the integrationTest limit per user.

import type { SqlCondition } from "../db/audit";
import type { ApiContext } from "./context";
import { auditFor, requireCapability, requireRecentSignIn } from "./context";
import { AI_PROVIDERS, type AiProvider, type HeldSettings, holdSettings, readSettings, replaceSettingsStatement, type SettingsGroups, SUPPORT_PROVIDERS, type SupportLink, type SupportProvider } from "../db/settings";
import { activeConnection, connectionFor, deleteProviderConfigStatement, holdProviderConfig, readProviderConfig, saveProviderConfigStatement, type StoredProviderConfig } from "../ai/config";
import { completeChat, listProviderModels, type ModelConnection } from "../ai/client";
import { CustomUrlError, validateCustomBaseUrl } from "../ai/custom-url";
import { ProviderError } from "../ai/http";
import { deleteIntegrationKeyStatement, holdIntegrationKey, saveIntegrationKeyStatement } from "../ai/keys";
import { defaultModel, modelLabel } from "../ai/models";
import { MODEL_ID_PATTERN, PROVIDERS } from "../ai/providers";
import { AKISMET_KEY_NAME, akismetVerifyKey, readAkismetKey } from "../checks/akismet";
import { BUTTONDOWN_KEY_NAME, readButtondownKey } from "../forms/buttondown";
import { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_TOKEN_KEY_NAME, CloudflareAccountNotVisible, CloudflareApiError, checkCloudflareAccess, readCloudflareToken } from "../lib/cloudflare-analytics";
import { MEASUREMENT_ID, WEB_ANALYTICS_TOKEN } from "../render/input";
import { sendJob } from "../publisher/ops";
import { settingsChange } from "../publisher/site-changes";
import { badRequest, HttpError, json, notFound, readJson, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, type Body, bool, oneOf, text } from "../http/validate";
import { rateLimit } from "../limiter";
import { publicIntegrationSettings } from "../render/input";

const INTEGRATIONS_BODY_BYTES = 16_000;
const MAX_KEY_CHARS = 500;
/** API keys are printable ASCII without spaces; anything else is a paste mistake. */
const API_KEY_PATTERN = /^[\x21-\x7e]+$/;
/** Enough for any provider to answer "OK", which is all Test connection needs to prove. */
const TEST_MAX_TOKENS = 16;

/** The guard for every integrations change: an owner (settings) with a recent sign-in. */
function requireIntegrationsWrite(context: ApiContext): string {
  const userId = requireCapability(context, "settings").user.id;
  requireRecentSignIn(context);
  return userId;
}

/** Counts one provider call for this user; past the limit the call is refused before it is made. */
async function limitProviderCall(context: ApiContext, userId: string): Promise<void> {
  if (!(await rateLimit(context.env, "integrationTest", [{ user: userId }]))) throw tooMany("Too many checks in the last hour. Wait a while and try again.");
}

/**
 * Saves the integrations group. When the parts visitors see change (the support button, or which
 * services check the comment and contact forms, which the forms name), it also records a site
 * operation so the next site version carries them. Each caller changes one service and keeps the rest,
 * so the save is refused when the group changed since it was read: writing the rest back would undo that.
 * `alongside` holds the key changes that belong to the save, so a refused one leaves every key as it was;
 * `onlyIf` is the stored key a switch relies on.
 */
async function saveIntegrations(context: ApiContext, userId: string, held: HeldSettings<"integrations">, next: SettingsGroups["integrations"], audit: { action: string; target: string }, options: { alongside?: D1PreparedStatement[]; onlyIf?: SqlCondition } = {}): Promise<void> {
  const db = context.env.DB;
  const publicChange = JSON.stringify(publicIntegrationSettings(held.value)) !== JSON.stringify(publicIntegrationSettings(next));
  const recorded = publicChange ? await settingsChange(db, "integrations", next, userId) : { statements: [], jobId: null };
  await db.batch([replaceSettingsStatement(db, "integrations", held.stored, next, userId, options.onlyIf), ...(options.alongside ?? []), ...recorded.statements, auditFor(context, { ...audit, outcome: "done" })]);
  await sendJob(context.env, recorded.jobId);
}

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

async function putSupport(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const support = supportFromBody(asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES)));
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, support }, { action: "support_saved", target: "support" });
  return json({ support });
}

async function deleteSupport(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, support: null }, { action: "support_removed", target: "support" });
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
  const model = text(body, "model", { max: 200, optional: provider === "workers-ai" }) || defaultModel(provider);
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
    model: config?.model || (provider === "workers-ai" ? defaultModel("workers-ai") : ""),
    baseUrl: provider === "custom" ? (config?.baseUrl ?? "") : "",
    inUse: provider === inUseProvider,
  };
}

async function putProvider(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const provider = providerParam(params);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const model = modelField(body, provider);
  const baseUrl = baseUrlField(body, provider);
  const held = await holdSettings(context.env.DB, "integrations");
  const { config: existing, unchanged } = await holdProviderConfig(context.env, provider);
  // A key left out keeps the stored one, so the admin never needs to read a key back to save a model
  // change. Not when the custom server's address changes: the stored key was given for the old
  // server, and keeping it would send it to the new one, so the new server needs its key entered again.
  const keptKey = provider === "custom" && existing && existing.baseUrl !== baseUrl ? "" : (existing?.key ?? "");
  const key = provider === "workers-ai" ? "" : (apiKeyField(body, "key") ?? keptKey);
  if (PROVIDERS[provider].needsKey && !key) throw badRequest("Enter the API key.", { field: "key" });
  const integrations = held.value;
  // The provider in use keeps its mirror in settings current, so the model shown there matches what runs.
  const next = integrations.ai?.provider === provider ? { ...integrations, ai: { provider, model, baseUrl } } : integrations;
  await context.env.DB.batch([
    replaceSettingsStatement(context.env.DB, "integrations", held.stored, next, userId, unchanged),
    await saveProviderConfigStatement(context.env, provider, { key, model, baseUrl }),
    auditFor(context, { action: "ai_provider_saved", target: provider, outcome: "done" }),
  ]);
  return json({ provider: summarizeProvider(provider, { key, model, baseUrl }, integrations.ai?.provider ?? "workers-ai") });
}

async function testProvider(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const provider = providerParam(params);
  const connection = connectionFor(context.env, provider, await readProviderConfig(context.env, provider));
  if (!connection) throw new HttpError(400, "not_set_up", "Save the key and model first.");
  await limitProviderCall(context, session.user.id);
  const started = Date.now();
  try {
    await completeChat(context.env, connection, { system: "Reply with the single word OK.", user: "Are you there?", maxTokens: TEST_MAX_TOKENS });
    const ms = Date.now() - started;
    return json({ ok: true, model: connection.model, ms, message: `Connected. ${modelLabel(connection.provider, connection.model)} answered in ${(ms / 1000).toFixed(1)} seconds.` });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return json({ ok: false, model: connection.model, ms: Date.now() - started, message: `Couldn't connect. ${error.message}` });
  }
}

async function providerModels(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "settings");
  const provider = providerParam(params);
  const config = await readProviderConfig(context.env, provider);
  // Listing does not depend on the model, so a provider saved before its model was chosen can still list them.
  const connection = connectionFor(context.env, provider, config ? { ...config, model: config.model || "listing" } : null);
  if (!connection) throw new HttpError(400, "not_set_up", provider === "custom" ? "Save the server's address first." : "Save the API key first.");
  await limitProviderCall(context, session.user.id);
  try {
    return json({ models: await listProviderModels(context.env, connection) });
  } catch (error) {
    if (error instanceof ProviderError) throw new HttpError(502, "provider_unreachable", error.message);
    throw error;
  }
}

/**
 * The custom server's Check button: lists the models at an address before anything is saved, so the
 * owner picks from what the server has. The stored key goes only to the address it was saved for; any
 * other address gets just the key typed with it.
 */
async function checkCustomServer(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const baseUrl = baseUrlField(body, "custom");
  const typedKey = apiKeyField(body, "key");
  const existing = await readProviderConfig(context.env, "custom");
  const key = typedKey ?? (existing?.baseUrl === baseUrl ? existing.key : "");
  await limitProviderCall(context, userId);
  try {
    const models = (await listProviderModels(context.env, { provider: "custom", model: "listing", baseUrl, key })).filter((model) => MODEL_ID_PATTERN.test(model.id));
    if (!models.length) throw badRequest("The server answered, but it has no models. Add one there, then check again.", { field: "baseUrl" });
    return json({ models });
  } catch (error) {
    if (error instanceof ProviderError) throw badRequest(`Couldn't connect. ${error.message}`, { field: "baseUrl" });
    throw error;
  }
}

async function useProvider(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const provider = oneOf(asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES)), "provider", AI_PROVIDERS);
  const held = await holdSettings(context.env.DB, "integrations");
  const { config, unchanged } = await holdProviderConfig(context.env, provider);
  const connection = connectionFor(context.env, provider, config);
  if (!connection) throw new HttpError(400, "not_set_up", provider === "workers-ai" ? "Workers AI is not bound to this Worker." : "Save the key and model first.");
  const integrations = held.value;
  // Workers AI is the default, stored as no choice at all, so removing every other provider lands there too.
  const ai = provider === "workers-ai" ? null : { provider, model: connection.model, baseUrl: provider === "custom" ? connection.baseUrl : "" };
  await saveIntegrations(context, userId, held, { ...integrations, ai }, { action: "ai_provider_used", target: provider }, { onlyIf: unchanged });
  return json({ ok: true });
}

async function deleteProvider(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const provider = providerParam(params);
  const held = await holdSettings(context.env.DB, "integrations");
  const integrations = held.value;
  let next = integrations.ai?.provider === provider ? { ...integrations, ai: null } : integrations;
  // With no AI model left working, the AI spam check cannot run, so its switches go off as the design says.
  if (!(await activeConnectionAfter(context.env, next))) next = { ...next, aiSpam: { comments: false, messages: false } };
  await saveIntegrations(context, userId, held, next, { action: "ai_provider_removed", target: provider }, { alongside: [deleteProviderConfigStatement(context.env.DB, provider)] });
  return json({ ok: true });
}

async function activeConnectionAfter(env: Env, next: SettingsGroups["integrations"]): Promise<ModelConnection | null> {
  const chosen = next.ai?.provider ?? "workers-ai";
  return connectionFor(env, chosen, await readProviderConfig(env, chosen));
}

// ---------------------------------------------------------------------------------------------------
// Spam protection

async function putSpamAi(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const aiSpam = { comments: bool(body, "comments"), messages: bool(body, "messages") };
  // Held before the model is looked up: removing the one in use changes these settings, which refuses this save.
  const held = await holdSettings(context.env.DB, "integrations");
  if ((aiSpam.comments || aiSpam.messages) && !(await activeConnection(context.env))) {
    throw new HttpError(409, "needs_ai_model", "No AI model is set up, so these are off. Set one up under AI models to use them.");
  }
  const integrations = held.value;
  await saveIntegrations(context, userId, held, { ...integrations, aiSpam }, { action: "spam_ai_saved", target: "aiSpam" });
  return json({ aiSpam });
}

/** What a save does with a service's key: stores the new one with it, or relies on the stored one staying as it is. */
async function keyForSave(env: Env, name: string, newKey: string | null): Promise<{ hasKey: boolean; options: { alongside?: D1PreparedStatement[]; onlyIf?: SqlCondition } }> {
  if (newKey) return { hasKey: true, options: { alongside: [await saveIntegrationKeyStatement(env, name, newKey)] } };
  const stored = await holdIntegrationKey(env, name);
  return { hasKey: Boolean(stored.value), options: { onlyIf: stored.unchanged } };
}

async function putAkismet(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const akismet = { comments: bool(body, "comments"), messages: bool(body, "messages") };
  const newKey = apiKeyField(body, "key");
  const held = await holdSettings(context.env.DB, "integrations");
  const key = await keyForSave(context.env, AKISMET_KEY_NAME, newKey);
  const { hasKey } = key;
  if ((akismet.comments || akismet.messages) && !hasKey) throw badRequest("Enter your Akismet API key.", { field: "key" });
  const integrations = held.value;
  await saveIntegrations(context, userId, held, { ...integrations, akismet }, { action: "akismet_saved", target: "akismet" }, key.options);
  return json({ akismet: { ...akismet, hasKey } });
}

/** Check key on the Akismet page: tries the key in the request, or the stored one. */
async function verifyAkismet(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const key = apiKeyField(body, "key") ?? (await readAkismetKey(context.env));
  if (!key) throw badRequest("Enter your Akismet API key.", { field: "key" });
  await limitProviderCall(context, userId);
  try {
    const valid = await akismetVerifyKey(context.env, key);
    return json({ ok: valid, message: valid ? "Key is valid." : "Akismet did not accept this key." });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return json({ ok: false, message: `Couldn't reach Akismet. ${error.message}` });
  }
}

async function deleteAkismet(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const held = await holdSettings(context.env.DB, "integrations");
  const integrations = held.value;
  await saveIntegrations(context, userId, held, { ...integrations, akismet: { comments: false, messages: false } }, { action: "akismet_removed", target: "akismet" }, { alongside: [deleteIntegrationKeyStatement(context.env.DB, AKISMET_KEY_NAME)] });
  return json({ ok: true });
}

// ---------------------------------------------------------------------------------------------------
// Site: Cloudflare Web Analytics, Google Analytics and the newsletter signup

/** The token from the snippet Cloudflare shows (`data-cf-beacon='{"token": "…"}'`) or the token alone. */
function webAnalyticsToken(body: Body): string {
  const pasted = text(body, "token", { max: 2000, min: 1 });
  const token = /"token"\s*:\s*"([^"]*)"/.exec(pasted)?.[1] ?? pasted;
  if (!WEB_ANALYTICS_TOKEN.test(token)) throw badRequest("Paste the site token from Cloudflare › Web Analytics, or the whole snippet it shows.", { field: "token" });
  return token;
}

async function putWebAnalytics(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const token = webAnalyticsToken(asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES)));
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, webAnalyticsToken: token }, { action: "web_analytics_saved", target: "webAnalytics" });
  return json({ webAnalytics: { token } });
}

async function deleteWebAnalytics(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, webAnalyticsToken: "" }, { action: "web_analytics_removed", target: "webAnalytics" });
  return json({ ok: true });
}

async function putGoogleAnalytics(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const measurementId = text(asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES)), "measurementId", { max: 100, min: 1 }).toUpperCase();
  if (!MEASUREMENT_ID.test(measurementId)) throw badRequest("Enter the measurement ID, such as G-ABC123DEF4.", { field: "measurementId" });
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, googleAnalyticsId: measurementId }, { action: "google_analytics_saved", target: "googleAnalytics" });
  return json({ googleAnalytics: { measurementId } });
}

async function deleteGoogleAnalytics(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, googleAnalyticsId: "" }, { action: "google_analytics_removed", target: "googleAnalytics" });
  return json({ ok: true });
}

/** Saves the Buttondown key (sealed, as the Akismet key is) and whether the signup form shows. */
async function putNewsletter(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const enabled = bool(body, "enabled");
  const newKey = apiKeyField(body, "key");
  const held = await holdSettings(context.env.DB, "integrations");
  const key = await keyForSave(context.env, BUTTONDOWN_KEY_NAME, newKey);
  const { hasKey } = key;
  if (enabled && !hasKey) throw badRequest("Enter your Buttondown API key.", { field: "key" });
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, newsletter: enabled }, { action: "newsletter_saved", target: "newsletter" }, key.options);
  return json({ newsletter: { enabled, hasKey } });
}

async function deleteNewsletter(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const held = await holdSettings(context.env.DB, "integrations");
  const current = held.value;
  await saveIntegrations(context, userId, held, { ...current, newsletter: false }, { action: "newsletter_removed", target: "newsletter" }, { alongside: [deleteIntegrationKeyStatement(context.env.DB, BUTTONDOWN_KEY_NAME)] });
  return json({ ok: true });
}

// ---------------------------------------------------------------------------------------------------
// Cloudflare usage: a read-only API token that lets the dashboard show visits and this month's usage

/**
 * Saves the account ID and, when one is pasted, the token (sealed like every other key). Before
 * saving, Kaku asks Cloudflare with them, so a wrong ID or a token without Account Analytics: Read is
 * refused here rather than showing as an error on the dashboard later.
 */
async function putCloudflareUsage(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const body = asBody(await readJson(context.request, INTEGRATIONS_BODY_BYTES));
  const accountId = text(body, "accountId", { max: 64, min: 1 }).toLowerCase();
  if (!CLOUDFLARE_ACCOUNT_ID.test(accountId)) throw badRequest("Enter the 32-character account ID from the Cloudflare dashboard.", { field: "accountId" });
  const newToken = apiKeyField(body, "token");
  const held = await holdSettings(context.env.DB, "integrations");
  // The stored token is held, not just read, so the save is refused if it changed after this check.
  const stored = newToken ? null : await holdIntegrationKey(context.env, CLOUDFLARE_TOKEN_KEY_NAME);
  const token = newToken ?? stored?.value;
  if (!token) throw badRequest("Paste an API token with Account Analytics: Read.", { field: "token" });
  await limitProviderCall(context, userId);
  try {
    await checkCloudflareAccess(token, accountId);
  } catch (error) {
    if (!(error instanceof CloudflareApiError)) throw error;
    // A token that works but cannot see the account points at the account ID; any other refusal at the pasted token.
    throw badRequest(error.message, { field: newToken && !(error instanceof CloudflareAccountNotVisible) ? "token" : "accountId" });
  }
  const options = newToken ? { alongside: [await saveIntegrationKeyStatement(context.env, CLOUDFLARE_TOKEN_KEY_NAME, newToken)] } : { onlyIf: stored?.unchanged };
  await saveIntegrations(context, userId, held, { ...held.value, cloudflareAccountId: accountId }, { action: "cloudflare_usage_saved", target: "cloudflareUsage" }, options);
  return json({ cloudflareUsage: { accountId, hasKey: true } });
}

async function deleteCloudflareUsage(context: ApiContext): Promise<Response> {
  const userId = requireIntegrationsWrite(context);
  const held = await holdSettings(context.env.DB, "integrations");
  await saveIntegrations(context, userId, held, { ...held.value, cloudflareAccountId: "" }, { action: "cloudflare_usage_removed", target: "cloudflareUsage" }, { alongside: [deleteIntegrationKeyStatement(context.env.DB, CLOUDFLARE_TOKEN_KEY_NAME)] });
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
    // The analytics token and measurement ID are public anyway (every page carries them); the Buttondown key never leaves.
    webAnalytics: { token: integrations.webAnalyticsToken },
    googleAnalytics: { measurementId: integrations.googleAnalyticsId },
    newsletter: { enabled: integrations.newsletter, hasKey: Boolean(await readButtondownKey(context.env)) },
    // The account ID is not secret; the token, like every key, never leaves.
    cloudflareUsage: { accountId: integrations.cloudflareAccountId, hasKey: Boolean(await readCloudflareToken(context.env)) },
  });
}

export function integrationRoutes(router: Router<ApiContext>): void {
  router.get("/integrations", listIntegrations);
  router.post("/integrations/ai/use", useProvider);
  router.put("/integrations/ai/:provider", putProvider);
  router.delete("/integrations/ai/:provider", deleteProvider);
  router.post("/integrations/ai/:provider/test", testProvider);
  router.get("/integrations/ai/:provider/models", providerModels);
  router.post("/integrations/ai/custom/models", checkCustomServer);
  router.put("/integrations/spam-ai", putSpamAi);
  router.put("/integrations/akismet", putAkismet);
  router.delete("/integrations/akismet", deleteAkismet);
  router.post("/integrations/akismet/verify", verifyAkismet);
  router.put("/integrations/support", putSupport);
  router.delete("/integrations/support", deleteSupport);
  router.put("/integrations/web-analytics", putWebAnalytics);
  router.delete("/integrations/web-analytics", deleteWebAnalytics);
  router.put("/integrations/google-analytics", putGoogleAnalytics);
  router.delete("/integrations/google-analytics", deleteGoogleAnalytics);
  router.put("/integrations/newsletter", putNewsletter);
  router.delete("/integrations/newsletter", deleteNewsletter);
  router.put("/integrations/cloudflare-usage", putCloudflareUsage);
  router.delete("/integrations/cloudflare-usage", deleteCloudflareUsage);
}
