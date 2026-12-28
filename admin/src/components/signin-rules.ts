// The two sign-in switches that Users and Settings › Security share (UsersPasskeyRule mockup): everyone
// must use a passkey, and emailed codes for owners, which the first one turns off.

import { api } from "../api";
import { screenGuard } from "../router";
import { session } from "../session";
import { displayName } from "./people-format";
import { switchRow } from "./settings-rows";
import type { SettingsGroups } from "./settings-types";
import { confirmDialog } from "./ui";

type SignInRules = Pick<SettingsGroups["security"], "requirePasskeys" | "ownerEmailCodes">;

export interface SignInSwitches {
  rows: HTMLElement[];
  everyone: HTMLInputElement;
  ownerCodes: HTMLInputElement;
  value(): SignInRules;
  /** The choice for owners' codes, also while the passkey rule holds that switch off. */
  ownerCodesWanted(): boolean;
  /** Shows these rules in the switches. */
  show(rules: SignInRules): void;
  setBusy(busy: boolean): void;
}

const RULE_ON = "Anyone without one adds it before they see any other screen. Emailed codes only take them to that step.";
const RULE_OFF = "Off: editors and authors can use emailed codes until they add a passkey.";
const CODES_UNAVAILABLE = "Not available while everyone must use a passkey.";

export function signInSwitches(initial: SignInRules, ownerCodesHint: string): SignInSwitches {
  const everyone = switchRow("Everyone must use a passkey", RULE_OFF, initial.requirePasskeys);
  const ownerCodes = switchRow("Emailed codes for owners", ownerCodesHint, initial.ownerEmailCodes);
  /** What the owners' switch goes back to when the rule is turned off again before saving. */
  let ownerCodesWanted = initial.ownerEmailCodes;
  const setHint = (row: HTMLElement, text: string) => row.querySelector(".set-hint")!.replaceChildren(text);
  const sync = () => {
    const required = everyone.input.checked;
    setHint(everyone.element, required ? RULE_ON : RULE_OFF);
    setHint(ownerCodes.element, required ? CODES_UNAVAILABLE : ownerCodesHint);
    ownerCodes.input.checked = !required && ownerCodesWanted;
    ownerCodes.input.disabled = required;
  };
  everyone.input.addEventListener("change", sync);
  ownerCodes.input.addEventListener("change", () => (ownerCodesWanted = ownerCodes.input.checked));
  sync();
  return {
    rows: [everyone.element, ownerCodes.element],
    everyone: everyone.input,
    ownerCodes: ownerCodes.input,
    value: () => ({ requirePasskeys: everyone.input.checked, ownerEmailCodes: ownerCodes.input.checked }),
    ownerCodesWanted: () => ownerCodesWanted,
    show(rules) {
      everyone.input.checked = rules.requirePasskeys;
      ownerCodesWanted = rules.ownerEmailCodes;
      sync();
    },
    setBusy(busy) {
      everyone.input.disabled = busy;
      ownerCodes.input.disabled = busy || everyone.input.checked;
    },
  };
}

interface Person {
  id: string;
  name: string;
  email: string;
  passkeys: number;
  disabled_at: string | null;
}

/** Names listed in full before the rest become a count. */
const NAMES_SHOWN = 3;

function nameList(names: string[]): string {
  const rest = names.length - NAMES_SHOWN;
  const parts = rest > 1 ? [...names.slice(0, NAMES_SHOWN), `${rest} others`] : names;
  return new Intl.ListFormat("en-GB", { type: "conjunction" }).format(parts);
}

/**
 * Asks before the rule turns on, naming who has no passkey yet. Nobody to name means nothing to ask,
 * and an owner without a passkey is refused by the server, whose message says what to do first.
 */
export async function confirmPasskeyRule(): Promise<boolean> {
  if (session.me?.passkeys === 0) return true;
  const stillHere = screenGuard();
  const { users } = await api.get<{ users: Person[] }>("/users");
  if (!stillHere()) return false;
  const missing = users.filter((person) => person.passkeys === 0 && !person.disabled_at).map(displayName);
  if (!missing.length) return true;
  return confirmDialog({
    title: "Require passkeys for everyone?",
    text: `${nameList(missing)} ${missing.length === 1 ? "has" : "have"} no passkey yet. The next thing they open in the admin is the step to add one, even if they are signed in now.`,
    confirm: "Require passkeys",
    roomy: true,
  });
}
