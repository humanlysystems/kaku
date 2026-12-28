// The Site group's pages: Cloudflare Web Analytics, Google Analytics, Cloudflare usage and the newsletter signup with Buttondown. They use
// the same frame as the Akismet page (IntegrationAkismet mockup): a card of rows, notes under it, Save
// changes in the header and Remove integration at the bottom.

import { api, ApiError } from "../api";
import { h } from "../dom";
import { navigateFromHere } from "../router";
import type { IntegrationsData } from "./integrations-types";
import { integrationPage, integrationsChange, keyInput, keyRow, removeSection } from "./integration-page";
import { controlRow, group, switchRow } from "./settings-rows";
import { busy, errorMessage, showFieldError, toast } from "./ui";

/** Saves through `request`, showing a field error from the server under its field. */
async function saveWithFieldErrors(saveButton: HTMLButtonElement, fields: Record<string, HTMLElement>, request: () => Promise<unknown>): Promise<boolean> {
  const form = saveButton.closest("form") ?? document.body;
  const saved = await busy(saveButton, async () => {
    try {
      return await integrationsChange(request, form);
    } catch (error) {
      if (error instanceof ApiError && showFieldError(form, error, fields)) return false;
      throw error;
    }
  });
  return saved === true;
}

function removeIntegration(title: string, note: string, path: string): HTMLElement {
  return removeSection(note, `Remove ${title}?`, async () => {
    const go = navigateFromHere();
    try {
      if (!(await integrationsChange(() => api.delete(path)))) return;
      toast(`${title} removed.`);
      await go("/integrations");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  });
}

export function webAnalyticsPage(data: IntegrationsData): HTMLElement {
  const current = data.webAnalytics.token;
  const token = h("input", { type: "text", class: ["inp", "set-input"], value: current, autocomplete: "off", spellcheck: "false", maxlength: 2000, placeholder: "Paste the site token or the snippet" });
  const site = group("Site", [controlRow("Site token", "From Cloudflare › Web Analytics › your site › Manage site", token)]);
  site.append(
    h("p", { class: "set-note" }, "Every page loads Cloudflare’s beacon script, which counts visits and top pages without cookies, so the site needs no consent banner for it."),
    h("p", { class: "set-note" }, "Pages change once the site is rebuilt with the token; Kaku does that after you save."),
  );

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const body = { token: token.value.trim() };
    if (!(await saveWithFieldErrors(saveButton, { token }, () => api.put("/integrations/web-analytics", body)))) return;
    toast("Saved.");
    void go("/integrations/web-analytics", { replace: true });
  }

  const remove = removeIntegration("Cloudflare Web Analytics", "Removing takes the beacon off every page. Cloudflare keeps the visits it already counted.", "/integrations/web-analytics");
  return integrationPage({ title: "Cloudflare Web Analytics", save, main: [site, current ? remove : null] });
}

export function googleAnalyticsPage(data: IntegrationsData): HTMLElement {
  const current = data.googleAnalytics.measurementId;
  const measurementId = h("input", { type: "text", class: ["inp", "set-input"], value: current, autocomplete: "off", spellcheck: "false", maxlength: 100, placeholder: "G-XXXXXXXXXX" });
  const site = group(
    "Site",
    [controlRow("Measurement ID", "From Google Analytics › Admin › Data streams. It starts with G-", measurementId)],
    "With the cookie notice on, a page loads Google Analytics only after the visitor accepts. The privacy policy, when on, says you use it.",
  );

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const body = { measurementId: measurementId.value.trim() };
    if (!(await saveWithFieldErrors(saveButton, { measurementId }, () => api.put("/integrations/google-analytics", body)))) return;
    toast("Saved.");
    void go("/integrations/google-analytics", { replace: true });
  }

  const remove = removeIntegration("Google Analytics", "Removing takes Google Analytics off every page and out of the privacy policy.", "/integrations/google-analytics");
  return integrationPage({ title: "Google Analytics", save, main: [site, current ? remove : null] });
}

export function cloudflareUsagePage(data: IntegrationsData): HTMLElement {
  const { cloudflareUsage } = data;
  const accountId = h("input", { type: "text", class: ["inp", "set-input"], value: cloudflareUsage.accountId, autocomplete: "off", spellcheck: "false", maxlength: 64, placeholder: "32 letters and digits" });
  const token = keyInput(cloudflareUsage.hasKey, "Paste the API token");
  const tokenRow = controlRow("API token", "My Profile › API Tokens › Create Token, with Account Analytics: Read only. Stored encrypted and never shown again", token);
  if (cloudflareUsage.hasKey) tokenRow.querySelector(".set-hint")?.append(h("span", { class: "vh" }, ". A token is saved; paste a new one to replace it"));
  const account = group("Account", [controlRow("Account ID", "On the Cloudflare dashboard, under your account name", accountId), tokenRow]);
  account.append(
    h("p", { class: "set-note" }, "The dashboard then shows visits from Cloudflare Web Analytics and what this site used this month, with a cost worked out from Cloudflare’s published prices. The token can only read analytics: it cannot change anything on your account."),
  );

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const body: Record<string, unknown> = { accountId: accountId.value.trim() };
    if (token.value.trim()) body.token = token.value.trim();
    if (!(await saveWithFieldErrors(saveButton, { accountId, token }, () => api.put("/integrations/cloudflare-usage", body)))) return;
    toast("Saved.");
    void go("/integrations/cloudflare-usage", { replace: true });
  }

  const remove = removeIntegration("Cloudflare usage", "Removing deletes the token and takes visits and usage off the dashboard.", "/integrations/cloudflare-usage");
  return integrationPage({ title: "Cloudflare usage", save, main: [account, cloudflareUsage.hasKey ? remove : null] });
}

export function newsletterPage(data: IntegrationsData): HTMLElement {
  const { newsletter } = data;
  const key = keyInput(newsletter.hasKey, "Paste your API key");
  const enabled = switchRow("Signup form", "At the end of every post and on the home page", newsletter.hasKey && newsletter.enabled);
  const account = group("Account", [keyRow("From Buttondown › Settings › API. Stored encrypted and never shown again", key, newsletter.hasKey)]);
  const form = group("On the site", [enabled.element]);
  form.append(
    h("p", { class: "set-note" }, "The form has the same bot check, hidden field and rate limit as the contact form. Buttondown receives only the address someone types, and sends its own confirmation email."),
  );

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const body: Record<string, unknown> = { enabled: enabled.input.checked };
    if (key.value.trim()) body.key = key.value.trim();
    if (!(await saveWithFieldErrors(saveButton, { key }, () => api.put("/integrations/newsletter", body)))) return;
    toast("Saved.");
    void go("/integrations/newsletter", { replace: true });
  }

  const remove = removeIntegration("Newsletter signup", "Removing deletes the key and takes the form off the site. Your subscribers stay in Buttondown.", "/integrations/newsletter");
  return integrationPage({ title: "Newsletter signup", save, main: [account, form, newsletter.hasKey ? remove : null] });
}
