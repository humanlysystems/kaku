// The AI providers Kaku can use, one at a time (docs/design.md, "Limits, AI and comments"). Each
// is reached the same way: Workers AI through the AI binding, Claude through the Anthropic Messages
// API, and every other provider through its OpenAI-compatible chat completions endpoint.

import type { AiProvider } from "../db/settings";

export type ProviderProtocol = "workers-ai" | "anthropic" | "openai-compatible";

export interface ProviderInfo {
  id: AiProvider;
  label: string;
  protocol: ProviderProtocol;
  /** Fixed API base for hosted providers; null for Workers AI and for the custom server, whose owner gives it. */
  baseUrl: string | null;
  needsKey: boolean;
  /** The company that receives the text, as the privacy policy names it; null for the custom server, whose operator Kaku cannot know. */
  company: string | null;
}

export const PROVIDERS: Record<AiProvider, ProviderInfo> = {
  "workers-ai": { id: "workers-ai", company: "Cloudflare", label: "Workers AI", protocol: "workers-ai", baseUrl: null, needsKey: false },
  claude: { id: "claude", company: "Anthropic", label: "Claude", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", needsKey: true },
  openai: { id: "openai", company: "OpenAI", label: "OpenAI (ChatGPT)", protocol: "openai-compatible", baseUrl: "https://api.openai.com/v1", needsKey: true },
  grok: { id: "grok", company: "xAI", label: "Grok", protocol: "openai-compatible", baseUrl: "https://api.x.ai/v1", needsKey: true },
  gemini: { id: "gemini", company: "Google", label: "Gemini", protocol: "openai-compatible", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", needsKey: true },
  "ollama-cloud": { id: "ollama-cloud", company: "Ollama", label: "Ollama Cloud", protocol: "openai-compatible", baseUrl: "https://ollama.com/v1", needsKey: true },
  custom: { id: "custom", company: null, label: "Custom model server", protocol: "openai-compatible", baseUrl: null, needsKey: false },
};

/**
 * "The site’s AI model, run by OpenAI," for text visitors read, so they know who receives what they
 * write. Just "The site’s AI model" for a custom server, and for site versions that do not say.
 */
export function aiModelPhrase(provider: AiProvider | undefined): string {
  const company = provider && PROVIDERS[provider].company;
  return company ? `The site’s AI model, run by ${company},` : "The site’s AI model";
}

/** Model names as providers spell them: letters, digits and the separators their ids use. */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:/+-]{0,199}$/;
