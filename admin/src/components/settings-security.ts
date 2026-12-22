// Settings › Security (SettingsSecurity mockup): the admin address, passkeys for everyone, emailed
// codes for owners and the new-sign-in email. Saving needs a sign-in in the last 10 minutes.

import { api } from "../api";
import { h } from "../dom";
import { withRecentSignIn } from "./reauth";
import { group, inputRow, switchRow, twoColumns } from "./settings-rows";
import { changedFields, confirmPasskeyRule, signInSwitches } from "./signin-rules";
import type { SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";

type Security = SettingsGroups["security"];

/**
 * Saves the security fields given, asking the person to confirm it's them when their sign-in is old. Only
 * what was changed on the screen is sent; the server keeps the rest, which another owner may have
 * changed since this screen was opened.
 */
export async function saveSecurity(value: Partial<Security>): Promise<Security | null> {
  const result = await withRecentSignIn(() => api.put<{ settings: Security }>("/settings/security", value), "Changing security settings");
  return result ? result.value.settings : null;
}

export function securityTab(initial: Security): SettingsTab {
  const adminPath = inputRow("Admin address", "Where this admin lives. After a change the old address answers like any missing page.", initial.adminPath, { narrow: true, max: 40 });
  const rules = signInSwitches(initial, "Off once owners have a passkey. Turn on to let owners sign in with an emailed code again.");
  const newDevice = switchRow("Email me about new sign-ins", "Each owner gets an email when their account signs in on a new device or browser, with the time and the place it came from.", initial.newDeviceEmail);

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns([
      group("Admin address", [adminPath.element]),
      group("Sign-in", [...rules.rows, newDevice.element], "Passkeys are added and removed in Your account. Only owners see this tab."),
    ]),
  );

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const wanted: Security = { adminPath: adminPath.input.value.trim(), ...rules.value(), newDeviceEmail: newDevice.input.checked };
    const body = changedFields(initial, wanted);
    const saved = await busy(saveButton, async () => {
      try {
        if (body.requirePasskeys && !(await confirmPasskeyRule())) return false;
        const moved = body.adminPath !== undefined;
        const stored = await saveSecurity(body);
        if (!stored) return false;
        Object.assign(initial, stored);
        // Another owner's change may have come back with this save.
        rules.show(stored);
        newDevice.input.checked = stored.newDeviceEmail;
        adminPath.input.value = stored.adminPath;
        // The new address goes live with the next site version, everywhere within about a minute;
        // the old one stops answering then, so the person is told where to go rather than sent now.
        toast(moved ? `Saved. Within a minute the admin moves to ${stored.adminPath}.` : "Settings saved.");
        return true;
      } catch (error) {
        if (!showFieldError(form, error, { adminPath: adminPath.input })) throw error;
        return false;
      }
    });
    return saved === true;
  }

  return { element: form, save };
}
