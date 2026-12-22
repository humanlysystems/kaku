// Steps that need a sign-in in the last 10 minutes (inviting, changing roles, adding or removing a
// passkey, security settings, making a site version live). The step runs first; when the server
// answers 403 recent_sign_in, the "Confirm it's you" dialog (UserManage mockup) signs the person in
// again and the step runs once more.

import { api, ApiError } from "../api";
import { h, uid } from "../dom";
import { icon } from "../icons";
import { adminPath, href, navigate, screenGuard } from "../router";
import { loadMe, session } from "../session";
import { getPasskey } from "../webauthn";
import { button, errorMessage, notice, showDialog } from "./ui";

const MINUTE_MS = 60_000;

/** The result of a guarded step: its value, or null when the person cancels the dialog. */
export type Guarded<T> = { value: T } | null;

export const needsRecentSignIn = (error: unknown): boolean => error instanceof ApiError && error.status === 403 && error.body.error === "recent_sign_in";

/**
 * Runs `action`; if the server wants a fresh sign-in, asks for one and runs `action` once more.
 * `reason` starts the dialog's sentence, such as "Changing someone's role".
 */
export async function withRecentSignIn<T>(action: () => Promise<T>, reason = "This step"): Promise<Guarded<T>> {
  const stillHere = screenGuard();
  try {
    return { value: await action() };
  } catch (error) {
    if (!needsRecentSignIn(error)) throw error;
  }
  if (!stillHere()) return null;
  const confirmed = await confirmItsYou(reason);
  return confirmed ? { value: await action() } : null;
}

/** "Your last one was 42 minutes ago", from the session's sign-in time. */
async function lastSignInText(): Promise<string> {
  try {
    const { authenticatedAt } = await api.get<{ authenticatedAt: string }>("/me");
    const minutes = Math.max(1, Math.round((Date.now() - Date.parse(authenticatedAt)) / MINUTE_MS));
    return ` Your last one was ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago.`;
  } catch {
    return "";
  }
}

/** Signs in again with a passkey. The verify call starts a fresh session for the same person. */
async function passkeyAgain(): Promise<"same" | "other"> {
  const before = session.me?.id;
  const options = await api.post<Parameters<typeof getPasskey>[0]>("/auth/passkey/options");
  const credential = await getPasskey(options);
  await api.post("/auth/passkey/verify", { credential });
  await loadMe();
  return session.me?.id === before ? "same" : "other";
}

/** Shows the dialog; resolves true once the person has signed in again. */
async function confirmItsYou(reason: string): Promise<boolean> {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const titleId = uid("reauth");
  const textId = uid("reauth");
  const text = h("p", { class: "reauth-text", id: textId }, `${reason} needs a sign-in in the last 10 minutes.`);
  const status = h("div", { "aria-live": "polite" });
  const dialog = h("dialog", { class: ["dialog", "reauth"], "aria-labelledby": titleId, "aria-describedby": textId });
  void lastSignInText().then((last) => text.append(last));

  return new Promise<boolean>((resolve) => {
    const close = (answer: boolean) => {
      dialog.close();
      dialog.remove();
      returnFocus?.focus();
      resolve(answer);
    };
    const usePasskey = button(
      [icon("passkey", 18, 1.8), "Use your passkey"],
      () => {
        usePasskey.disabled = true;
        status.replaceChildren();
        passkeyAgain()
          .then((who) => {
            // A different person's passkey signs that person in; this screen is not theirs.
            if (who === "other") {
              close(false);
              void navigate("/", { replace: true });
            } else close(true);
          })
          .catch((error: unknown) => {
            status.replaceChildren(notice(errorMessage(error), "danger"));
            usePasskey.disabled = false;
          });
      },
      { extraClass: "reauth-btn" },
    );
    // Without a passkey the only way back in is an emailed code, on the sign-in screen.
    const codeLink = h("a", { class: ["btn", "reauth-btn"], href: href(`/login?next=${encodeURIComponent(adminPath() + location.search)}`) }, "Sign in again with an emailed code");
    const primary = session.me && session.me.passkeys === 0 ? codeLink : usePasskey;
    dialog.append(
      h(
        "div",
        { class: ["dialog-body", "reauth-body"] },
        h("h2", { class: "dialog-title", id: titleId }, "Confirm it’s you"),
        text,
        status,
        primary,
        button("Cancel", () => close(false), { kind: "btn2", extraClass: "reauth-btn" }),
      ),
    );
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close(false);
    });
    showDialog(dialog);
    primary.focus();
  });
}
