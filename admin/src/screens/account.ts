// Your account at /account (Account mockup), for every role: name, sign-in email, passkeys, where
// you are signed in, and the admin's colours. A new email takes effect only from the link mailed to
// it (src/auth/email-change.ts). Someone who must add a passkey lands here with the add-a-passkey
// panel first (from ?add-passkey=1 or the session), and the rest of the admin waits until they do.

import { api } from "../api";
import { ago } from "../components/format";
import { agentLine, describeAgent, displayName, passkeyDetail, ROLE_LABEL } from "../components/people-format";
import { withRecentSignIn } from "../components/reauth";
import { actionRow, group, groupsSkeleton, inputRow, loadingAfterDelay, rowButton, twoColumns, valueRow } from "../components/settings-rows";
import { busy, button, confirmDialog, errorMessage, notice, pageHead, showFieldError, toast } from "../components/ui";
import { h, replace, uid } from "../dom";
import { icon, type IconName } from "../icons";
import { navigate, type Screen } from "../router";
import { type AdminTheme, applyTheme, loadMe, session } from "../session";
import { refreshRail } from "../shell";
import { createPasskey, passkeysSupported } from "../webauthn";

interface Passkey {
  id: string;
  label: string;
  algorithm: number;
  created_at: string;
  last_used_at: string | null;
}

interface SignedInSession {
  id: string;
  created_at: string;
  last_seen_at: string;
  user_agent: string;
  ip_prefix: string;
  method: string;
  current: boolean;
}

const COLOURS: { value: AdminTheme; label: string; icon: IconName }[] = [
  { value: "light", label: "Light", icon: "light" },
  { value: "dark", label: "Dark", icon: "dark" },
  { value: "auto", label: "Automatic", icon: "auto" },
];

let nameChanged = false;
let emailChanged = false;

/** Redraws the rail. Someone who must add a passkey may not read the rail's counts yet, so it waits. */
const refreshRailIfAllowed = async (): Promise<void> => {
  if (!session.mustAddPasskey) await refreshRail();
};
const reloadAccount = () => void navigate("/account", { replace: true });

/** Makes a passkey on this device and stores it, then refreshes what the admin knows about the person. */
async function addPasskey(control: HTMLButtonElement): Promise<void> {
  await busy(control, async () => {
    const result = await withRecentSignIn(async () => {
      const options = await api.post<Parameters<typeof createPasskey>[0]>("/me/passkeys/options");
      const credential = await createPasskey(options);
      // The device name from this browser labels the passkey, such as "iPhone" or "Mac".
      await api.post("/me/passkeys", { credential, label: describeAgent(navigator.userAgent).device });
    }, "Adding a passkey");
    if (!result) return;
    await loadMe();
    await refreshRail();
    toast("Passkey added.");
    reloadAccount();
  });
}

/** The panel that comes first when the person has to add a passkey before anything else. */
function mustAddPanel(addButton: HTMLButtonElement): HTMLElement {
  const isOwner = session.me?.role === "owner";
  const text = isOwner
    ? "A new owner has 7 days from their first sign-in. After that, signing in needs a passkey. If you lose every passkey, someone with access to the Cloudflare account runs npx kaku reset-owner to get a one-time invite."
    : "You signed in with an emailed code and have no passkey on this account. Add one to keep using the admin.";
  return h("div", { class: "acc-must-add", role: "status" }, h("strong", {}, "Add a passkey"), h("span", {}, text), addButton);
}

function passkeysGroup(passkeys: Passkey[], addButton: HTMLButtonElement): HTMLElement {
  const rows = passkeys.map((passkey) => {
    const label = passkey.label || "Passkey";
    const remove: HTMLButtonElement = rowButton(
      "Remove",
      () =>
        void (async () => {
          if (!(await confirmDialog({ title: `Remove passkey ${label}?`, text: "You can no longer sign in with it. Kaku emails you about the change.", confirm: "Remove", danger: true }))) return;
          await busy(remove, async () => {
            // The server refuses an owner's last passkey; busy shows its message.
            const result = await withRecentSignIn(() => api.delete(`/me/passkeys/${passkey.id}`), "Removing a passkey");
            if (!result) return;
            await loadMe();
            toast("Passkey removed.");
            reloadAccount();
          });
        })(),
      { danger: true, ariaLabel: `Remove passkey ${label}` },
    );
    return valueRow(label, passkeyDetail(passkey), remove);
  });
  return group(
    "Passkeys",
    [...rows, actionRow(h("span", { class: "set-hint" }, passkeysSupported() ? "Adding a passkey needs a sign-in in the last 10 minutes." : "This browser can’t make passkeys. Try another browser or device."), addButton)],
    session.me?.role === "owner"
      ? "Kaku won’t remove an owner’s last passkey. Owners sign in with passkeys only, unless emailed codes for owners are turned on in Settings › Security."
      : "Emailed codes stop once you have a passkey. If you lose it, ask an owner to remove it, then sign in with an emailed code.",
  );
}

