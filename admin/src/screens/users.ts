// Users at /users (Users mockup): everyone who can sign in and every open invite, inviting someone,
// the sign-in rules, and what each role can do. Owners only.

import { api, ApiError } from "../api";
import { clockDayTime, formatDateTime } from "../components/format";
import { itemActions } from "../components/item-actions";
import { newestLoad } from "../components/lists-loading";
import { displayName, ROLE_CHOICES, ROLE_LABEL } from "../components/people-format";
import { withRecentSignIn } from "../components/reauth";
import { saveSecurity } from "../components/settings-security";
import { asideCard, group, groupsSkeleton, inputRow, loadingAfterDelay, selectRow, twoColumns, whileLocked } from "../components/settings-rows";
import { changedFields } from "../components/settings-save";
import { confirmPasskeyRule, signInSwitches } from "../components/signin-rules";
import type { SettingsData } from "../components/settings-types";
import { avatar, busy, button, emptyState, errorMessage, notice, pageHead, showFieldError, toast } from "../components/ui";
import { h, replace } from "../dom";
import { icon } from "../icons";
import { forgetField } from "../idle";
import { href, type Screen } from "../router";
import { can, type Role, session } from "../session";

interface Person {
  id: string;
  email: string;
  name: string;
  role: Role;
  created_at: string;
  disabled_at: string | null;
  passkeys: number;
  /** 100 wrong codes in 30 days stopped emailed codes for this address. */
  codesBlocked: boolean;
  last_seen_at: string | null;
}

interface Invite {
  id: string;
  email: string;
  role: Role;
  delivery_status: "queued" | "sent" | "failed" | "printed";
  expires_at: string;
  created_at: string;
}

interface UsersData {
  users: Person[];
  invites: Invite[];
  /** Why this site sends no invites. Only the playground answers with it; it replaces the invite form. */
  invitesOff?: { title: string; text: string };
}

const ROLE_RIGHTS: [string, boolean, boolean, boolean][] = [
  ["Write and publish own posts", true, true, true],
  ["Edit others’ entries, pages, projects", true, true, false],
  ["Menus and theme", true, true, false],
  ["Settings, users, export, site versions", true, false, false],
];

/** `facts` stand under the name on a phone, where the columns that hold them are not shown. */
const personCell = (name: string, email: string, facts: string[]) =>
  h("span", { class: "ppl-person" }, avatar(name), h("span", { class: "ppl-person-text" }, h("span", { class: "ppl-person-name" }, name), name !== email ? h("span", { class: "ppl-person-email" }, email) : null, h("span", { class: "lists-phone" }, facts.join(" · "))));

const signsInWith = (count: number) => (count === 0 ? "Emailed code" : `${count} ${count === 1 ? "passkey" : "passkeys"}`);

/** Beside the role: a key for someone with a passkey, an envelope for someone who signs in by email only. */
function signInMark(passkeys: number): HTMLElement {
  const label = passkeys > 0 ? "Has a passkey" : "Signs in by email only";
  return h("span", { class: "ppl-role-mark", role: "img", "aria-label": label, title: label }, icon(passkeys > 0 ? "key" : "messages", 15));
}

function statusPill(person: Person): HTMLElement {
  if (person.disabled_at) return h("span", { class: ["pill", "pill-muted"] }, "Disabled");
  if (person.codesBlocked) return h("span", { class: ["pill", "pill-danger"] }, "Codes blocked");
  return h("span", { class: ["pill", "pill-ok"] }, "Active");
}

/** "Today 08:30", with the full date and time on hover. */
const lastSignIn = (iso: string): HTMLElement => h("time", { datetime: iso, title: formatDateTime(iso) }, clockDayTime(iso));

