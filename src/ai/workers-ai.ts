// Workers AI, through the AI binding on the owner's own Cloudflare account. No key is needed.

import { PROVIDER_TIMEOUT_MS, ProviderError } from "./http";
import type { ChatRequest, ListedModel, ModelConnection } from "./client";

const MAX_LISTED_MODELS = 100;

export async function workersAiComplete(env: Env, connection: ModelConnection, request: ChatRequest): Promise<string> {
  if (!env.AI) throw new ProviderError("Workers AI is not bound to this Worker.");
  let answer: unknown;
  try {
    const messages = [
      { role: "system", content: request.system },
      { role: "user", content: request.user },
    ];
    answer = await env.AI.run(connection.model, { messages, max_tokens: request.maxTokens }, { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  } catch (error) {
    // The binding's error text can quote the input; only its name is kept.
    throw new ProviderError(`Workers AI did not answer (${error instanceof Error ? error.name : "error"}).`);
  }
  return replyText(answer);
}

/** Older text models answer {response}; newer ones answer in the OpenAI shape. */
function replyText(answer: unknown): string {
  if (typeof answer !== "object" || answer === null) throw new ProviderError("Workers AI's answer had no text.");
  const shaped = answer as { response?: unknown; choices?: { message?: { content?: unknown } }[] };
  const text = typeof shaped.response === "string" ? shaped.response : shaped.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text) throw new ProviderError("Workers AI's answer had no text.");
  return text;
}

export async function workersAiModels(env: Env): Promise<ListedModel[]> {
  if (!env.AI) throw new ProviderError("Workers AI is not bound to this Worker.");
  try {
    const models = await env.AI.models({ task: "Text Generation", per_page: MAX_LISTED_MODELS, hide_experimental: true });
    return models.slice(0, MAX_LISTED_MODELS).map((model) => ({ id: model.name, label: model.name.replace(/^@cf\/[^/]+\//, "") }));
  } catch (error) {
    throw new ProviderError(`Workers AI did not list its models (${error instanceof Error ? error.name : "error"}).`);
  }
}