function sessionRow(item: SignedInSession): HTMLElement {
  const where = [agentLine(item.user_agent), item.ip_prefix, item.current ? "now" : ago(item.last_seen_at)].filter(Boolean).join(" · ");
  const name = item.current ? "This browser" : describeAgent(item.user_agent).device;
  if (item.current) return valueRow(name, where, h("span", { class: "set-hint" }, "This session"));
  const signOut: HTMLButtonElement = rowButton(
    "Sign out",
    () =>
      void busy(signOut, async () => {
        await api.delete(`/me/sessions/${item.id}`);
        toast(`Signed out ${name}.`);
        reloadAccount();
      }),
    { ariaLabel: `Sign out ${name}` },
  );
  return valueRow(name, where, signOut);
}

function sessionsGroup(sessions: SignedInSession[]): HTMLElement {
  const others = sessions.filter((item) => !item.current);
  const everywhereElse: HTMLButtonElement = rowButton("Sign out everywhere else", () =>
    void busy(everywhereElse, async () => {
      await Promise.all(others.map((item) => api.delete(`/me/sessions/${item.id}`)));
      toast("Signed out everywhere else.");
      reloadAccount();
    }),
  );
  everywhereElse.disabled = others.length === 0;
  return group("Signed in on", [...sessions.map(sessionRow), actionRow(h("span"), everywhereElse)]);
}

/** Light, Dark or Automatic, saved to the person's account so it follows them. */
function coloursGroup(): HTMLElement {
  const labelId = uid("colours");
  const name = uid("colours");
  const current = session.me?.adminTheme ?? "auto";
  const choose = async (theme: AdminTheme) => {
    if (!session.me) return;
    session.me.adminTheme = theme;
    applyTheme(theme);
    try {
      await api.put("/me", { name: session.me.name, adminTheme: theme });
      await refreshRailIfAllowed();
    } catch (error) {
      toast(errorMessage(error), "error");
    }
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

function draw(holder: HTMLElement, passkeys: Passkey[], sessions: SignedInSession[], addFirst: boolean): void {
  const me = session.me!;
  const nameField = inputRow("Name", "Shown on your posts", me.name, { max: 100, autocomplete: "name" });
  const emailField = inputRow("Email", "Where sign-in codes and alerts go", me.email, { type: "email", max: 254, autocomplete: "email" });
  nameField.input.addEventListener("input", () => (nameChanged = nameField.input.value.trim() !== me.name));
  emailField.input.addEventListener("input", () => (emailChanged = emailField.input.value.trim().toLowerCase() !== me.email.toLowerCase()));
  const addButton: HTMLButtonElement = button("Add a passkey", () => void addPasskey(addButton), { disabled: !passkeysSupported() });
  const save: HTMLButtonElement = button("Save changes", () =>
    void busy(save, async () => {
      const name = nameField.input.value.trim();
      const newEmail = emailField.input.value.trim().toLowerCase();
      try {
        await api.put("/me", { name, adminTheme: me.adminTheme });
      } catch (error) {
        if (showFieldError(holder, error, { name: nameField.input })) return;
        throw error;
      }
      me.name = name;
      nameChanged = false;
      await refreshRailIfAllowed();
      if (!emailChanged) return toast("Saved.");
      // The address changes only once the link mailed to it is opened, so the field goes back to the
      // current one and the toast says where to look.
      try {
        const requested = await withRecentSignIn(() => api.post("/account/email", { email: newEmail }), "Changing your sign-in email");
        if (!requested) return;
      } catch (error) {
        if (showFieldError(holder, error, { email: emailField.input })) return;
        throw error;
      }
      emailField.input.value = me.email;
      emailChanged = false;
      toast(`Saved. Open the link we sent to ${newEmail} to finish changing your email.`);
    }),
  );
  const profile = group("Profile", [nameField.element, emailField.element]);
  const main = addFirst ? [mustAddPanel(addButton), profile, passkeysGroup(passkeys, addButton)] : [profile, passkeysGroup(passkeys, addButton)];
  replace(holder, pageHead("Your account", { kicker: `${displayName(me)} · ${ROLE_LABEL[me.role]}`, actions: [save] }), twoColumns([...main, sessionsGroup(sessions), coloursGroup()]));
  if (addFirst) addButton.focus();
}

const screen: Screen = {
  rail: "account",
  leaveWarning: () => (nameChanged || emailChanged ? "Your changes are not saved. Leave without saving?" : null),
  render({ query }) {
    nameChanged = false;
    emailChanged = false;
    const holder = h("div", { class: "set-stack" });
    if (!session.me) return holder;
    const addFirst = session.mustAddPasskey || query.get("add-passkey") === "1";
    const stopLoading = loadingAfterDelay(holder, "Loading your account", groupsSkeleton);
    // Someone who must add a passkey may not list sessions yet; that list waits until they have one.
    const sessionsLoad = session.mustAddPasskey ? Promise.resolve({ sessions: [] as SignedInSession[] }) : api.get<{ sessions: SignedInSession[] }>("/me/sessions");
    Promise.all([api.get<{ passkeys: Passkey[] }>("/me/passkeys"), sessionsLoad])
      .then(([passkeys, sessions]) => {
        stopLoading();
        draw(holder, passkeys.passkeys, sessions.sessions, addFirst);
      })
      .catch((error: unknown) => {
        stopLoading();
        replace(holder, pageHead("Your account"), notice(errorMessage(error), "danger"));
      });
    return holder;
  },
};

export default screen;
