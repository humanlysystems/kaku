// Your account › Security at /account/security (AccountSecurity and AccountSecurityEditor mockups),
// for every role: passkeys, where you are signed in, recent sign-ins and refused tries from the audit
// log, and "Not you?". The add-a-passkey reminder comes first for an owner in their grace period and
// for a new person landing here from their invite (?add-passkey=1). Someone who must add one never
// gets this far: the passkey step (passkey-step.ts) comes before every screen.

import { api, ApiError } from "../api";
import { registerPasskey } from "../components/add-passkey";
import { passkeyReminder, passkeyReminderPanel } from "../components/passkey-reminder";
import { ago } from "../components/format";
import { itemActions } from "../components/item-actions";
import { newestLoad } from "../components/lists-loading";
import { accountHead } from "../components/people-account";
import { agentLine, describeAgent, passkeyDetail } from "../components/people-format";
import { signInSections } from "../components/people-signins";
import { withRecentSignIn } from "../components/reauth";
import { actionRow, group, groupsSkeleton, loadingAfterDelay, rowButton, twoColumns, valueRow } from "../components/settings-rows";
import { button, confirmDialog, errorMessage, notice, pageHead, toast } from "../components/ui";
import { h, replace } from "../dom";
import { openPasskeyStep, type Screen, screenGuard, untilLeft } from "../router";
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
  place: string;
  method: string;
  current: boolean;
}

/** Reads the lists again and draws them in place, so a question opened meanwhile about another row stays. */
type Reload = () => Promise<void>;

/** Makes a passkey on this device and stores it, then refreshes what the admin knows about the person. */
async function addPasskey(control: HTMLButtonElement, reload: Reload): Promise<void> {
  const stillHere = screenGuard();
  await itemActions("passkey/new", control, reload)(control, async () => {
    if (!(await registerPasskey())) return;
    await untilLeft(loadMe(), stillHere);
    void refreshRail();
    toast("Passkey added.");
    await reload();
  });
}

const OWNER_NOTE = "While emailed codes for owners are off in Settings › Security, Kaku won’t remove an owner’s last passkey, and owners who have one sign in with it only.";

const EDITOR_NOTE = "Emailed codes stopped when you added a passkey. If you lose every passkey, an owner removes them under Users, and you sign in with an emailed code and add a new passkey straight away.";
const EDITOR_NOTE_NO_PASSKEY = "Emailed codes stop once you have a passkey. If you lose it, ask an owner to remove it, then sign in with an emailed code.";

function passkeysGroup(passkeys: Passkey[], addButton: HTMLButtonElement, reload: Reload): HTMLElement {
  const rows = passkeys.map((passkey) => {
    const label = passkey.label || "Passkey";
    const remove: HTMLButtonElement = rowButton(
      "Remove",
      () =>
        void (async () => {
          if (!(await confirmDialog({ title: `Remove passkey ${label}?`, text: "You can no longer sign in with it. Kaku emails you about the change.", confirm: "Remove", danger: true }))) return;
          await run(remove, async () => {
            // The server refuses an owner's last passkey; busy shows its message.
            const result = await withRecentSignIn(() => api.delete(`/me/passkeys/${passkey.id}`), "Removing a passkey");
            if (!result) return;
            await loadMe();
            toast("Passkey removed.");
            // Without one they may do nothing else until they add a new one, and the lists would be refused.
            await (session.mustAddPasskey ? openPasskeyStep() : reload());
          });
        })(),
      { danger: true, ariaLabel: `Remove passkey ${label}` },
    );
    const row = valueRow(label, passkeyDetail(passkey), remove);
    const run = itemActions(`passkey/${passkey.id}`, row, reload);
    return row;
  });
  const hint = passkeysSupported() ? "Adding a passkey needs a sign-in in the last 10 minutes." : "This browser can’t make passkeys. Try another browser or device.";
  const note = session.me?.role === "owner" ? OWNER_NOTE : passkeys.length ? EDITOR_NOTE : EDITOR_NOTE_NO_PASSKEY;
  return group("Passkeys", [...rows, actionRow(h("span", { class: "set-hint" }, hint), addButton)], note);
}

