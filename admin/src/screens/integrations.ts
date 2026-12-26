// Integrations at /integrations (Integrations and IntegrationsNoModel mockups), for owners: support
// links, the Site group (Cloudflare Web Analytics, Newsletter signup), Import (IntegrationsImport
// mockup), spam protection and AI models as cards, each with its state and a Set up or Manage link. Payments on the site itself are out of
// scope (docs/design.md).

import { api } from "../api";
import { card, cardGroup } from "../components/integration-cards";
import { AI_PROVIDERS, type IntegrationsData, type ProviderSummary, type Region, SUPPORT_PROVIDERS, type SupportProviderInfo } from "../components/integrations-types";
import { loadingAfterDelay } from "../components/settings-rows";
import { emptyState, errorMessage, notice, pageHead, skeleton } from "../components/ui";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { href, type Screen } from "../router";
import { can } from "../session";

function supportCard(provider: SupportProviderInfo, data: IntegrationsData): HTMLElement {
  const isThisOne = data.support?.provider === provider.id;
  return card({
    mark: provider.mark,
    title: provider.label,
    state: isThisOne && data.support?.enabled ? "on" : "off",
    description: provider.description,
    region: provider.region,
    action: { label: isThisOne ? "Manage" : "Set up", to: `/integrations/support/${provider.id}`, short: isThisOne },
  });
}

/** A provider is set up once it has what it needs to answer: a key, or a custom server's address. */
const isSetUp = (summary: ProviderSummary | undefined): boolean => Boolean(summary && (summary.hasKey || (summary.id === "custom" && summary.baseUrl)));

function aiCards(data: IntegrationsData): HTMLElement[] {
  const inUse = data.ai?.provider ?? null;
  const workers = card({ mark: "cloudflare", title: "Workers AI", state: inUse === "workers-ai" ? "in-use" : "off", description: "Runs on your Cloudflare account. No key needed." });
  const others = AI_PROVIDERS.map((provider) => {
    const summary = data.providers.find((item) => item.id === provider.id);
    return card({
      mark: provider.mark,
      title: provider.label,
      state: inUse === provider.id ? "in-use" : "off",
      description: provider.description,
      action: { label: isSetUp(summary) ? "Manage" : "Set up", to: `/integrations/ai/${provider.id}` },
    });
  });
  return [workers, ...others];
}

function spamCards(data: IntegrationsData): HTMLElement[] {
  const aiSpamOn = data.aiSpam.comments || data.aiSpam.messages;
  const akismetOn = data.akismet.hasKey && (data.akismet.comments || data.akismet.messages);
  return [
    card({ mark: "spam-ai", title: "AI spam check", state: data.ai ? (aiSpamOn ? "on" : "off") : "needs-model", description: "Your AI model scores comments and contact messages. Doubtful ones wait for you.", action: { label: "Manage", to: "/integrations/spam-ai" } }),
    card({ mark: "akismet", title: "Akismet", state: akismetOn ? "on" : "off", description: "Checks comments against Akismet’s spam service, with your API key.", action: { label: data.akismet.hasKey ? "Manage" : "Set up", to: "/integrations/akismet" } }),
  ];
}

function siteCards(data: IntegrationsData): HTMLElement[] {
  const analyticsOn = data.webAnalytics.token !== "";
  const googleOn = data.googleAnalytics.measurementId !== "";
  const newsletterOn = data.newsletter.hasKey && data.newsletter.enabled;
  const cloudflareOn = data.cloudflareUsage.hasKey && data.cloudflareUsage.accountId !== "";
  return [
    card({ mark: "cloudflare", title: "Cloudflare Web Analytics", state: analyticsOn ? "on" : "off", description: "Visits and top pages, without cookies or a consent banner.", action: { label: analyticsOn ? "Manage" : "Set up", to: "/integrations/web-analytics" } }),
    card({ mark: "google-analytics", title: "Google Analytics", state: googleOn ? "on" : "off", description: "Visits and top pages in your Google Analytics account.", action: { label: googleOn ? "Manage" : "Set up", to: "/integrations/google-analytics" } }),
    card({ mark: "cloudflare", title: "Cloudflare usage", state: cloudflareOn ? "on" : "off", description: "Visits and this month’s usage and cost on the dashboard, with a read-only API token.", action: { label: cloudflareOn ? "Manage" : "Set up", to: "/integrations/cloudflare-usage" } }),
    card({ mark: "buttondown", title: "Newsletter signup", state: newsletterOn ? "on" : "off", description: "A signup block that sends new addresses to Buttondown.", action: { label: data.newsletter.hasKey ? "Manage" : "Set up", to: "/integrations/newsletter" } }),
  ];
}

function draw(data: IntegrationsData): HTMLElement[] {
  return [
    cardGroup(
      "Support links",
      SUPPORT_PROVIDERS.map((provider) => supportCard(provider, data)),
      { note: "These are links only: payment happens on the provider’s site, so no card data or keys touch Kaku." },
    ),
    cardGroup("Site", siteCards(data)),
    cardGroup("Spam protection", spamCards(data), { intro: "Turnstile, a hidden field and a rate limit always guard the comment and contact forms. These checks add to them." }),
    cardGroup("AI models", aiCards(data), {
      id: "ai-models",
      intro: "Kaku uses one model at a time, to check comments and contact messages for spam, translate contact messages in another language, and help you write with Write with AI.",
    }),
  ];
}

const CARD_SKELETONS = 6;
const cardsSkeleton = () => h("div", { class: "int-grid" }, Array.from({ length: CARD_SKELETONS }, () => h("div", { class: "int-card" }, skeleton("32px", 32), skeleton("60%", 14), skeleton("90%", 30))));

// Departs from docs/design.md: keys are not Worker secrets, because a Worker cannot write its own
// secrets. Keys pasted here are stored encrypted under a key derived from a Worker secret, and the
// intro says so instead of the mockup's wording.
const INTRO = "Integrations are built into Kaku and reviewed with the rest of the code. Third-party plugins and themes cannot be installed. Keys are stored encrypted with a secret from your Cloudflare account and are never shown again.";

const screen: Screen = {
  rail: "integrations",
  render() {
    if (!can("settings")) return h("div", { class: "panels" }, pageHead("Integrations"), h("section", { class: "panel" }, emptyState("Only owners manage integrations", "Ask an owner if something here needs to change.")));
    const holder = h("div", { class: "int-stack" });
    const stopLoading = loadingAfterDelay(holder, "Loading integrations", cardsSkeleton);
    api
      .get<IntegrationsData>("/integrations")
      .then((data) => {
        stopLoading();
        holder.replaceChildren(...draw(data));
        // A link to #ai-models (from the AI spam check page) lands on that group once it is drawn.
        if (location.hash === "#ai-models") document.getElementById("ai-models")?.scrollIntoView();
      })
      .catch((error: unknown) => {
        stopLoading();
        holder.replaceChildren(notice(errorMessage(error), "danger", "warning"));
      });
    return h("div", { class: "int-stack" }, pageHead("Integrations"), h("p", { class: "int-intro" }, INTRO), holder);
  },
};

export default screen;
