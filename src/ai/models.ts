// The models Kaku offers for each AI provider before (and beside) the provider's own list, and the
// one it starts with. Plain data with no imports, because the Worker and the admin both read it.
//
// Every id was read on the provider's own models page on 2026-12-22. Providers retire models, so the
// admin also lists whatever a saved key can use, and a newer model is a one-line change here.

export interface ModelChoice {
  id: string;
  label: string;
}

/** The first model of each list is the default: small and low-cost, which is enough for spam checks and translation. */
export const MODEL_CHOICES = {
  "workers-ai": [{ id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B" }],
  claude: [
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
  ],
  openai: [
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  ],
  grok: [
    { id: "grok-4.3", label: "Grok 4.3" },
    { id: "grok-4.5", label: "Grok 4.5" },
    { id: "grok-4.6", label: "Grok 4.6" },
    { id: "grok-4.7", label: "Grok 4.7" },
  ],
  gemini: [
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite" },
    { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
    { id: "gemini-4-carbon", label: "Gemini Carbon" },
  ],
  "ollama-cloud": [
    { id: "gemma4:31b", label: "Gemma 4 31B" },
    { id: "glm-5.3-flash", label: "GLM 5.3 Flash" },
    { id: "glm-5.3", label: "GLM 5.3" },
    { id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro" },
  ],
  /** The owner's own server: only the server knows its models, so they are read from it. */
  custom: [],
} as const satisfies Record<string, readonly ModelChoice[]>;

export const modelChoices = (provider: keyof typeof MODEL_CHOICES): readonly ModelChoice[] => MODEL_CHOICES[provider];

export const defaultModel = (provider: keyof typeof MODEL_CHOICES): string => modelChoices(provider)[0]?.id ?? "";

/** The model's name as people know it, or its id when Kaku does not list it. */
export const modelLabel = (provider: keyof typeof MODEL_CHOICES, id: string): string => modelChoices(provider).find((model) => model.id === id)?.label ?? id;
