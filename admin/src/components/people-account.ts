// The head of both Your account tabs (Account and AccountSecurity mockups): the kicker with name and
// role, the title, and the Profile and Security tabs under it.

import { displayName, ROLE_LABEL } from "./people-format";
import { pageHead, tabs } from "./ui";
import type { Child } from "../dom";
import { session } from "../session";

export const ACCOUNT_PROFILE_PATH = "/account";
export const ACCOUNT_SECURITY_PATH = "/account/security";

export function accountHead(current: "profile" | "security", actions: Child[] = []): Child[] {
  const me = session.me!;
  return [
    pageHead("Your account", { kicker: `${displayName(me)} · ${ROLE_LABEL[me.role]}`, actions }),
    tabs("Account sections", [
      { label: "Profile", to: ACCOUNT_PROFILE_PATH, current: current === "profile" },
      { label: "Security", to: ACCOUNT_SECURITY_PATH, current: current === "security" },
    ]),
  ];
}
