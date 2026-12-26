// What GET /integrations returns (src/api/integrations.ts), and the fixed facts about each
// integration that the cards and pages show: names, hints, where each support provider works.

import type { MarkName } from "./integration-marks";

export type AiProviderId = "workers-ai" | "claude" | "openai" | "grok" | "gemini" | "ollama-cloud" | "custom";
export type SupportProviderId = "buymeacoffee" | "kofi" | "paypal" | "stripe" | "razorpay";
export type SupportPlacement = "end-of-post" | "block-only";

export interface ProviderSummary {
  id: AiProviderId;
  label: string;
  hasKey: boolean;
  model: string;
  baseUrl: string;
  inUse?: boolean;
}

export interface SupportSettings {
  provider: SupportProviderId;
  username: string;
  url: string;
  buttonText: string;
  placement: SupportPlacement;
  enabled: boolean;
}

export interface IntegrationsData {
  /** The model in use, or null when none works; the AI spam check then needs a model. */
  ai: { provider: AiProviderId; model: string; baseUrl: string; hasKey: boolean; inUse: boolean } | null;
  providers: ProviderSummary[];
  aiSpam: { comments: boolean; messages: boolean };
  akismet: { comments: boolean; messages: boolean; hasKey: boolean };
  support: SupportSettings | null;
  /** The Cloudflare Web Analytics site token; empty when off. It is public, as every page carries it. */
  webAnalytics: { token: string };
  /** The Google Analytics measurement ID; empty when off. */
  googleAnalytics: { measurementId: string };
  /** Whether the signup form shows, and whether a Buttondown key is stored (the key itself never comes back). */
  newsletter: { enabled: boolean; hasKey: boolean };
  /** The read-only token the dashboard uses for visits and this month's usage; the token itself never comes back. */
  cloudflareUsage: { accountId: string; hasKey: boolean };
}

export interface AiProviderInfo {
  id: Exclude<AiProviderId, "workers-ai">;
  label: string;
  mark: MarkName;
  /** The card's line on the Integrations list. */
  description: string;
  /** Who receives the text, for the privacy line under Use. */
  company: string;
  /** Where to make a key, for the API key hint. */
  keyHint: string;
  /** The Model hint once models can be listed. */
  modelHint: string;
  /** The Model hint once a key is saved, when the menu comes from the account. */
  savedModelHint?: string;
  /** An extra line under the Connection card, if the mockup has one. */
  note?: string;
}

const LISTED_MODELS = "Once your key is saved, the menu also lists every other model it can use";

/** The AI providers in the order of the AI models section; Workers AI is the built-in default. */
export const AI_PROVIDERS: AiProviderInfo[] = [
  { id: "claude", label: "Claude", mark: "claude", description: "Anthropic’s models, with your API key.", company: "Anthropic", keyHint: "Create one at console.anthropic.com", modelHint: "Haiku is quick and low-cost, and enough for spam checks" },
  { id: "openai", label: "OpenAI (ChatGPT)", mark: "openai", description: "OpenAI’s models, with your API key.", company: "OpenAI", keyHint: "Create one at platform.openai.com", modelHint: LISTED_MODELS },
  {
    id: "ollama-cloud",
    label: "Ollama Cloud",
    mark: "ollama",
    description: "Ollama’s hosted cloud models, with your API key.",
    company: "Ollama",
    keyHint: "Create one at ollama.com under Settings › Keys",
    modelHint: LISTED_MODELS,
    savedModelHint: "Listed from the cloud models your account can use",
    note: "This is Ollama’s hosted cloud. To use Ollama on your own machine, add it as a Custom model server.",
  },
  { id: "grok", label: "Grok", mark: "grok", description: "xAI’s models, with your API key.", company: "xAI", keyHint: "Create one at console.x.ai", modelHint: LISTED_MODELS },
  { id: "gemini", label: "Gemini", mark: "gemini", description: "Google’s models, with your API key.", company: "Google", keyHint: "Create one at aistudio.google.com", modelHint: LISTED_MODELS },
  { id: "custom", label: "Custom model server", mark: "custom", description: "Your own server, such as Ollama on your machine: its address and model.", company: "this server", keyHint: "", modelHint: "Check the address first; the models come from your server" },
];

