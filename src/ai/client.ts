// One chat call and one model listing for every provider. Callers pass a fixed system prompt and the
// user turn; each protocol module turns that into its own request shape.

import type { AiProvider } from "../db/settings";
import { ProviderError } from "./http";
import { PROVIDERS } from "./providers";
import { anthropicComplete, anthropicModels } from "./claude";
import { openAiCompatibleComplete, openAiCompatibleModels } from "./openai-compatible";
import { workersAiComplete, workersAiModels } from "./workers-ai";

export interface ChatRequest {
  system: string;
  user: string;
  /** Room for the reply, including any reasoning the model does first. */
  maxTokens: number;
}

/** Everything needed to call one provider. The key never leaves the Worker except to that provider's own API. */
export interface ModelConnection {
  provider: AiProvider;
  model: string;
  /** The API base: fixed for hosted providers, the owner's address for the custom server, empty for Workers AI. */
  baseUrl: string;
  key: string;
}

export interface ListedModel {
  id: string;
  label: string;
}

/** The longest reply Kaku keeps; any sane answer to its prompts is far shorter. */
export const MAX_REPLY_CHARS = 60_000;

export async function completeChat(env: Env, connection: ModelConnection, request: ChatRequest): Promise<string> {
  const protocol = PROVIDERS[connection.provider].protocol;
  const reply =
    protocol === "workers-ai" ? await workersAiComplete(env, connection, request) : protocol === "anthropic" ? await anthropicComplete(connection, request) : await openAiCompatibleComplete(connection, request);
  if (reply.length > MAX_REPLY_CHARS) throw new ProviderError("The model's reply was too long.");
  return reply.trim();
}

export async function listProviderModels(env: Env, connection: ModelConnection): Promise<ListedModel[]> {
  const protocol = PROVIDERS[connection.provider].protocol;
  if (protocol === "workers-ai") return workersAiModels(env);
  if (protocol === "anthropic") return anthropicModels(connection);
  return openAiCompatibleModels(connection);
}
