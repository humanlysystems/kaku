// Settings › Privacy (SettingsPrivacy mockup): the generated privacy policy, a switch for each service
// the policy can name, and the cookie notice. Each service switch turns the service itself on or off
// on the whole site, through the same setting or endpoint as its own page, and the policy follows.

import { api } from "../api";
import { h } from "../dom";
import { navigate, navigateFromHere, screenGuard } from "../router";
import type { IntegrationsData } from "./integrations-types";
import { group, inputRow, switchRow, twoColumns, valueRow, whileLocked } from "./settings-rows";
import { withRecentSignIn } from "./reauth";
import { saveSettings } from "./settings-save";
import type { SettingsData, SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";

type PrivacySettings = SettingsGroups["privacy"];

/**
 * One service the policy names. `ready` is false while the service still needs a key, an ID or an
 * AI model: switching it on then opens the setup page at `setup` instead.
 */
interface Service {
  label: string;
  hint: string;
  on: boolean;
  ready: boolean;
  setup?: string;
  /** Off removes what `ready` needs, and the row then says this. */
  hintOnceRemoved?: string;
  /** Turns the service on or off; called by Save changes only when the switch moved. */
  apply: (on: boolean) => Promise<unknown>;
}

const both = (on: boolean) => ({ comments: on, messages: on });

function services(data: SettingsData, integrations: IntegrationsData): Service[] {
  const { reading, email } = data.settings;
  const measurementId = integrations.googleAnalytics.measurementId;
  const needsMeasurementId = "Needs a measurement ID: switching on opens its setup";
  const needsSiteToken = "Needs a site token: switching on opens its setup";
  return [
    { label: "Comments", hint: "On posts and notes. Also in Settings › Reading", on: reading.comments.enabled, ready: true, apply: (on) => saveSettings("reading", reading, { comments: { ...reading.comments, enabled: on } }) },
    { label: "Contact form", hint: "The form on your contact page. Also in Settings › Email & forms", on: email.contactForm, ready: true, apply: (on) => saveSettings("email", email, { contactForm: on }) },
    {
      label: "Google Analytics",
      hint: measurementId ? `Measurement ID ${measurementId}. Also in Integrations` : needsMeasurementId,
      on: Boolean(measurementId),
      ready: Boolean(measurementId),
      setup: "/integrations/google-analytics",
      hintOnceRemoved: needsMeasurementId,
      // There is no paused state: off removes the ID, as Remove does on the Google Analytics page.
      apply: () => api.delete("/integrations/google-analytics"),
    },
    {
      label: "Newsletter signup",
      hint: integrations.newsletter.hasKey ? "The signup form, sent to Buttondown. Also in Integrations" : "Needs your Buttondown key: switching on opens its setup",
      on: integrations.newsletter.enabled,
      ready: integrations.newsletter.hasKey,
      setup: "/integrations/newsletter",
      apply: (on) => api.put("/integrations/newsletter", { enabled: on }),
    },
    {
      label: "Akismet",
      hint: integrations.akismet.hasKey ? "Checks new comments and messages for spam. Also in Integrations" : "Needs an Akismet key: switching on opens its setup",
      on: integrations.akismet.comments || integrations.akismet.messages,
      ready: integrations.akismet.hasKey,
      setup: "/integrations/akismet",
      apply: (on) => api.put("/integrations/akismet", both(on)),
    },
    {
      label: "Cloudflare Web Analytics",
      hint: integrations.webAnalytics.token ? "Counts visits without cookies. Also in Integrations" : needsSiteToken,
      on: Boolean(integrations.webAnalytics.token),
      ready: Boolean(integrations.webAnalytics.token),
      setup: "/integrations/web-analytics",
      hintOnceRemoved: needsSiteToken,
      // As with Google Analytics, off removes the token.
      apply: () => api.delete("/integrations/web-analytics"),
    },
    {
      label: "AI spam check",
      hint: integrations.ai ? "Checks new comments and messages with your AI model" : "Needs an AI model: switching on opens its setup",
      on: integrations.aiSpam.comments || integrations.aiSpam.messages,
      ready: integrations.ai !== null,
      setup: "/integrations/spam-ai",
      apply: (on) => api.put("/integrations/spam-ai", both(on)),
    },
  ];
}

/** A switch row for one service; switching on one that is not set up opens its setup page. */
function serviceRow(service: Service): { element: HTMLElement; change: () => (() => Promise<unknown>) | null } {
  const row = switchRow(service.label, service.hint, service.on);
  row.input.addEventListener("change", () => {
    if (!row.input.checked || service.ready || !service.setup) return;
    row.input.checked = false;
    void navigate(service.setup);
  });
  /** What saving does to the service as the switch stands now, or null when it stays as it is. */
  const change = () => {
    const on = row.input.checked;
    if (on === service.on) return null;
    return async () => {
      await service.apply(on);
      // Stored even when a later service is cancelled or fails: the next save compares with this.
      service.on = on;
      if (on || !service.hintOnceRemoved) return;
      service.ready = false;
      row.element.querySelector(".set-hint")!.textContent = service.hintOnceRemoved;
    };
  };
  return { element: row.element, change };
}

export function privacyTab(data: SettingsData, integrations: IntegrationsData): SettingsTab {
  const initial = data.settings.privacy;
  const policy = switchRow("Show a privacy policy", "A page at /privacy in your theme, linked from the footer", initial.policy);
  const ownText = inputRow("Your own text", "Optional. Added to the end of the policy", initial.ownText, { rows: 3, max: 10_000 });
  const cookieNotice = switchRow("Show a cookie notice", "Asks each visitor once, with Accept and Decline, and remembers the answer in their browser", initial.cookieNotice);
  const cookieText = inputRow("Text", "A link to the privacy policy follows it when the policy is on", initial.cookieText, { rows: 3, max: 300 });
  const serviceRows = services(data, integrations).map(serviceRow);
  const videos = valueRow("Videos", "YouTube or Vimeo embedded in your published pages", h("span", { class: ["set-value", data.policyCovers.videos && "set-value-on"] }, data.policyCovers.videos ? "Included" : "None on the site"));

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns([
      group("Privacy policy", [policy.element, ownText.element], "Off: there is no page and no footer link."),
      group("What the policy covers", [...serviceRows.map((row) => row.element), videos], "Each switch turns the service itself on or off, on the whole site, and the policy follows. Videos are listed from what your pages embed."),
      group("Cookie notice", [cookieNotice.element, cookieText.element], "On: Google Analytics loads only after Accept. Off: no notice, and Google Analytics loads for everyone."),
    ]),
  );

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const go = navigateFromHere();
    const stillHere = screenGuard();
    const wanted: PrivacySettings = { policy: policy.input.checked, ownText: ownText.input.value, cookieNotice: cookieNotice.input.checked, cookieText: cookieText.input.value };
    const changes = serviceRows.map((row) => row.change()).filter((change) => change !== null);
    const store = async (): Promise<boolean> => {
      const stored = await saveSettings("privacy", initial, wanted);
      // An emptied notice text comes back as the default one.
      if (cookieText.input.value === wanted.cookieText) cookieText.input.value = stored.cookieText;
      // One at a time: several services share the integrations settings, and each save holds them.
      // The integrations endpoints need a sign-in within 10 minutes, as on each service's own page;
      // after the first confirmation the rest go through. A repeat after a confirmation is harmless:
      // each change sets a state rather than toggling one.
      for (const change of changes) {
        if (!(await withRecentSignIn(change, "Turning a service on or off", stillHere))) return false;
      }
      toast("Settings saved.");
      return true;
    };
    const saved = await busy(saveButton, async () => {
      try {
        // The tab is drawn again after the save, so it takes no edits that would be lost then.
        return await whileLocked(form, store);
      } catch (error) {
        // An address already in use at /privacy has no field to sit under, so it shows as a message.
        if (!showFieldError(form, error, { ownText: ownText.input, cookieText: cookieText.input })) throw error;
        return false;
      }
    });
    // The switches were drawn from what was stored when the tab opened; reopen it so they start from
    // what is stored now, and a second Save changes does not apply the same change again.
    if (saved === true) void go("/settings/privacy", { replace: true, leave: true });
    return saved === true;
  }

  return { element: form, save };
}