function personRow(person: Person): HTMLElement {
  const name = displayName(person);
  const isMe = person.id === session.me?.id;
  return h(
    "tr",
    {},
    h("td", {}, personCell(name, person.email, [ROLE_LABEL[person.role], signsInWith(person.passkeys), ...(person.last_seen_at ? [clockDayTime(person.last_seen_at)] : [])])),
    h("td", { class: "lists-wide" }, h("span", { class: "ppl-role" }, ROLE_LABEL[person.role], signInMark(person.passkeys))),
    h("td", { class: "lists-wide" }, signsInWith(person.passkeys)),
    h("td", { class: ["nowrap", "lists-wide"] }, person.last_seen_at ? lastSignIn(person.last_seen_at) : "—"),
    h("td", {}, statusPill(person)),
    h("td", { class: "end" }, isMe ? h("a", { class: "link", href: href("/account") }, "Your account") : h("a", { class: "link", href: href(`/users/${person.id}`), "aria-label": `Manage ${name}` }, "Manage")),
  );
}

const inviteStatus = (invite: Invite) => (invite.delivery_status === "failed" ? h("span", { class: ["pill", "pill-danger"] }, "Invite not delivered") : h("span", { class: ["pill", "pill-muted"] }, "Invited"));

/** Reads the people and invites again and draws only their table, so the invite form and an open question stay. */
type Reload = () => Promise<void>;
type RunAction = ReturnType<typeof itemActions>;
const inviteActions = (invite: Invite, area: HTMLElement, reload: Reload): RunAction => itemActions(`invite/${invite.id}`, area, reload);

async function resendInvite(invite: Invite, run: RunAction, control: HTMLButtonElement, reload: Reload): Promise<void> {
  await run(control, async () => {
    const result = await withRecentSignIn(() => api.post(`/invites/${invite.id}/resend`), "Sending an invite");
    if (!result) return;
    toast(`Invite sent again to ${invite.email}.`);
    await reload();
  });
}

async function cancelInvite(invite: Invite, run: RunAction, control: HTMLButtonElement, reload: Reload): Promise<void> {
  await run(control, async () => {
    try {
      await api.delete(`/invites/${invite.id}`);
      toast(`Invite to ${invite.email} cancelled.`);
    } catch (error) {
      // Accepted or cancelled since this list was drawn: the message says so, and the new list shows which.
      if (!(error instanceof ApiError && error.status === 409)) throw error;
      toast(error.message, "error");
    }
    await reload();
  });
}

function inviteRow(invite: Invite, reload: Reload): HTMLElement {
  const resend: HTMLButtonElement = button("Resend", () => void resendInvite(invite, run, resend, reload), { kind: "btn2", extraClass: "ppl-small-btn" });
  resend.setAttribute("aria-label", `Resend invite to ${invite.email}`);
  const cancel: HTMLButtonElement = button("Cancel", () => void cancelInvite(invite, run, cancel, reload), { kind: "btn-quiet", extraClass: "ppl-small-btn" });
  cancel.setAttribute("aria-label", `Cancel invite to ${invite.email}`);
  const row = h("tr", {}, h("td", {}, personCell(invite.email, invite.email, [ROLE_LABEL[invite.role]])), h("td", { class: "lists-wide" }, ROLE_LABEL[invite.role]), h("td", { class: "lists-wide" }, "—"), h("td", { class: "lists-wide" }, "—"), h("td", {}, inviteStatus(invite)), h("td", { class: "end" }, h("span", { class: "ppl-actions" }, resend, cancel)));
  const run = inviteActions(invite, row, reload);
  return row;
}

/** The red note under the table for an invite whose email did not go through. */
function failedInviteNote(invite: Invite, reload: Reload): HTMLElement {
  const resend: HTMLButtonElement = button("Resend invite", () => void resendInvite(invite, run, resend, reload));
  const note = h("div", { class: "ppl-failed", role: "alert" }, h("strong", {}, `${invite.email}’s invite wasn’t delivered.`), " The email could not be delivered. Check the address for a typo, then resend the invite.", h("span", { class: "ppl-failed-actions" }, resend));
  const run = inviteActions(invite, note, reload);
  return note;
}

