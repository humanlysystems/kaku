// Steps that need a sign-in in the last 10 minutes (inviting, changing roles, adding or removing a
// passkey, security settings, making a site version live). The step runs first; when the server
// answers 403 recent_sign_in, the "Confirm it's you" dialog (UserManage mockup) signs the person in
// again and the step runs once more.

import { SESSION } from "../../../src/config";
import { api, apiConfig, ApiError, pageOwner, SHARED_ANSWER_WITHIN_MS } from "../api";
import { h, uid } from "../dom";
import { hold } from "../holds";
import { navigate, screenGuard } from "../router";
import { whoNow } from "../idle";
import { type ConfirmWays, noteConfirmWays, session } from "../session";
import { getPasskey } from "../webauthn";
import { button, errorMessage, notice, setBusy, showDialog, toast } from "./ui";

const MINUTE_MS = 60_000;

/** The result of a guarded step: its value, or null when the person cancels the dialog. */
export type Guarded<T> = { value: T } | null;

export const needsRecentSignIn = (error: unknown): boolean => error instanceof ApiError && error.status === 403 && error.body.error === "recent_sign_in";

/**
 * Runs `action`; if the server wants a fresh sign-in, asks for one and runs `action` once more.
 * `reason` starts the dialog's sentence, such as "Changing someone's role". `action` must send what the
 * person submitted, not read the form again: the form can change before the second run.
 * A later step of one save passes the `stillHere` taken when the save began, as its screen may be left by now.
 */
export async function withRecentSignIn<T>(action: () => Promise<T>, reason = "This step", stillHere = screenGuard()): Promise<Guarded<T>> {
  try {
    return { value: await action() };
  } catch (error) {
    if (!needsRecentSignIn(error)) throw error;
  }
  const signedInAgoMs = await sinceSignIn();
  if (signedInAgoMs === "gone" || signedInAgoMs === "other" || !stillHere()) return null;
  if (isRecent(signedInAgoMs)) {
    // Another tab's confirmation came in between, so this person has just been asked.
    try {
      return { value: await action() };
    } catch (error) {
      if (!needsRecentSignIn(error)) throw error;
    }
    // The second try can take a while, such as an upload, and the person may have gone to another screen.
    if (!stillHere()) return null;
  }
  const confirmed = await confirmItsYou(reason, signedInAgoMs);
  return confirmed ? { value: await action() } : null;
}

/**
 * How long ago the person signed in, or null when the server cannot say. Also learns of a passkey added in
 * another tab. A refused cookie may have been replaced by a confirmation there, so it asks once more; when
 * this person's session really is over, the page is handed on and the answer is "gone", or "other" when
 * someone else is signed in by now: no dialog may open.
 */
async function sinceSignIn(retried = false): Promise<number | null | "gone" | "other"> {
  try {
    const data = await api.get<ConfirmWays & { user: { id: string }; signedInAgoMs: number }>("/me", { quiet: true });
    if (data.user.id !== pageOwner.id) {
      apiConfig.onOtherPerson();
      return "other";
    }
    noteConfirmWays(data);
    return data.signedInAgoMs;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) return null;
    if (!retried) return sinceSignIn(true);
    // Someone may sign in again from another tab while it is decided whether the page stays.
    await apiConfig.onSignedOut();
    return "gone";
  }
}

/** Within the server's own limit for steps that need a recent sign-in. */
const isRecent = (signedInAgoMs: number | null): boolean => signedInAgoMs !== null && signedInAgoMs < SESSION.recentMs;

/** " Your last one was 42 minutes ago.", or in hours from the first hour on. */
export function lastSignInText(signedInAgoMs: number | null): string {
  if (signedInAgoMs === null) return "";
  const minutes = Math.max(1, Math.round(signedInAgoMs / MINUTE_MS));
  const [count, unit] = minutes < 60 ? [minutes, "minute"] : [Math.round(minutes / 60), "hour"];
  return ` Your last one was ${count} ${unit}${count === 1 ? "" : "s"} ago.`;
}

/**
 * Signs in again with a passkey. The server refuses one that belongs to anyone but the person this page is for.
 * Resolves false when the browser is no longer signed in as them. `signal` ends it before the passkey is
 * checked: a prompt that outlived the dialog would replace the session behind the person's back.
 */
