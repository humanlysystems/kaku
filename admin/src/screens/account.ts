// Your account › Profile at /account (Account mockup), for every role: the public profile, the
// sign-in email and the admin's colours. Passkeys, sessions and sign-ins are on the Security tab
// (account-security.ts). A new email takes effect only from the link mailed to it
// (src/auth/email-change.ts).

import { api } from "../api";
import { saveColours } from "../components/colour-switch";
import { ACCOUNT_SECURITY_PATH, accountHead } from "../components/people-account";
import { type ProfileData, profileForm } from "../components/people-profile";
import { withRecentSignIn } from "../components/reauth";
import { group, groupsSkeleton, inputRow, loadingAfterDelay, twoColumns, whileLocked } from "../components/settings-rows";
import { busy, button, errorMessage, notice, pageHead, showFieldError, toast } from "../components/ui";
import { h, replace, uid } from "../dom";
import { icon, type IconName } from "../icons";
import { navigate, navigateFromHere, screenGuard, type Screen } from "../router";
import { type AdminTheme, applyTheme, changeMe, currentTheme, session } from "../session";
import { redrawRail, refreshRail } from "../shell";

const COLOURS: { value: AdminTheme; label: string; icon: IconName }[] = [
  { value: "light", label: "Light", icon: "light" },
  { value: "dark", label: "Dark", icon: "dark" },
  { value: "auto", label: "Automatic", icon: "auto" },
];

let unsaved: () => boolean = () => false;

/** Light, Dark or Automatic, saved to the person's account as soon as it is picked, so it follows them. */
function coloursGroup(): HTMLElement {
  const labelId = uid("colours");
  const name = uid("colours");
  const current = currentTheme();
  const choose = async (theme: AdminTheme) => {
    applyTheme(theme);
    if (session.me) session.me.adminTheme = theme;
    // The rail's colour switch shows the choice too.
    redrawRail();
    await saveColours(theme);
  };
  const choices = h(
    "div",
    { class: ["seg", "acc-colours"], role: "radiogroup", "aria-labelledby": labelId },
    COLOURS.map((choice) => h("label", {}, h("input", { type: "radio", name, value: choice.value, checked: choice.value === current, onchange: () => void choose(choice.value) }), h("span", { class: "acc-colour" }, icon(choice.icon, 14, 1.8), choice.label))),
  );
  return group("Admin colours", [
    h("div", { class: "set-row" }, h("span", { class: "set-label", id: labelId }, h("span", {}, "Colours"), h("span", { class: "set-hint" }, "Saved to your account, so they follow you to other devices. Automatic follows each device’s setting.")), choices),
  ]);
}

/** Asks for the new address; it changes only once the link mailed to it is opened. */
async function requestEmailChange(holder: HTMLElement, field: HTMLInputElement, newEmail: string): Promise<boolean> {
  try {
    const requested = await whileLocked(holder, () => withRecentSignIn(() => api.post("/account/email", { email: newEmail }), "Changing your sign-in email"));
    if (!requested) return false;
  } catch (error) {
    if (showFieldError(holder, error, { email: field })) return false;
    throw error;
  }
  // Someone who stayed to copy after their session ended keeps the address they typed.
  if (session.me) field.value = session.me.email;
  return true;
}

function draw(holder: HTMLElement, profile: ProfileData): void {
  const me = session.me!;
  let emailChanged = false;
  const email = inputRow("Email", "Where sign-in codes and alerts go. Never shown on the site.", me.email, { type: "email", max: 254, autocomplete: "email" });
  email.input.addEventListener("input", () => (emailChanged = email.input.value.trim().toLowerCase() !== me.email.toLowerCase()));
  const form = profileForm(profile, { afterName: email.element, showsSiteLinksNote: me.role === "owner", onChange: () => undefined });
  unsaved = () => form.changed() || emailChanged;
  const save: HTMLButtonElement = button("Save changes", () =>
    void busy(save, async () => {
      // The counter already says why; the server refuses it too.
      if (form.bioOver()) return void form.focusBio();
      const go = navigateFromHere();
      const stillHere = screenGuard();
      // What is saved is what the form held when Save changes was pressed, with the photo on its way.
      if (!(await whileLocked(holder, form.photoReady)) || !stillHere()) return;
      const wanted = form.read();
      // An emptied address is sent as well: the server says what is wrong with it.
      const newEmail = emailChanged ? email.input.value.trim().toLowerCase() : null;
      if (form.changed()) {
        try {
          await whileLocked(holder, () => api.put("/me/profile", wanted));
        } catch (error) {
          if (form.showError(error)) return;
          throw error;
        }
        // The email change that follows can still be refused or cancelled, and the form then stays.
        form.savedAs(wanted);
        changeMe("name", wanted.name, true);
        await whileLocked(holder, refreshRail);
      }
      // Someone who left meanwhile was asked about the unsaved address and gave it up.
      if (newEmail !== null && !stillHere()) return;
      if (newEmail !== null && !(await requestEmailChange(holder, email.input as HTMLInputElement, newEmail))) return;
      toast(newEmail !== null ? `Saved. Open the link we sent to ${newEmail} to finish changing your email.` : "Saved.");
      if (!stillHere()) return;
      // Drawn again from what the server stored, so the form's starting point is the saved profile.
      unsaved = () => false;
      void go("/account", { replace: true });
    }),
  );
  replace(holder, ...accountHead("profile", [save]), twoColumns([...form.groups, coloursGroup()]));
}

const screen: Screen = {
  rail: "account",
  leaveWarning: () => (unsaved() ? "Your changes are not saved. Leave without saving?" : null),
  render({ query, isCurrent }) {
    unsaved = () => false;
    const holder = h("div", { class: "set-stack" });
    if (!session.me) return holder;
    // An invite lands on /account?add-passkey=1 (ADD_PASSKEY_PATH); adding a passkey is on the Security tab.
    if (query.get("add-passkey") === "1") {
      void navigate(`${ACCOUNT_SECURITY_PATH}?add-passkey=1`, { replace: true });
      return holder;
    }
    const stopLoading = loadingAfterDelay(holder, "Loading your account", groupsSkeleton);
    api
      .get<{ profile: ProfileData }>("/me/profile")
      .then(({ profile }) => {
        stopLoading();
        if (isCurrent()) draw(holder, profile);
      })
      .catch((error: unknown) => {
        stopLoading();
        replace(holder, pageHead("Your account"), notice(errorMessage(error), "danger"));
      });
    return holder;
  },
};

export default screen;
