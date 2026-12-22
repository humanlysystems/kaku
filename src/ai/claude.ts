// Claude, through the Anthropic Messages API with the owner's key.

import { fetchJson, ProviderError } from "./http";
import { modelLabel } from "./models";
import { PROVIDERS } from "./providers";
import type { ChatRequest, ListedModel, ModelConnection } from "./client";

const ANTHROPIC_VERSION = "2023-06-01";
const MAX_LISTED_MODELS = 100;

const headers = (key: string): Record<string, string> => ({ "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" });

const apiBase = (): string => PROVIDERS.claude.baseUrl ?? "";

export async function anthropicComplete(connection: ModelConnection, request: ChatRequest): Promise<string> {
  const body = { model: connection.model, max_tokens: request.maxTokens, system: request.system, messages: [{ role: "user", content: request.user }] };
  const answer = (await fetchJson(`${apiBase()}/messages`, { method: "POST", headers: headers(connection.key), body: JSON.stringify(body) })) as { content?: unknown };
  if (!Array.isArray(answer.content)) throw new ProviderError("Claude's answer had no text.");
  const text = answer.content
    .filter((block): block is { type: "text"; text: string } => typeof block === "object" && block !== null && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
  if (!text) throw new ProviderError("Claude's answer had no text.");
  return text;
}

export async function anthropicModels(connection: ModelConnection): Promise<ListedModel[]> {
  const answer = (await fetchJson(`${apiBase()}/models?limit=${MAX_LISTED_MODELS}`, { method: "GET", headers: headers(connection.key) })) as { data?: unknown };
  if (!Array.isArray(answer.data)) throw new ProviderError("Claude did not list any models.");
  return answer.data
    .filter((model): model is { id: string; display_name?: unknown } => typeof model === "object" && model !== null && typeof model.id === "string")
    .slice(0, MAX_LISTED_MODELS)
    .map((model) => ({ id: model.id, label: typeof model.display_name === "string" ? model.display_name.slice(0, 100) : modelLabel("claude", model.id) }));
}
