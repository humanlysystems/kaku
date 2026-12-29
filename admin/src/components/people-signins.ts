// Recent sign-ins and Refused tries (AccountSecurity and UserProfileEdit mockups): two tables from
// the audit log, the last 40 sign-ins and confirmations and the last 10 refused tries, so refused tries never push
// sign-ins out of the first list. Your account › Security and an owner's view of someone both use them.

import { api } from "../api";
import { agentLine, shortWhen } from "./people-format";
import { errorMessage } from "./ui";
import { h } from "../dom";
import type { Role } from "../session";

interface SignIn {
  action: "sign_in" | "reauth";
  target: string;
  /** The name of the passkey used, while it is still on the account. */
  passkey_label: string | null;
  outcome: "done" | "refused" | "failed";
  ip_prefix: string;
  /** "London, GB"; empty for sign-ins recorded before places were, which show the network instead. */
  place: string;
  user_agent: string;
  at: string;
}

/** Whose sign-ins these are, for the reason a refused emailed code gives. */
export interface SignInsOf {
  userId: string;
  role: Role;
  /** Their first name when an owner is looking at someone else; missing on Your account. */
  firstName?: string;
}

const METHOD_LABEL: Record<string, string> = { passkey: "Passkey", code: "Emailed code", invite: "Invite" };
const COLUMNS_DONE = ["When", "Device", "Where", "Method", "Result"];
const COLUMNS_REFUSED = ["When", "Device", "Where", "Method", "Reason"];
const RECENT_NOTE = "The last 40, newest first. From the audit log, which is kept for a year. Places are approximate.";
const REFUSED_NOTE = "The last 10, listed apart so refused tries never push sign-ins out of the list above.";

/** "Today, 08:30", "21 Dec, 09:40", as in the mockup. */
const when = (iso: string): string => shortWhen(iso).replace(/ (\d\d:\d\d)$/, ", $1");

/** "Passkey (MacBook Pro)" or "Emailed code", from the audit row's target such as "passkey:<id>" or "code:not_allowed". */
function method(row: SignIn): string {
  const kind = row.target.split(":")[0] ?? "";
  const name = METHOD_LABEL[kind] ?? kind;
  return row.passkey_label ? `${name} (${row.passkey_label})` : name;
}

/**
 * Why a try was refused, from the audit row's target (src/api/account.ts and src/auth): "code" is a
 * wrong or expired code, "code:not_allowed" a code for someone who signs in with passkeys only.
 */
function reason(row: SignIn, of: SignInsOf): string {
  const [, detail] = row.target.split(":");
  if (detail === "rate_limited") return "Too many tries in a short time";
  if (row.target === "code") return "Wrong or expired code";
  if (detail === "not_allowed") {
    if (of.role === "owner") return "Emailed codes are off for owners";
    return of.firstName ? `Emailed codes stop once ${of.firstName} has a passkey` : "Emailed codes stop once you have a passkey";
  }
  return row.target.startsWith("passkey") ? "Passkey not accepted" : "Refused";
}

const result = (row: SignIn): string => (row.action === "reauth" ? "Confirmed" : row.target === "invite" ? "Joined" : "Signed in");

function table(label: string, columns: string[], body: HTMLTableSectionElement): HTMLElement {
  // It scrolls sideways on a phone and holds nothing to tab to, so it takes the focus for the arrow keys itself.
  return h("div", { class: ["panel", "panel-scroll"], tabindex: "0", role: "region", "aria-label": label }, h("table", { class: ["tbl", "tbl-bold-head"], "aria-label": label }, h("thead", {}, h("tr", {}, columns.map((title) => h("th", { scope: "col" }, title)))), body));
}

function section(title: string, columns: string[], body: HTMLTableSectionElement, note: string): HTMLElement {
  return h("section", { class: "set-group", "aria-label": title }, h("h2", { class: "set-group-title" }, title), table(title, columns, body), h("p", { class: "set-note" }, note));
}

const messageRow = (text: string, columns: number) => h("tr", {}, h("td", { colspan: columns, class: "muted" }, text));

/** Where a sign-in came from: its approximate place, or for an older row the network it came from. */
export const signInPlace = (row: Pick<SignIn, "place" | "ip_prefix">): string => row.place || row.ip_prefix || "—";

function rowOf(row: SignIn, last: HTMLElement | string): HTMLTableRowElement {
  return h("tr", {}, h("td", { class: "nowrap" }, when(row.at)), h("td", {}, agentLine(row.user_agent)), h("td", { class: "nowrap" }, signInPlace(row)), h("td", {}, method(row)), h("td", {}, last));
}

/** The two tables, filled in once the audit log answers. `readOnlyNote` opens the first note on someone else's account. */
export function signInSections(of: SignInsOf, readOnlyNote?: string): HTMLElement[] {
  const done = h("tbody", {}, messageRow("Loading sign-ins…", COLUMNS_DONE.length));
  const refused = h("tbody", {}, messageRow("Loading refused tries…", COLUMNS_REFUSED.length));
  void api
    .get<{ signIns: SignIn[] }>(`/users/${encodeURIComponent(of.userId)}/sign-ins`)
    .then(({ signIns }) => {
      const worked = signIns.filter((row) => row.outcome === "done").map((row) => rowOf(row, result(row)));
      const failed = signIns.filter((row) => row.outcome !== "done").map((row) => rowOf(row, h("span", { class: "acc-refused" }, reason(row, of))));
      done.replaceChildren(...(worked.length ? worked : [messageRow("No sign-ins yet.", COLUMNS_DONE.length)]));
      refused.replaceChildren(...(failed.length ? failed : [messageRow("No refused tries.", COLUMNS_REFUSED.length)]));
    })
    .catch((error: unknown) => {
      done.replaceChildren(messageRow(errorMessage(error), COLUMNS_DONE.length));
      refused.replaceChildren();
    });
  return [section("Recent sign-ins", COLUMNS_DONE, done, readOnlyNote ? `${readOnlyNote} ${RECENT_NOTE}` : RECENT_NOTE), section("Refused tries", COLUMNS_REFUSED, refused, REFUSED_NOTE)];
}