export const providerLabel = (id: AiProviderId): string => (id === "workers-ai" ? "Workers AI" : (AI_PROVIDERS.find((provider) => provider.id === id)?.label ?? id));

export interface Region {
  short: string;
  whoPays: string;
  whoGetsPaid: string;
  currencies: string;
  checkUrl: string;
}

export interface SupportProviderInfo {
  id: SupportProviderId;
  label: string;
  mark: MarkName;
  description: string;
  region: Region;
  /** Where a page name turns into an address; null for providers that take a pasted link. */
  pageBase: string | null;
  /** The text the button starts with. */
  defaultButtonText: string;
  /** The hosts a pasted link may use, for the hint. */
  linkHost?: string;
}

export const SUPPORT_PROVIDERS: SupportProviderInfo[] = [
  {
    id: "buymeacoffee",
    label: "Buy Me a Coffee",
    mark: "bmc",
    description: "Adds a Support button block to the editor that opens your page.",
    region: { short: "Worldwide", whoPays: "Anyone with a card, from almost any country.", whoGetsPaid: "Creators in the countries Buy Me a Coffee pays out to.", currencies: "Your page’s currency.", checkUrl: "https://buymeacoffee.com" },
    pageBase: "buymeacoffee.com/",
    defaultButtonText: "Buy me a coffee",
  },
  {
    id: "kofi",
    label: "Ko-fi",
    mark: "kofi",
    description: "The same Support button, pointing at your Ko-fi page.",
    region: { short: "Worldwide", whoPays: "Anyone with a card or a PayPal account.", whoGetsPaid: "Your linked PayPal or Stripe account, so wherever those work.", currencies: "Your page’s currency.", checkUrl: "https://ko-fi.com" },
    pageBase: "ko-fi.com/",
    defaultButtonText: "Support me on Ko-fi",
  },
  {
    id: "paypal",
    label: "PayPal.me",
    mark: "paypal",
    description: "A Support button that opens your PayPal.me link.",
    region: { short: "200+ countries", whoPays: "PayPal users and cards in 200+ countries and regions.", whoGetsPaid: "Your PayPal account. PayPal.me links aren’t offered in every country.", currencies: "25 currencies.", checkUrl: "https://www.paypal.com/webapps/mpp/country-worldwide" },
    pageBase: "paypal.me/",
    defaultButtonText: "Support me",
  },
  {
    id: "stripe",
    label: "Stripe Payment Links",
    mark: "stripe",
    description: "Paste a Payment Link; Stripe runs the checkout page.",
    region: { short: "46 countries", whoPays: "Customers worldwide, by card and local payment methods.", whoGetsPaid: "Businesses in Stripe’s 46 supported countries.", currencies: "135+ currencies.", checkUrl: "https://stripe.com/global" },
    pageBase: null,
    defaultButtonText: "Support",
    linkHost: "buy.stripe.com",
  },
  {
    id: "razorpay",
    label: "Razorpay Payment Pages",
    mark: "razorpay",
    description: "Paste a Payment Page link; Razorpay takes the payment.",
    region: { short: "India", whoPays: "Buyers in India: UPI, cards, netbanking and wallets. International cards if you turn them on.", whoGetsPaid: "Businesses registered in India.", currencies: "Indian rupees, plus others for international cards.", checkUrl: "https://razorpay.com" },
    pageBase: null,
    defaultButtonText: "Support",
    linkHost: "pages.razorpay.com",
  },
];

export const supportProvider = (id: string): SupportProviderInfo | undefined => SUPPORT_PROVIDERS.find((provider) => provider.id === id);