function peopleTable(data: UsersData, reload: Reload): HTMLElement {
  const failed = data.invites.filter((invite) => invite.delivery_status === "failed");
  return h(
    "section",
    { class: ["panel", "panel-scroll", "lists-table", "ppl-table"], "aria-label": "People" },
    h(
      "table",
      { class: ["tbl", "tbl-bold-head"] },
      h("caption", { class: "vh" }, "People who can sign in"),
      h("thead", {}, h("tr", {}, ["Person", "Role", "Signs in with", "Last active", "Status"].map((title) => h("th", { scope: "col" }, title)), h("th", { scope: "col" }, h("span", { class: "vh" }, "Actions")))),
      h("tbody", {}, data.users.map(personRow), data.invites.map((invite) => inviteRow(invite, reload))),
    ),
    failed.map((invite) => failedInviteNote(invite, reload)),
  );
}

function inviteForm(reload: Reload): HTMLElement {
  const email = inputRow("Email address", undefined, "", { type: "email", placeholder: "name@example.com", autocomplete: "off", max: 254 });
  const role = selectRow("Role", undefined, "author", ROLE_CHOICES, "set-select-role");
  const send = button("Send invite", () => undefined, { type: "submit" });
  const form: HTMLFormElement = h(
    "form",
    {
      class: "set-group",
      "aria-label": "Invite someone",
      onsubmit: (event: SubmitEvent) => {
        event.preventDefault();
        if (!(email.input as HTMLInputElement).reportValidity()) return;
        const invited = { email: email.input.value.trim(), role: role.select.value };
        void busy(send, async () => {
          try {
            const result = await whileLocked([email.element, role.element], () => withRecentSignIn(() => api.post("/users/invite", invited), "Inviting someone"));
            if (!result) return;
            toast(`Invite sent to ${invited.email}.`);
            // On a page kept for copying another address may have been typed meanwhile.
            if (email.input.value.trim() === invited.email) {
              email.input.value = "";
              role.select.value = "author";
              forgetField(email.input);
              forgetField(role.select);
            }
            await reload();
          } catch (error) {
            if (!showFieldError(form, error, { email: email.input, role: role.select })) throw error;
          }
        });
      },
    },
    h("h2", { class: "set-group-title" }, "Invite someone"),
    h("div", { class: "set-card" }, email.element, role.element, h("div", { class: "set-row" }, h("span", { class: "set-hint" }, "Inviting needs a sign-in in the last 10 minutes."), send)),
    h("p", { class: "set-note" }, "The invite works once and lasts 24 hours."),
  );
  return form;
}

const invitesOffNote = ({ title, text }: { title: string; text: string }): HTMLElement =>
  h("section", { class: "set-group", "aria-label": "Invite someone" }, h("h2", { class: "set-group-title" }, "Invite someone"), h("div", { class: ["set-card", "ppl-invites-off"] }, icon("info", 20), h("p", {}, h("strong", {}, title), h("span", { class: "set-hint" }, text))));

/** The sign-in switches from Settings › Security, saved as soon as one changes. */
function signInRules(data: SettingsData): HTMLElement {
  const rules = signInSwitches(data.settings.security, "Off: once owners have a passkey, only that signs them in. Editors and authors can use emailed codes until they add a passkey.");
  for (const input of [rules.everyone, rules.ownerCodes]) input.dataset.savesAtOnce = "";
  const save = async (done: () => string) => {
    const wanted = changedFields<SettingsData["settings"]["security"]>(data.settings.security, rules.value());
    // From before the question, which reads the people first: a second change would ask or save over this one.
    rules.setBusy(true);
    try {
      if (wanted.requirePasskeys) {
        // The switches keep showing the stored rules until the owner has confirmed the new one.
        rules.show(data.settings.security);
        rules.setBusy(true);
        if (!(await confirmPasskeyRule())) return;
        rules.show({ ...data.settings.security, ...wanted });
        rules.setBusy(true);
      }
      const stored = await saveSecurity(data.settings.security, wanted);
      if (stored) {
        Object.assign(data.settings.security, stored);
        toast(done());
      }
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      // Shows what is stored: the new rules, or the old ones when the person cancels or the server refuses.
      rules.show(data.settings.security);
      rules.setBusy(false);
    }
  };
  rules.everyone.addEventListener("change", () => void save(() => (data.settings.security.requirePasskeys ? "Everyone must use a passkey." : "Editors and authors can sign in with emailed codes until they add a passkey.")));
  rules.ownerCodes.addEventListener("change", () => void save(() => (data.settings.security.ownerEmailCodes ? "Owners can sign in with emailed codes." : "Owners who have a passkey sign in with it only.")));
  return group("Sign-in rules", rules.rows);
}