function sessionRow(item: SignedInSession, reload: Reload): HTMLElement {
  const where = [agentLine(item.user_agent), item.place || item.ip_prefix, item.current ? "now" : ago(item.last_seen_at)].filter(Boolean).join(" · ");
  const name = item.current ? "This browser" : describeAgent(item.user_agent).device;
  if (item.current) return valueRow(name, where, h("span", { class: "set-hint" }, "This session"));
  const signOut: HTMLButtonElement = rowButton(
    "Sign out",
    () =>
      void run(signOut, async () => {
        try {
          await api.delete(`/me/sessions/${item.id}`);
        } catch (error) {
          // It was over before this, so the list is out of date.
          if (error instanceof ApiError && error.status === 404) await reload();
          throw error;
        }
        toast(`Signed out ${name}.`);
        await reload();
      }),
    { ariaLabel: `Sign out ${name}` },
  );
  const row = valueRow(name, where, signOut);
  const run = itemActions(`session/${item.id}`, row, reload);
  return row;
}

/** Ends every other session; it also cancels an email change asked for by someone who has logged out since. */
function endOthersButton(reload: Reload): HTMLButtonElement {
  const control: HTMLButtonElement = rowButton("Sign out everywhere else", () =>
    void run(control, async () => {
      await api.post("/me/sessions/end-others");
      toast("Signed out everywhere else.");
      await reload();
    }),
  );
  const run = itemActions("session/others", control, reload);
  return control;
}

const sessionsGroup = (sessions: SignedInSession[], reload: Reload): HTMLElement => group("Signed in on", [...sessions.map((item) => sessionRow(item, reload)), actionRow(h("span"), endOthersButton(reload))]);

function notYouCard(reload: Reload): HTMLElement {
  const card = h("div", { class: "set-card" }, valueRow("Not you?", "If a sign-in above wasn’t you, end every session but this one, then remove any passkey you don’t recognise.", endOthersButton(reload)));
  return h("section", { class: "set-group", "aria-label": "Not you" }, card);
}

function addPasskeyButton(reload: Reload): HTMLButtonElement {
  const control: HTMLButtonElement = button("Add a passkey", () => void addPasskey(control, reload), { disabled: !passkeysSupported() });
  itemActions("passkey/new", control, reload);
  return control;
}

function draw(holder: HTMLElement, passkeys: Passkey[], sessions: SignedInSession[], invited: boolean, reload: Reload): void {
  const me = session.me!;
  const reminder = passkeys.length ? null : passkeyReminder(me.role, session.passkeyDeadline, invited);
  const reminderPanel = reminder ? passkeyReminderPanel(reminder, addPasskeyButton(reload)) : null;
  const panels = [
    reminderPanel,
    passkeysGroup(passkeys, addPasskeyButton(reload), reload),
    sessionsGroup(sessions, reload),
    ...signInSections({ userId: me.id, role: me.role }),
    notYouCard(reload),
  ];
  replace(holder, ...accountHead("security"), twoColumns(panels, [], { wide: true }));
  if (invited) reminderPanel?.querySelector("button")?.focus();
}

const screen: Screen = {
  rail: "account",
  render({ query, isCurrent }) {
    const holder = h("div", { class: "set-stack" });
    if (!session.me) return holder;
    let invited = query.get("add-passkey") === "1";
    const stopLoading = loadingAfterDelay(holder, "Loading your account", groupsSkeleton);
    let isDrawn = false;
    const inOrder = newestLoad();
    const load: Reload = () =>
      inOrder(async (isNewest) => {
        // Nothing is read for a page left or kept for copying after its session.
        if (!isCurrent() || !session.me) return;
        try {
          const [passkeys, sessions] = await Promise.all([api.get<{ passkeys: Passkey[] }>("/me/passkeys"), api.get<{ sessions: SignedInSession[] }>("/me/sessions")]);
          if (!isNewest() || !isCurrent() || !session.me) return;
          stopLoading();
          draw(holder, passkeys.passkeys, sessions.sessions, invited, load);
          isDrawn = true;
          invited = false;
        } catch (error) {
          if (!isNewest() || !isCurrent()) return;
          stopLoading();
          if (isDrawn) toast(errorMessage(error), "error");
          else replace(holder, pageHead("Your account"), notice(errorMessage(error), "danger"));
        }
      });
    void load();
    return holder;
  },
};

export default screen;
