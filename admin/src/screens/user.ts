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
import { group, groupsSkeleton, loadingAfterDelay, rowButton, selectRow, twoColumns, valueRow, whileLocked } from "../components/settings-rows";
import { busy, button, confirmDialog, emptyState, errorMessage, linkButton, notice, pageHead, showProblem, toast } from "../components/ui";
import { h, replace } from "../dom";
import { href, navigateFromHere, router, screenGuard, type Navigate, type Screen } from "../router";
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
/** The screen (router.opened) a change is under way on, its confirmation included, or -1. */
let changingOn = -1;

/**
 * Runs one change of the open screen at a time; a second one meanwhile does nothing. The buttons are on again
 * while the last sign-in is looked up, just before the "Confirm it's you" dialog, and can be pressed then.
 */
async function oneAtATime<T>(step: () => Promise<T>): Promise<T | null> {
  const screenNow = router.opened;
  if (changingOn === screenNow) return null;
  changingOn = screenNow;
  try {
    return await step();
  } finally {
    if (changingOn === screenNow) changingOn = -1;
  }
}

/**
 * Runs a change and resolves to the way to draw this person again, or to null when nothing changed.
 * The server's refusal (last owner, missing passkey) shows above the panels.
 */
const change = (...parts: Parameters<typeof runChange>): Promise<Navigate | null> => oneAtATime(() => runChange(...parts));

/** A change that is already the only one, as a step of Save changes is. */
async function runChange(control: HTMLButtonElement | null, reason: string, action: () => Promise<unknown>, done: string): Promise<Navigate | null> {
  const go = navigateFromHere();
  // This person's own: another person's page may be open by the time the server answers.
  const problems = problemBox;
  problems?.replaceChildren();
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
      if (problems && error instanceof ApiError && error.status === 409) return void showProblem(problems, error);
      throw error;
    }
  });
  if (!result) return null;
  toast(done);
  return go;
}

/**
 * After a change that ended the person's sessions. Your own row opens by its address, and then this
 * browser is signed out as well, so every tab leaves the admin, also when another screen is open by now.
 */
const afterSessionsEnded = (id: string, go: Navigate) => (id === session.me?.id ? void leaveSignedOut() : reloadUser(id, go));

const reloadUser = (id: string, go: Navigate) => void go(`/users/${id}`, { replace: true });

/** Shown only while 100 wrong codes in 30 days keep emailed codes off for this address. */
function blockedCodesRow(user: ManagedUser): HTMLElement {
  const allow: HTMLButtonElement = rowButton("Allow codes again", () =>
    void change(allow, "Allowing codes again", () => api.post(`/users/${user.id}/allow-codes`), "Emailed codes work again.").then((go) => go && reloadUser(user.id, go)),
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
      // The question counts as the change: another one that ends meanwhile would draw the screen again and close it.
      void oneAtATime(async () => {
        if (!disabled && !(await confirmDialog({ title: `Disable ${displayName(user)}?`, text: `${first} can’t sign in until you turn access back on, and every session ends now.`, confirm: "Disable", danger: true }))) return;
        const go = await runChange(toggleAccess, disabled ? "Turning access back on" : "Disabling someone", () => api.put(`/users/${user.id}`, { disabled: !disabled }), disabled ? "Access is back on." : `${first} can no longer sign in.`);
        if (go) afterSessionsEnded(user.id, go);
      }),
    { danger: !disabled },
  );
  const logOut: HTMLButtonElement = rowButton("Log out everywhere", () =>
    void change(logOut, "Logging someone out", () => api.post(`/users/${user.id}/log-out-everywhere`), `${first} is logged out everywhere.`).then((go) => go && afterSessionsEnded(user.id, go)),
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
        void oneAtATime(async () => {
          if (!(await confirmDialog({ title: `Remove passkey ${label}?`, text: `${first} can no longer sign in with it.`, confirm: "Remove", danger: true }))) return;
          const go = await runChange(remove, "Removing a passkey", () => api.delete(`/users/${user.id}/passkeys/${passkey.id}`), "Passkey removed.");
          if (go) afterSessionsEnded(user.id, go);
        }),
      { danger: true, ariaLabel: `Remove passkey ${label}` },
    );
    return valueRow(label, passkeyDetail(passkey), remove);
  });
  return group("Passkeys", rows.length ? rows : [valueRow("No passkeys", `${first} signs in with an emailed code.`, "")], user.role === "owner"
    ? `Emailed codes stop once ${first} has a passkey, unless they are on for owners in Settings › Security. An owner’s last passkey can be removed only while they are on.`
    : `Emailed codes stop once ${first} has a passkey. If they lose every passkey, remove them here: ${first} then signs in with an emailed code and must add a new one.`);
}

/** Saves the profile first; a refused field stops the save there, before any role change. */
async function saveProfile(holder: HTMLElement, save: HTMLButtonElement, userId: string, form: ProfileForm): Promise<boolean> {
  if (form.bioOver()) return (form.focusBio(), false);
  const saved = await busy(save, async () => {
    try {
      const wanted = form.read();
      await whileLocked(holder, () => api.put(`/users/${encodeURIComponent(userId)}/profile`, wanted));
      // The role change that follows can still be refused or cancelled, and the form then stays.
      form.savedAs(wanted);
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
    void oneAtATime(async () => {
      if (!roleChanged && !form.changed()) return void toast("Nothing to save.");
      const stillHere = screenGuard();
      const go = navigateFromHere();
      // What is saved is what the form held when Save changes was pressed, with the photo on its way.
      if (!(await whileLocked(holder, form.photoReady)) || !stillHere()) return;
      const wantedRole = roleChanged ? role.select.value : null;
      if (form.changed() && !(await saveProfile(holder, save, user.id, form))) return;
      if (!stillHere()) return;
      if (!wantedRole) {
        profile = null;
        toast("Saved.");
        return reloadUser(user.id, go);
      }
      const changed = await whileLocked(holder, () => runChange(save, "Changing someone’s role", () => api.put(`/users/${user.id}`, { role: wantedRole }), `Role saved. ${first}’s sessions have ended.`));
      if (!changed) return;
      // Someone else's form may be open by now, with changes of its own.
      if (stillHere()) {
        profile = null;
        roleChanged = false;
      }
      afterSessionsEnded(user.id, changed);
    }),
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
  render({ params, isCurrent }) {
    roleChanged = false;
    profile = null;
    if (!can("users")) return h("div", { class: "panels" }, pageHead("Manage a user"), h("section", { class: "panel" }, emptyState("Only owners manage users", "Your own passkeys and sessions are in Your account.")));
    const holder = h("div", { class: "set-stack" });
    const stopLoading = loadingAfterDelay(holder, "Loading this person", groupsSkeleton);
    const id = encodeURIComponent(params.id ?? "");
    Promise.all([api.get<UserData>(`/users/${id}`), api.get<{ profile: ProfileData }>(`/users/${id}/profile`)])
      .then(([data, { profile: profileData }]) => {
        stopLoading();
        // An answer for a person already left must not stand in for the one open now.
        if (isCurrent()) draw(holder, data, profileData);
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