async function passkeyAgain(signal: AbortSignal): Promise<boolean> {
  const options = await api.post<Parameters<typeof getPasskey>[0]>("/auth/passkey/options");
  signal.throwIfAborted();
  const credential = await getPasskey(options, signal);
  signal.throwIfAborted();
  let refused: unknown = null;
  // `confirming` has the server refuse a browser that has been logged out from another tab meanwhile.
  await api.post("/auth/passkey/verify", { credential, confirming: true }, { unless: signal }).catch((error: unknown) => (refused = error));
  const who = await whoNow();
  if (refused && who !== "ended" && who !== "other") throw refused;
  if (who === "unknown") throw new ApiError(0, { error: "unreachable", message: "The server could not be reached. Try again." });
  if (who === "other") apiConfig.onOtherPerson();
  if (who === "ended") void apiConfig.onSignedOut();
  return who === "same";
}

/** The dialog that is open. Two steps started together share it: a second one would cancel the first one's code. */
let asking: Promise<boolean> | null = null;

/** Resolves true once the person has signed in again. */
const confirmItsYou = (reason: string, signedInAgoMs: number | null): Promise<boolean> => (asking ??= askAgain(reason, signedInAgoMs).finally(() => (asking = null)));

async function askAgain(reason: string, signedInAgoMs: number | null): Promise<boolean> {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const titleId = uid("reauth");
  const textId = uid("reauth");
  const text = h("p", { class: "reauth-text", id: textId }, `${reason} needs a sign-in in the last 10 minutes.${lastSignInText(signedInAgoMs)}`);
  const status = h("div", { class: "reauth-status", "aria-live": "polite" });
  const dialog = h("dialog", { class: ["dialog", "reauth"], "aria-labelledby": titleId, "aria-describedby": textId });

  return new Promise<boolean>((resolve) => {
    const closed = new AbortController();
    const close = (answer: boolean) => {
      if (closed.signal.aborted) return;
      closed.abort();
      dialog.close();
      dialog.remove();
      returnFocus?.focus();
      resolve(answer);
    };
    const hasPasskey = (session.me?.passkeys ?? 0) > 0;
    const usePasskey = button(
      "Use your passkey",
      () => {
        working(usePasskey, true);
        status.replaceChildren();
        passkeyAgain(closed.signal)
          .then(close)
          .catch((error: unknown) => {
            status.replaceChildren(notice(errorMessage(error), "danger"));
            working(usePasskey, false);
          });
      },
      { extraClass: "reauth-btn" },
    );
    // v3 differs: the emailed code is asked for inside this dialog. Sending the person to the sign-in
    // screen lost everything typed on the page they were on.
    const codeStep = emailedCodeStep(status, closed.signal, () => close(true));
    const emailMe = button(
      "Email me a code",
      () => {
        working(emailMe, true);
        status.replaceChildren();
        codeStep
          .send()
          .then(() => {
            start.hidden = true;
            codeStep.form.hidden = false;
            codeStep.focus();
          })
          .catch((error: unknown) => status.replaceChildren(notice(errorMessage(error), "danger")))
          .finally(() => working(emailMe, false));
      },
      { kind: hasPasskey ? "btn2" : "btn", extraClass: "reauth-btn" },
    );
    // One way at a time: a passkey accepted late would replace the session an emailed code belongs to.
    const working = (control: HTMLButtonElement, on: boolean) => {
      usePasskey.disabled = emailMe.disabled = on;
      setBusy(control, on, "spinner");
    };
    const start = h("div", { class: "reauth-start" }, hasPasskey ? usePasskey : null, hasPasskey && !session.codesAllowed ? null : emailMe);
    dialog.append(
      h(
        "div",
        { class: ["dialog-body", "reauth-body"] },
        h("h2", { class: "dialog-title", id: titleId }, "Confirm it’s you"),
        text,
        start,
        codeStep.form,
        status,
        h("div", { class: "dialog-actions" }, button("Cancel", () => close(false), { kind: "btn2" })),
      ),
    );
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close(false);
    });
    showDialog(dialog);
    (hasPasskey ? usePasskey : emailMe).focus();
  });
}

interface CodeStep {
  form: HTMLFormElement;
  /** Resolves false when no new code went out but an earlier one may still work. */
  send: () => Promise<boolean>;
  focus: () => void;
}

/**
 * A code on its way. A dialog opened again meanwhile waits for the same one: a second request could reach the server
 * first, and the code of the first would then cancel the one the person was just told about. One that is never answered
 * is given up in time, or no code could be asked for until the page is loaded again.
 */
let sending: Promise<{ sentTo: string }> | null = null;
const sendCode = (): Promise<{ sentTo: string }> => (sending ??= api.post<{ sentTo: string }>("/me/reauth/code", {}, { timeoutMs: SHARED_ANSWER_WITHIN_MS }).finally(() => (sending = null)));

