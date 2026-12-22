// Each provider's saved settings (key, model and, for the custom server, its address) and the one
// connection in use. A provider's settings are kept sealed together in one integration_keys row, so
// a provider the owner set up but is not using keeps its settings for later, as the mocks promise,
// and its model choice never sits next to the key in the clear.

import { readSettings, type AiProvider } from "../db/settings";
import type { ModelConnection } from "./client";
import { CustomUrlError, validateCustomBaseUrl } from "./custom-url";
import type { SqlCondition } from "../db/audit";
import { deleteIntegrationKeyStatement, holdIntegrationKey, saveIntegrationKeyStatement } from "./keys";
import { defaultModel } from "./models";
import { PROVIDERS } from "./providers";

export interface StoredProviderConfig {
  key: string;
  model: string;
  /** Only the custom server has one; hosted providers use their fixed address. */
  baseUrl: string;
}

export const providerRowName = (provider: AiProvider): string => `ai:${provider}`;

function parseConfig(opened: string | null): StoredProviderConfig | null {
  if (opened === null) return null;
  try {
    const parsed = JSON.parse(opened) as Partial<StoredProviderConfig>;
    return { key: typeof parsed.key === "string" ? parsed.key : "", model: typeof parsed.model === "string" ? parsed.model : "", baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : "" };
  } catch {
    return null;
  }
}

/** A provider's settings, with the SQL condition that they are still the ones read. */
export async function holdProviderConfig(env: Env, provider: AiProvider): Promise<{ config: StoredProviderConfig | null; unchanged: SqlCondition }> {
  const held = await holdIntegrationKey(env, providerRowName(provider));
  return { config: parseConfig(held.value), unchanged: held.unchanged };
}

export const readProviderConfig = async (env: Env, provider: AiProvider): Promise<StoredProviderConfig | null> => (await holdProviderConfig(env, provider)).config;

export const saveProviderConfigStatement = (env: Env, provider: AiProvider, config: StoredProviderConfig): Promise<D1PreparedStatement> => saveIntegrationKeyStatement(env, providerRowName(provider), JSON.stringify(config));

export const deleteProviderConfigStatement = (db: D1Database, provider: AiProvider): D1PreparedStatement => deleteIntegrationKeyStatement(db, providerRowName(provider));

/** The connection a provider's settings make, or null when something it needs is missing. */
export function connectionFor(env: Env, provider: AiProvider, config: StoredProviderConfig | null): ModelConnection | null {
  const info = PROVIDERS[provider];
  if (provider === "workers-ai") return env.AI ? { provider, model: config?.model || defaultModel("workers-ai"), baseUrl: "", key: "" } : null;
  if (!config || !config.model) return null;
  if (info.needsKey && !config.key) return null;
  if (provider !== "custom") return { provider, model: config.model, baseUrl: info.baseUrl ?? "", key: config.key };
  try {
    // Checked again at every use, not only on save, so a row written by an older rule cannot reach a private address.
    return { provider, model: config.model, baseUrl: validateCustomBaseUrl(config.baseUrl), key: config.key };
  } catch (error) {
    if (error instanceof CustomUrlError) return null;
    throw error;
  }
}

/**
 * The provider in use: the one named in Integrations, or Workers AI when none is. Null when that
 * provider is missing its key or model, which is what "no AI model works" means everywhere.
 */
export async function activeConnection(env: Env): Promise<ModelConnection | null> {
  const chosen = (await readSettings(env.DB, "integrations")).ai?.provider ?? "workers-ai";
  return connectionFor(env, chosen, await readProviderConfig(env, chosen));
}
