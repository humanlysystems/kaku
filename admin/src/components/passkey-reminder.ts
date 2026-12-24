// The add-a-passkey reminder at the top of Your account › Security (AccountSecurity and
// AccountSecurityEditor mockups). An owner sees it on every visit while their 7-day grace period runs,
// with its last day (docs/design.md, "Owners"); someone who has just accepted an invite sees it on the
// page their invite opens (?add-passkey=1).

import { h } from "../dom";
import type { Role } from "../session";
import { formatDayMonth } from "./format";
import { button } from "./ui";

export interface PasskeyReminder {
  title: string;
  /** Owners get the grace rule and the way back in; everyone else gets why a passkey helps. */
  audience: "owner" | "other";
}

/**
 * Whether the reminder shows, and what it says. `deadline` is the server's (GET /me passkeyDeadline),
 * set only while an owner without a passkey is in their grace period; `invited` is ?add-passkey=1.
 */
export function passkeyReminder(role: Role, deadline: string | null, invited: boolean): PasskeyReminder | null {
  if (deadline) return { title: `Add a passkey by ${formatDayMonth(deadline)}`, audience: "owner" };
  if (!invited) return null;
  return { title: "Add a passkey", audience: role === "owner" ? "owner" : "other" };
}

const OWNER_TEXT_BEFORE = "A new owner has 7 days from their first sign-in. After that, you add a passkey before anything else opens. If you lose every passkey, someone with access to the Cloudflare account runs ";
const OWNER_TEXT_AFTER = " to get a one-time invite.";
const OTHER_TEXT = "Add one now to sign in with your fingerprint, face or screen lock. Until you do, sign in with an emailed code.";

/**
 * The reminder panel, with an Add a passkey button of its own that runs `add`. The Passkeys group
 * below has its own button for the same action: one element can sit in only one place.
 */
export function passkeyReminderPanel(reminder: PasskeyReminder, add: (control: HTMLButtonElement) => void, options: { disabled: boolean }): HTMLElement {
  const text = reminder.audience === "owner" ? [OWNER_TEXT_BEFORE, h("code", {}, "npx kaku reset-owner"), OWNER_TEXT_AFTER] : [OTHER_TEXT];
  const control: HTMLButtonElement = button("Add a passkey", () => add(control), { disabled: options.disabled });
  return h("div", { class: "acc-must-add", role: "status" }, h("strong", {}, reminder.title), h("span", {}, text), control);
}
