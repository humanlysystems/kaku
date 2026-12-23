// Your account › Security at /account/security (AccountSecurity and AccountSecurityEditor mockups),
// for every role: passkeys, where you are signed in, recent sign-ins and refused tries from the audit
// log, and "Not you?". A new person lands here from their invite with the add-a-passkey panel first
// (?add-passkey=1). Someone who must add one never gets this far: the passkey step (passkey-step.ts)
// comes before every screen.

import { api } from "../api";
import { registerPasskey } from "../components/add-passkey";
import { ago } from "../components/format";
import { ACCOUNT_SECURITY_PATH, accountHead } from "../components/people-account";
import { agentLine, describeAgent, passkeyDetail } from "../components/people-format";
import { signInSections } from "../components/people-signins";
import { withRecentSignIn } from "../components/reauth";
import { actionRow, group, groupsSkeleton, loadingAfterDelay, rowButton, twoColumns, valueRow } from "../components/settings-rows";
import { busy, button, confirmDialog, errorMessage, notice, pageHead, toast } from "../components/ui";
import { h, replace } from "../dom";
import { navigate, type Screen } from "../router";
import { loadMe, session } from "../session";
import { refreshRail } from "../shell";
import { passkeysSupported } from "../webauthn";

interface Passkey {
  id: string;
  label: string;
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

const reloadSecurity = () => void navigate(ACCOUNT_SECURITY_PATH, { replace: true });

/** Makes a passkey on this device and stores it, then refreshes what the admin knows about the person. */
async function addPasskey(control: HTMLButtonElement): Promise<void> {
  await busy(control, async () => {
    if (!(await registerPasskey())) return;
    await loadMe();
    await refreshRail();
    toast("Passkey added.");
    reloadSecurity();
  });
}

/** The panel that comes first for someone who has just accepted an invite. */
function mustAddPanel(addButton: HTMLButtonElement): HTMLElement {
  const isOwner = session.me?.role === "owner";
  const text = isOwner
    ? "A new owner has 7 days from their first sign-in. After that, you add a passkey before anything else opens. If you lose every passkey, someone with access to the Cloudflare account runs npx kaku reset-owner to get a one-time invite."
    : "Add one now to sign in with your fingerprint, face or screen lock. Until you do, sign in with an emailed code.";
  return h("div", { class: "acc-must-add", role: "status" }, h("strong", {}, "Add a passkey"), h("span", {}, text), addButton);
}

/** Passkeys only is true for an owner who has one; before that an emailed code still signs them in. */
const ownerNote = (hasPasskey: boolean): string =>
  `Kaku won’t remove an owner’s last passkey. ${hasPasskey ? "Owners sign in with passkeys only" : "Once you have one, only passkeys sign you in"}, unless emailed codes for owners are turned on in Settings › Security.`;

const EDITOR_NOTE = "Emailed codes stopped when you added a passkey. If you lose every passkey, an owner removes them under Users, and you sign in with an emailed code and add a new passkey straight away.";
const EDITOR_NOTE_NO_PASSKEY = "Emailed codes stop once you have a passkey. If you lose it, ask an owner to remove it, then sign in with an emailed code.";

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
            reloadSecurity();
          });
        })(),
      { danger: true, ariaLabel: `Remove passkey ${label}` },
    );
    return valueRow(label, passkeyDetail(passkey), remove);
  });
  const hint = passkeysSupported() ? "Adding a passkey needs a sign-in in the last 10 minutes." : "This browser can’t make passkeys. Try another browser or device.";
  const note = session.me?.role === "owner" ? ownerNote(passkeys.length > 0) : passkeys.length ? EDITOR_NOTE : EDITOR_NOTE_NO_PASSKEY;
  return group("Passkeys", [...rows, actionRow(h("span", { class: "set-hint" }, hint), addButton)], note);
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
        reloadSecurity();
      }),
    { ariaLabel: `Sign out ${name}` },
  );
  return valueRow(name, where, signOut);
}

/** Ends every other session; it also cancels an email change asked for by someone who has logged out since. */
function endOthersButton(): HTMLButtonElement {
  const control: HTMLButtonElement = rowButton("Sign out everywhere else", () =>
    void busy(control, async () => {
      await api.post("/me/sessions/end-others");
      toast("Signed out everywhere else.");
      reloadSecurity();
    }),
  );
  return control;
}

const sessionsGroup = (sessions: SignedInSession[]): HTMLElement => group("Signed in on", [...sessions.map(sessionRow), actionRow(h("span"), endOthersButton())]);

function notYouCard(): HTMLElement {
  const card = h("div", { class: "set-card" }, valueRow("Not you?", "If a sign-in above wasn’t you, end every session but this one, then remove any passkey you don’t recognise.", endOthersButton()));
  return h("section", { class: "set-group", "aria-label": "Not you" }, card);
}

function draw(holder: HTMLElement, passkeys: Passkey[], sessions: SignedInSession[], addFirst: boolean): void {
  const me = session.me!;
  const addButton: HTMLButtonElement = button("Add a passkey", () => void addPasskey(addButton), { disabled: !passkeysSupported() });
  const panels = [
    addFirst ? mustAddPanel(addButton) : null,
    passkeysGroup(passkeys, addButton),
    sessionsGroup(sessions),
    ...signInSections({ userId: me.id, role: me.role }),
    notYouCard(),
  ];
  replace(holder, ...accountHead("security"), twoColumns(panels, [], { wide: true }));
  if (addFirst) addButton.focus();
}

const screen: Screen = {
  rail: "account",
  render({ query }) {
    const holder = h("div", { class: "set-stack" });
    if (!session.me) return holder;
    const addFirst = query.get("add-passkey") === "1";
    const stopLoading = loadingAfterDelay(holder, "Loading your account", groupsSkeleton);
    Promise.all([api.get<{ passkeys: Passkey[] }>("/me/passkeys"), api.get<{ sessions: SignedInSession[] }>("/me/sessions")])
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