/** The emailed-code part of the dialog: sends a code to the person's own address and checks it in place, until `closed` aborts. */
function emailedCodeStep(status: HTMLElement, closed: AbortSignal, onConfirmed: () => void): CodeStep {
  const sentTo = h("label", { class: "reauth-text" }, "");
  const input = h("input", { class: ["inp", "reauth-code"], inputmode: "numeric", autocomplete: "one-time-code", maxlength: 6, pattern: "[0-9]{6}", placeholder: "••••••", required: true });
  sentTo.htmlFor = input.id = uid("reauth-code");
  // Under the field, as in the SessionAndReauth mockup; other messages go below the form.
  const wrong = h("p", { class: "reauth-error", role: "alert", hidden: true });
  wrong.id = uid("reauth-error");
  input.setAttribute("aria-describedby", wrong.id);
  const showWrong = (message: string) => {
    wrong.textContent = message;
    wrong.hidden = !message;
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  };
  const confirm = h("button", { type: "submit", class: ["btn", "reauth-btn"] }, "Confirm");
  const send = async () => {
    try {
      const { sentTo: masked } = await sendCode();
      sentTo.textContent = `We sent a 6-digit code to ${masked}.`;
      return true;
    } catch (error) {
      // No new code, but the last one may still work, so the person can enter it, as on the sign-in page.
      if (!(error instanceof ApiError && error.body.error === "codes_paused")) throw error;
      sentTo.textContent ||= "6-digit code";
      status.replaceChildren(notice(error.message, "warn"));
      return false;
    }
  };
  const resend = button(
    "Send a new code",
    () => {
      waiting(true);
      send()
        .then((sent) => sent && status.replaceChildren(notice("A new code is on its way.", "ok")))
        .catch((error: unknown) => status.replaceChildren(notice(errorMessage(error), "danger")))
        .finally(() => waiting(false));
    },
    { kind: "btn-quiet", extraClass: "reauth-resend" },
  );
  // A new code cancels the one before it, so sending and checking never overlap.
  const waiting = (on: boolean) => {
    if (on) {
      status.replaceChildren();
      showWrong("");
    }
    confirm.disabled = resend.disabled = on;
  };
  const form = h("form", { class: "reauth-code-step", hidden: true, novalidate: true }, sentTo, input, wrong, confirm, resend);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (confirm.disabled) return;
    // Checked here so a slip does not use up one of the code's five tries.
    if (!/^[0-9]{6}$/.test(input.value)) {
      showWrong("That code is not right. Check the email and try again.");
      return input.focus();
    }
    waiting(true);
    setBusy(confirm, true, "spinner");
    api
      .post("/me/reauth/code/verify", { code: input.value }, { unless: closed })
      // The code belongs to this session, so the person is the same one and nothing needs to be read again.
      .then(onConfirmed)
      .catch((error: unknown) => {
        setBusy(confirm, false, "spinner");
        waiting(false);
        if (error instanceof ApiError && error.field === "code") showWrong(error.message);
        else status.replaceChildren(notice(errorMessage(error), "danger"));
        input.select();
      });
  });
  return { form, send, focus: () => input.focus() };
}

/** The first control in `area` a person can fill in. */
const firstField = (area: HTMLElement): HTMLElement | null => area.querySelector<HTMLElement>("input:not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled]):not([readonly])");

/**
 * For screens whose every save needs a recent sign-in: asks before anything is typed, not after. The
 * form, and a Save button outside it, take no input until the answer is in. On Cancel the person goes
 * back to `leaveTo`.
 */
export async function confirmBeforeEditing(form: HTMLElement, reason: string, leaveTo: string, saveButton?: HTMLElement | null): Promise<void> {
  const stillHere = screenGuard();
  const free = hold(saveButton ? [form, saveButton] : [form], true);
  let signedInAgoMs = await sinceSignIn();
  while (signedInAgoMs === "gone") {
    if (!stillHere() || !session.me) return;
    // The page stays, so the person is signed in again or the server gave no answer. Until it does the form takes no input.
    const who = await whoNow();
    if (!stillHere()) return;
    if (who === "other") return apiConfig.onOtherPerson();
    signedInAgoMs = who === "unknown" ? null : await sinceSignIn();
  }
  if (signedInAgoMs === "other") return;
  // A save after the limit has passed asks then, with everything typed still in place.
  if (isRecent(signedInAgoMs)) return free();
  if (!stillHere()) return;
  if (await confirmItsYou(reason, signedInAgoMs)) {
    free();
    toast("Confirmed. You can make changes for 10 minutes.");
    firstField(form)?.focus();
    return;
  }
  // Back or a link cancels the dialog too, and that person has already chosen where to go. With the session
  // over meanwhile, going anywhere would drop the work the person stayed to copy.
  if (stillHere() && session.me) void navigate(leaveTo, { replace: true });
}
