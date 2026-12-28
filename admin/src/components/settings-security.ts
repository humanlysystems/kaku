// Settings › Security (SettingsSecurity mockup): the admin address, how long a session lasts, passkeys
// for everyone, emailed codes for owners and the new-sign-in email. Saving needs a sign-in in the last 10 minutes.

import { h } from "../dom";
import { withRecentSignIn } from "./reauth";
import { type Choice, group, inputRow, selectRow, switchRow, twoColumns } from "./settings-rows";
import { changedFields, saveSettings } from "./settings-save";
import { confirmPasskeyRule, signInSwitches } from "./signin-rules";
import type { SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";

type Security = SettingsGroups["security"];

// The server accepts these values only (SESSION in src/config.ts).
const IDLE_CHOICES: Choice[] = [
  { value: "15", label: "15 minutes" },
  { value: "30", label: "30 minutes" },
  { value: "60", label: "1 hour" },
  { value: "240", label: "4 hours" },
  { value: "480", label: "8 hours" },
];
const LONGEST_CHOICES: Choice[] = [
  { value: "12", label: "12 hours" },
  { value: "24", label: "24 hours" },
  { value: "72", label: "3 days" },
  { value: "168", label: "7 days" },
];

/** Saves the security fields that changed, asking the person to confirm it's them when their sign-in is old. */
export async function saveSecurity(shown: Security, wanted: Partial<Security>): Promise<Security | null> {
  const result = await withRecentSignIn(() => saveSettings("security", shown, wanted), "Changing security settings");
  return result ? result.value : null;
}

export function securityTab(initial: Security): SettingsTab {
  const adminPath = inputRow("Admin address", "Where this admin lives. After a change the old address answers like any missing page.", initial.adminPath, { narrow: true, max: 40 });
  const idle = selectRow("Sign out after no activity", "Anyone who leaves the admin alone this long is signed out and signs in again.", String(initial.sessionIdleMinutes), IDLE_CHOICES);
  const longest = selectRow("Longest session", "Everyone signs in again after this, even while working.", String(initial.sessionMaxHours), LONGEST_CHOICES);
  const rules = signInSwitches(initial, "Off once owners have a passkey. Turn on to let owners sign in with an emailed code again.");
  const newDevice = switchRow("Email me about new sign-ins", "Each owner gets an email when their account signs in with a browser it has not used in the last 30 days, with the time and the place it came from. A new device with the same browser and version is not noticed.", initial.newDeviceEmail);

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns([
      group("Admin address", [adminPath.element]),
      group("Sessions", [idle.element, longest.element], "Longer limits leave a forgotten signed-in browser open for longer."),
      group("Sign-in", [...rules.rows, newDevice.element], "Passkeys are added and removed in Your account. Only owners see this tab."),
    ]),
  );

  const inForm = (): Security => ({ adminPath: adminPath.input.value.trim(), ...rules.value(), newDeviceEmail: newDevice.input.checked, sessionIdleMinutes: Number(idle.select.value), sessionMaxHours: Number(longest.select.value) });
  const show = (values: Security) => {
    rules.show(values);
    newDevice.input.checked = values.newDeviceEmail;
    idle.select.value = String(values.sessionIdleMinutes);
    longest.select.value = String(values.sessionMaxHours);
    adminPath.input.value = values.adminPath;
  };

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const wanted = inForm();
    const codesWanted = rules.ownerCodesWanted();
    const body = changedFields(initial, wanted);
    const saved = await busy(saveButton, async () => {
      try {
        if (body.requirePasskeys && !(await confirmPasskeyRule())) return false;
        const moved = body.adminPath !== undefined;
        const stored = await saveSecurity(initial, wanted);
        if (!stored) return false;
        // Another owner's change may have come back with this save, and every field is redrawn here, except
        // what the person changed while it was on its way. Those keep the value the person saw to compare with,
        // so their save is refused if someone else has changed the field since.
        const edited = changedFields(wanted, inForm());
        // The passkey rule, turned on meanwhile, holds the owners' switch off. That is not the person's choice
        // for it, which comes back when they turn the rule off again.
        if (rules.everyone.checked && !stored.requirePasskeys) {
          if (rules.ownerCodesWanted() === codesWanted) delete edited.ownerEmailCodes;
          else edited.ownerEmailCodes = rules.ownerCodesWanted();
        }
        const seen = Object.fromEntries(Object.keys(edited).map((field) => [field, initial[field as keyof Security]]));
        Object.assign(initial, stored, seen);
        show({ ...stored, ...edited });
        // The new address goes live with the next site version, everywhere within about a minute;
        // the old one stops answering then, so the person is told where to go rather than sent now.
        toast(moved ? `Saved. Within a minute the admin moves to ${stored.adminPath}.` : "Settings saved.");
        return true;
      } catch (error) {
        if (!showFieldError(form, error, { adminPath: adminPath.input, sessionIdleMinutes: idle.select, sessionMaxHours: longest.select })) throw error;
        return false;
      }
    });
    return saved === true;
  }

  return { element: form, save };
}
