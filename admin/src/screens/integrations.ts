// Integrations at /integrations (Integrations and IntegrationsNoModel mockups), for owners: support
// links, the Site group (Cloudflare Web Analytics, Newsletter signup), Import (IntegrationsImport
// mockup), spam protection and AI models as cards, each with its state and a Set up or Manage link. Payments on the site itself are out of
// scope (docs/design.md).

import { api } from "../api";
import { type ImportMarkName, integrationMark, type MarkName } from "../components/integration-marks";
import { AI_PROVIDERS, type IntegrationsData, type ProviderSummary, type Region, SUPPORT_PROVIDERS, type SupportProviderInfo } from "../components/integrations-types";
import { loadingAfterDelay } from "../components/settings-rows";
import { emptyState, errorMessage, notice, pageHead, skeleton } from "../components/ui";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { href, type Screen } from "../router";
import { can } from "../session";

type CardState = "on" | "off" | "in-use" | "needs-model";

const STATE_LABEL: Record<CardState, string> = { on: "On", off: "Off", "in-use": "In use", "needs-model": "Needs an AI model" };
const STATE_CLASS: Record<CardState, string> = { on: "pill-ok", off: "pill-muted", "in-use": "pill-ok", "needs-model": "pill-warn" };

interface CardOptions {
  mark: MarkName;
  title: string;
  /** Import cards have no state. */
  state?: CardState;
  description: string;
  region?: Region;
  action?: { label: string; to: string; short?: boolean; ariaLabel?: string };
}

/** "Worldwide ▾": opens a small card saying who can pay, who gets paid and in which currencies. */
function regionButton(title: string, region: Region): Child[] {
  const popoverId = uid("region");
  const anchorName = `--${popoverId}`;
  const button = h("button", { type: "button", class: "int-region", popovertarget: popoverId, "aria-label": `${title}: ${region.short}. Show where it works` }, region.short, icon("chevronDown", 10, 2.6));
  const facts: [string, string][] = [
    ["Who can pay", region.whoPays],
    ["Who gets paid", region.whoGetsPaid],
    ["Currencies", region.currencies],
  ];
  const card = h(
    "div",
    { id: popoverId, popover: "auto", class: "int-region-pop" },
    h("p", { class: "int-region-title" }, `Where ${title} works`),
    h("dl", { class: "int-region-facts" }, facts.map(([term, detail]) => h("div", {}, h("dt", {}, term), h("dd", {}, detail)))),
    h("p", { class: "int-region-foot" }, "Providers change their lists. ", h("a", { href: region.checkUrl, target: "_blank", rel: "noopener" }, `Check ${title} ↗`)),
  );
  // Anchor names are set from script: the CSP allows no style attributes, but the CSSOM is allowed.
  button.style.setProperty("anchor-name", anchorName);
  card.style.setProperty("position-anchor", anchorName);
  return [button, card];
}

function card(options: CardOptions): HTMLElement {
  return h(
    "article",
    { class: "int-card" },
    h("div", { class: "int-card-top" }, integrationMark(options.mark), options.state ? h("span", { class: ["pill", "int-pill", STATE_CLASS[options.state]] }, STATE_LABEL[options.state]) : null),
    h("h3", { class: "int-card-title" }, options.title),
    options.region ? regionButton(options.title, options.region) : null,
    h("p", { class: "int-card-text" }, options.description),
    options.action ? h("a", { class: ["int-card-action", options.action.short && "int-card-action-short"], href: href(options.action.to), "aria-label": options.action.ariaLabel }, options.action.label) : null,
  );
}

function cardGroup(title: string, cards: HTMLElement[], options: { intro?: string; note?: Child; id?: string } = {}): HTMLElement {
  const headingId = options.id ?? uid("int");
  return h(
    "section",
    { class: "int-group", "aria-labelledby": headingId },
    h("h2", { class: "int-group-title", id: headingId }, title),
    options.intro ? h("p", { class: "int-group-intro" }, options.intro) : null,
    h("div", { class: "int-grid" }, cards),
    options.note ? h("p", { class: "int-group-note" }, options.note) : null,
  );
}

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
  return [
    card({ mark: "cloudflare", title: "Cloudflare Web Analytics", state: analyticsOn ? "on" : "off", description: "Visits and top pages, without cookies or a consent banner.", action: { label: analyticsOn ? "Manage" : "Set up", to: "/integrations/web-analytics" } }),
    card({ mark: "google-analytics", title: "Google Analytics", state: googleOn ? "on" : "off", description: "Visits and top pages in your Google Analytics account.", action: { label: googleOn ? "Manage" : "Set up", to: "/integrations/google-analytics" } }),
    card({ mark: "buttondown", title: "Newsletter signup", state: newsletterOn ? "on" : "off", description: "A signup block that sends new addresses to Buttondown.", action: { label: data.newsletter.hasKey ? "Manage" : "Set up", to: "/integrations/newsletter" } }),
  ];
}

const IMPORT_CARDS: { mark: ImportMarkName; title: string; description: string }[] = [
  { mark: "wordpress", title: "WordPress", description: "The WXR file from Tools › Export in WordPress." },
  { mark: "ghost", title: "Ghost", description: "The JSON file from Export content in Ghost’s settings." },
  { mark: "tumblr", title: "Tumblr", description: "The export file from your blog’s settings in Tumblr." },
  { mark: "medium", title: "Medium", description: "The zip from Download your information in Medium’s settings." },
  { mark: "substack", title: "Substack", description: "The zip from Exports in your Substack settings." },
  { mark: "blogger", title: "Blogger", description: "The Blogger file from your Google Takeout download." },
];

const importCards = (): HTMLElement[] =>
  IMPORT_CARDS.map((item) => card({ mark: item.mark, title: item.title, description: item.description, action: { label: "Import", to: `/integrations/import/${item.mark}`, ariaLabel: `Import from ${item.title}` } }));

function draw(data: IntegrationsData): HTMLElement[] {
  return [
    cardGroup(
      "Support links",
      SUPPORT_PROVIDERS.map((provider) => supportCard(provider, data)),
      { note: "These are links only: payment happens on the provider’s site, so no card data or keys touch Kaku." },
    ),
    cardGroup("Site", siteCards(data)),
    cardGroup("Import", importCards(), { id: "import", intro: "Bring posts, pages, tags and images from another site. You see what was found before anything is added, and the old site is not changed." }),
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
