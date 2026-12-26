// One integration's page, under /integrations: /integrations/ai/:provider, /integrations/spam-ai,
// /integrations/akismet, /integrations/support/:provider, /integrations/web-analytics,
// /integrations/google-analytics, /integrations/cloudflare-usage and /integrations/newsletter. Owners only.

import { aiProviderPage } from "../components/integration-ai";
import { loadIntegrationPage, notFoundPage, ownersOnly } from "../components/integration-page";
import { akismetPage, spamAiPage } from "../components/integration-spam";
import { cloudflareUsagePage, googleAnalyticsPage, newsletterPage, webAnalyticsPage } from "../components/integration-site";
import { supportPage } from "../components/integration-support";
import { AI_PROVIDERS, supportProvider } from "../components/integrations-types";
import { adminPath, type Screen } from "../router";
import { can } from "../session";

function render(path: string, params: Record<string, string>): HTMLElement {
  if (path.startsWith("/integrations/ai/")) {
    const provider = AI_PROVIDERS.find((item) => item.id === params.provider);
    if (!provider) return notFoundPage("AI model");
    return can("settings") ? loadIntegrationPage(provider.label, (data) => aiProviderPage(provider, data)) : ownersOnly(provider.label);
  }
  if (path.startsWith("/integrations/support/")) {
    const provider = supportProvider(params.provider ?? "");
    if (!provider) return notFoundPage("Support link");
    return can("settings") ? loadIntegrationPage(provider.label, (data) => supportPage(provider.id, data) ?? notFoundPage(provider.label)) : ownersOnly(provider.label);
  }
  if (path.startsWith("/integrations/spam-ai")) return can("settings") ? loadIntegrationPage("AI spam check", spamAiPage) : ownersOnly("AI spam check");
  if (path.startsWith("/integrations/akismet")) return can("settings") ? loadIntegrationPage("Akismet", akismetPage) : ownersOnly("Akismet");
  if (path.startsWith("/integrations/web-analytics")) return can("settings") ? loadIntegrationPage("Cloudflare Web Analytics", webAnalyticsPage) : ownersOnly("Cloudflare Web Analytics");
  if (path.startsWith("/integrations/google-analytics")) return can("settings") ? loadIntegrationPage("Google Analytics", googleAnalyticsPage) : ownersOnly("Google Analytics");
  if (path.startsWith("/integrations/cloudflare-usage")) return can("settings") ? loadIntegrationPage("Cloudflare usage", cloudflareUsagePage) : ownersOnly("Cloudflare usage");
  if (path.startsWith("/integrations/newsletter")) return can("settings") ? loadIntegrationPage("Newsletter signup", newsletterPage) : ownersOnly("Newsletter signup");
  return notFoundPage("Integrations");
}

const screen: Screen = {
  rail: "integrations",
  render: ({ params }) => render(adminPath(), params),
};

export default screen;