function rolesCard(): HTMLElement {
  const mark = (allowed: boolean) => h("td", {}, allowed ? "✓" : "—");
  return h(
    "section",
    { class: ["set-aside-card", "ppl-roles"], "aria-label": "What each role can do" },
    h("h2", { class: "set-aside-title" }, "What each role can do"),
    h(
      "table",
      { class: ["tbl", "tbl-bold-head"] },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, h("span", { class: "vh" }, "Permission")), h("th", { scope: "col" }, "Owner"), h("th", { scope: "col" }, "Editor"), h("th", { scope: "col" }, "Author"))),
      h("tbody", {}, ROLE_RIGHTS.map(([right, owner, editor, author]) => h("tr", {}, h("td", {}, right), mark(owner), mark(editor), mark(author)))),
    ),
  );
}

function asideCards(): HTMLElement[] {
  return [
    rolesCard(),
    asideCard("There is always an owner", h("span", { class: "ppl-aside-text" }, "Kaku won’t change the role of, disable or remove the last owner. Trying shows:"), h("span", { class: "ppl-quote", role: "note" }, "“This person is the only owner, so this can’t change. Invite another owner first.”")),
    h("a", { class: "ppl-link-card", href: href("/account/security") }, h("span", { class: "ppl-link-card-text" }, h("strong", {}, "Your passkeys and sessions"), h("span", { class: "set-hint" }, "In Your account, for every role")), h("span", { "aria-hidden": "true" }, "→")),
  ];
}

const screen: Screen = {
  rail: "users",
  render({ isCurrent }) {
    if (!can("users")) return h("div", { class: "panels" }, pageHead("Users"), h("section", { class: "panel" }, emptyState("Only owners manage users", "Your own passkeys and sessions are in Your account.")));
    const holder = h("div", { class: "set-stack" });
    let table: HTMLElement | null = null;
    const inOrder = newestLoad();
    const reload: Reload = () =>
      inOrder(async (isNewest) => {
        // Nothing is read for a page left or kept for copying after its session.
        if (!isCurrent() || !session.me) return;
        try {
          const people = await api.get<UsersData>("/users");
          if (!isNewest() || !isCurrent() || !table) return;
          const next = peopleTable(people, reload);
          table.replaceWith(next);
          table = next;
        } catch (error) {
          if (isNewest() && isCurrent()) toast(errorMessage(error), "error");
        }
      });
    const stopLoading = loadingAfterDelay(holder, "Loading users", groupsSkeleton);
    Promise.all([api.get<UsersData>("/users"), api.get<SettingsData>("/settings")])
      .then(([people, settings]) => {
        stopLoading();
        if (!isCurrent()) return;
        table = peopleTable(people, reload);
        replace(holder, pageHead("Users"), twoColumns([table, people.invitesOff ? invitesOffNote(people.invitesOff) : inviteForm(reload), signInRules(settings)], asideCards(), { wide: true }));
      })
      .catch((error: unknown) => {
        stopLoading();
        replace(holder, pageHead("Users"), notice(errorMessage(error), "danger"));
      });
    return holder;
  },
};

export default screen;
