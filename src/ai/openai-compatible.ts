// OpenAI, Grok (xAI), Gemini, Ollama Cloud and the owner's custom server all accept the OpenAI chat
// completions request, so one client serves them, each with its own base address.

import { fetchJson, ProviderError } from "./http";
import type { ChatRequest, ListedModel, ModelConnection } from "./client";

const MAX_LISTED_MODELS = 200;

function headers(key: string): Record<string, string> {
  const result: Record<string, string> = { "content-type": "application/json" };
  // The custom server's key is optional; a server without one gets no Authorization header at all.
  if (key) result.authorization = `Bearer ${key}`;
  return result;
}

export async function openAiCompatibleComplete(connection: ModelConnection, request: ChatRequest): Promise<string> {
  // OpenAI's current models take max_completion_tokens and refuse max_tokens; the others take max_tokens.
  const limit = connection.provider === "openai" ? { max_completion_tokens: request.maxTokens } : { max_tokens: request.maxTokens };
  const body = {
    model: connection.model,
    messages: [
      { role: "system", content: request.system },
      { role: "user", content: request.user },
    ],
    ...limit,
  };
  const answer = (await fetchJson(`${connection.baseUrl}/chat/completions`, { method: "POST", headers: headers(connection.key), body: JSON.stringify(body) })) as { choices?: { message?: { content?: unknown } }[] };
  const content = answer.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content) throw new ProviderError("The model's answer had no text.");
  return content;
}

export async function openAiCompatibleModels(connection: ModelConnection): Promise<ListedModel[]> {
  const answer = (await fetchJson(`${connection.baseUrl}/models`, { method: "GET", headers: headers(connection.key) })) as { data?: unknown };
  if (!Array.isArray(answer.data)) throw new ProviderError("The server did not list any models.");
  return answer.data
    .filter((model): model is { id: string } => typeof model === "object" && model !== null && typeof model.id === "string" && model.id.length <= 200)
    .slice(0, MAX_LISTED_MODELS)
    .map((model) => ({ id: stripGeminiPrefix(model.id), label: stripGeminiPrefix(model.id) }));
}

/** Gemini lists its models as "models/<id>" but takes the bare id in a chat request. */
const stripGeminiPrefix = (id: string): string => id.replace(/^models\//, "");
