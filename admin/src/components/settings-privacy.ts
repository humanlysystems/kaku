// Settings › Privacy (SettingsPrivacy mockup): the generated privacy policy, what it covers now, and
// the cookie notice.

import { api } from "../api";
import { h } from "../dom";
import { group, inputRow, switchRow, twoColumns, valueRow } from "./settings-rows";
import type { PolicyCovers, SettingsData, SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";

type PrivacySettings = SettingsGroups["privacy"];

/** One line of the coverage list: what it is, where it is switched, and whether the policy has it. */
const coverRow = (label: string, where: string, included: boolean, absent = "Off, left out"): HTMLElement =>
  valueRow(label, where, h("span", { class: ["set-value", included && "set-value-on"] }, included ? "Included" : absent));

const coverRows = (covers: PolicyCovers): HTMLElement[] => [
  coverRow("Comments", "Settings › Reading", covers.comments),
  coverRow("Contact form", "Settings › Email & forms", covers.contactForm),
  coverRow("Google Analytics", "Integrations", covers.googleAnalytics),
  coverRow("Newsletter signup", "Integrations", covers.newsletter),
  coverRow("Akismet", "Integrations", covers.akismet.comments || covers.akismet.messages),
  coverRow("Cloudflare Web Analytics", "Integrations", covers.webAnalytics),
  coverRow("AI spam check", "Integrations", covers.aiCheck.comments || covers.aiCheck.messages),
  coverRow("Videos", "YouTube or Vimeo in your published pages", covers.videos, "None, left out"),
];

export function privacyTab(data: SettingsData): SettingsTab {
  const initial = data.settings.privacy;
  const policy = switchRow("Show a privacy policy", "A page at /privacy in your theme, linked from the footer", initial.policy);
  const ownText = inputRow("Your own text", "Optional. Added to the end of the policy", initial.ownText, { rows: 3, max: 10_000 });
  const cookieNotice = switchRow("Show a cookie notice", "Asks each visitor once, with Accept and Decline, and remembers the answer in their browser", initial.cookieNotice);
  const cookieText = inputRow("Text", "A link to the privacy policy follows it when the policy is on", initial.cookieText, { rows: 3, max: 300 });

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns([
      group("Privacy policy", [policy.element, ownText.element], "Off: there is no page and no footer link."),
      group("What the policy covers", coverRows(data.policyCovers), "Kaku writes this from what is switched on. Turn a service on or off and its part of the policy is added or removed."),
      group("Cookie notice", [cookieNotice.element, cookieText.element], "On: Google Analytics loads only after Accept. Off: no notice, and Google Analytics loads for everyone."),
    ]),
  );

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const body: PrivacySettings = { policy: policy.input.checked, ownText: ownText.input.value, cookieNotice: cookieNotice.input.checked, cookieText: cookieText.input.value };
    const saved = await busy(saveButton, async () => {
      try {
        const { settings: stored } = await api.put<{ settings: PrivacySettings }>("/settings/privacy", body);
        // An emptied notice text comes back as the default one.
        cookieText.input.value = stored.cookieText;
        toast("Settings saved.");
        return true;
      } catch (error) {
        // An address already in use at /privacy has no field to sit under, so it shows as a message.
        if (!showFieldError(form, error, { ownText: ownText.input, cookieText: cookieText.input })) throw error;
        return false;
      }
    });
    return saved === true;
  }

  return { element: form, save };
}
