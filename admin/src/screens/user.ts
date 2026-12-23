// Manage a user at /users/:id (UserProfileEdit mockup): their public profile, role, disabling access,
// log out everywhere, their passkeys and their sign-ins, read only. Each access change needs a
// sign-in in the last 10 minutes, and the server refuses to leave the site without an active owner;
// that refusal shows above the panels. A profile save is recorded under the owner's name.

import { api, ApiError } from "../api";
import { formatDayMonth } from "../components/format";
import { displayName, firstName, passkeyDetail, ROLE_CHOICES } from "../components/people-format";
import { type ProfileData, type ProfileForm, profileForm } from "../components/people-profile";
import { signInSections } from "../components/people-signins";
import { withRecentSignIn } from "../components/reauth";
import { group, groupsSkeleton, loadingAfterDelay, rowButton, selectRow, twoColumns, valueRow } from "../components/settings-rows";
import { busy, button, confirmDialog, emptyState, errorMessage, linkButton, notice, pageHead, toast } from "../components/ui";
import { h, replace } from "../dom";
import { href, navigate, type Screen } from "../router";
import { can, type Role, session } from "../session";
import { leaveSignedOut } from "../shell";

interface ManagedUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  created_at: string;
  disabled_at: string | null;
}

interface Passkey {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

interface UserData {
  user: ManagedUser;
  passkeys: Passkey[];
  sessions: number;
  codesBlocked: boolean;
}

/** Where refusals such as "the only owner" show, above the panels. */
let problemBox: HTMLElement | null = null;
let roleChanged = false;
let profile: ProfileForm | null = null;

const showProblem = (error: unknown) => problemBox?.replaceChildren(notice(errorMessage(error), "danger", "warning"));

/** Runs a change; the server's refusal (last owner, missing passkey) shows above the panels. */
async function change(control: HTMLButtonElement | null, reason: string, action: () => Promise<unknown>, done: string): Promise<boolean> {
  problemBox?.replaceChildren();
  // The button is off only while the server works. Behind the "Confirm it's you" dialog the page is
  // inert already, and the button looks as it does before the click.
  const run = async () => {
    if (control) control.disabled = true;
    try {
      return await action();
    } finally {
      if (control) control.disabled = false;
    }
  };
  const result = await busy(null, async () => {
    try {
      return await withRecentSignIn(run, reason);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return void showProblem(error);
      throw error;
    }
  });
  if (!result) return false;
  toast(done);
  return true;
}

/**
 * After a change that ended the person's sessions. Your own row opens by its address, and then this
 * browser is signed out as well, so every tab leaves the admin.
 */
const afterSessionsEnded = (id: string) => (id === session.me?.id ? void leaveSignedOut() : reloadUser(id));

const reloadUser = (id: string) => void navigate(`/users/${id}`, { replace: true });

/** Shown only while 100 wrong codes in 30 days keep emailed codes off for this address. */
function blockedCodesRow(user: ManagedUser): HTMLElement {
  const allow: HTMLButtonElement = rowButton("Allow codes again", () =>
    void change(allow, "Allowing codes again", () => api.post(`/users/${user.id}/allow-codes`), "Emailed codes work again.").then((done) => done && reloadUser(user.id)),
  );
  return valueRow(
    h("span", { class: "ppl-blocked" }, "Emailed codes", h("span", { class: ["pill", "pill-danger"] }, "Blocked")),
    `Someone entered 100 wrong codes for this address in 30 days. If ${firstName(user)} didn’t, allow codes again and ask them to add a passkey.`,
    allow,
  );
}

function accessGroup(data: UserData, role: ReturnType<typeof selectRow>): HTMLElement {
  const { user, sessions } = data;
  const first = firstName(user);
  const disabled = user.disabled_at !== null;
  const toggleAccess: HTMLButtonElement = rowButton(
    disabled ? "Turn access back on" : "Disable",
    () =>
      void (async () => {
        if (!disabled && !(await confirmDialog({ title: `Disable ${displayName(user)}?`, text: `${first} can’t sign in until you turn access back on, and every session ends now.`, confirm: "Disable", danger: true }))) return;
        if (await change(toggleAccess, disabled ? "Turning access back on" : "Disabling someone", () => api.put(`/users/${user.id}`, { disabled: !disabled }), disabled ? "Access is back on." : `${first} can no longer sign in.`)) afterSessionsEnded(user.id);
      })(),
    { danger: !disabled },
  );
  const logOut: HTMLButtonElement = rowButton("Log out everywhere", () =>
    void change(logOut, "Logging someone out", () => api.post(`/users/${user.id}/log-out-everywhere`), `${first} is logged out everywhere.`).then((done) => done && afterSessionsEnded(user.id)),
  );
  return group("Access", [
    role.element,
    data.codesBlocked ? blockedCodesRow(user) : null,
    valueRow("Disable access", disabled ? `${first} can’t sign in. Turning access back on lets them sign in again.` : `${first} can’t sign in until you turn access back on. Ends every session now.`, toggleAccess),
    valueRow("Log out everywhere", `Ends ${first}’s ${sessions} ${sessions === 1 ? "session" : "sessions"}`, logOut),
  ]);
}

function passkeysGroup(data: UserData): HTMLElement {
  const { user, passkeys } = data;
  const first = firstName(user);
  const rows = passkeys.map((passkey) => {
    const label = passkey.label || "Passkey";
    const remove: HTMLButtonElement = rowButton(
      "Remove",
      () =>
        void (async () => {
          if (!(await confirmDialog({ title: `Remove passkey ${label}?`, text: `${first} can no longer sign in with it.`, confirm: "Remove", danger: true }))) return;
          if (await change(remove, "Removing a passkey", () => api.delete(`/users/${user.id}/passkeys/${passkey.id}`), "Passkey removed.")) afterSessionsEnded(user.id);
        })(),
      { danger: true, ariaLabel: `Remove passkey ${label}` },
    );
    return valueRow(label, passkeyDetail(passkey), remove);
  });
  return group("Passkeys", rows.length ? rows : [valueRow("No passkeys", `${first} signs in with an emailed code.`, "")], `Emailed codes stop once ${first} has a passkey. If they lose every passkey, remove them here: ${first} then signs in with an emailed code and must add a new one.`);
}

/** Saves the profile first; a refused field stops the save there, before any role change. */
async function saveProfile(save: HTMLButtonElement, userId: string, form: ProfileForm): Promise<boolean> {
  if (form.bioOver()) return (form.focusBio(), false);
  const saved = await busy(save, async () => {
    try {
      await api.put(`/users/${encodeURIComponent(userId)}/profile`, form.read());
      return true;
    } catch (error) {
      if (form.showError(error)) return false;
      throw error;
    }
  });
  return saved === true;
}

function draw(holder: HTMLElement, data: UserData, profileData: ProfileData): void {
  const { user } = data;
  const first = firstName(user);
  const role = selectRow("Role", `Changing the role ends ${first}’s sessions`, user.role, ROLE_CHOICES, "set-select-role");
  role.select.addEventListener("change", () => (roleChanged = role.select.value !== user.role));
  const form = profileForm(profileData, { firstName: first, showsSiteLinksNote: false, onChange: () => undefined });
  profile = form;
  const save: HTMLButtonElement = button("Save changes", () =>
    void (async () => {
      if (!roleChanged && !form.changed()) return void toast("Nothing to save.");
      if (form.changed() && !(await saveProfile(save, user.id, form))) return;
      profile = null;
      if (!roleChanged) return void (toast("Saved."), reloadUser(user.id));
      const done = await change(save, "Changing someone’s role", () => api.put(`/users/${user.id}`, { role: role.select.value }), `Role saved. ${first}’s sessions have ended.`);
      if (!done) return;
      roleChanged = false;
      afterSessionsEnded(user.id);
    })(),
  );
  problemBox = h("div", { class: "ppl-problem", "aria-live": "polite" });
  replace(
    holder,
    h("a", { class: "ppl-back", href: href("/users") }, "← Users"),
    pageHead(displayName(user), { kicker: `${user.email} · joined ${formatDayMonth(user.created_at)}`, actions: [linkButton("Cancel", "/users", { kind: "btn2" }), save] }),
    problemBox,
    twoColumns([...form.groups, accessGroup(data, role), passkeysGroup(data), ...signInSections({ userId: user.id, role: user.role, firstName: first }, `Read only. ${first} sees the same lists on the Security tab of Your account.`)], [], { wide: true }),
  );
}

const screen: Screen = {
  rail: "users",
  leaveWarning: () => (roleChanged || profile?.changed() ? "Your changes are not saved. Leave without saving?" : null),
  render({ params }) {
    roleChanged = false;
    profile = null;
    if (!can("users")) return h("div", { class: "panels" }, pageHead("Manage a user"), h("section", { class: "panel" }, emptyState("Only owners manage users", "Your own passkeys and sessions are in Your account.")));
    const holder = h("div", { class: "set-stack" });
    const stopLoading = loadingAfterDelay(holder, "Loading this person", groupsSkeleton);
    const id = encodeURIComponent(params.id ?? "");
    Promise.all([api.get<UserData>(`/users/${id}`), api.get<{ profile: ProfileData }>(`/users/${id}/profile`)])
      .then(([data, { profile: profileData }]) => {
        stopLoading();
        draw(holder, data, profileData);
      })
      .catch((error: unknown) => {
        stopLoading();
        const missing = error instanceof ApiError && error.status === 404;
        replace(holder, h("a", { class: "ppl-back", href: href("/users") }, "← Users"), pageHead("Manage a user"), missing ? h("section", { class: "panel" }, emptyState("No such person", "They may have been removed. Go back to Users.")) : notice(errorMessage(error), "danger"));
      });
    return holder;
  },
};

export default screen;
