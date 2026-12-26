// The step at /passkey (PasskeyRequired mockup): someone who must have a passkey and has none adds it
// here before any other screen. That is everyone where the site asks for one, an owner 7 days after
// their first sign-in, and anyone whose passkeys were all removed. There is no rail and no way past it;
// the page they asked for opens afterwards.

import { ApiError } from "../api";
import { registerPasskey } from "../components/add-passkey";
import { loadMaintenance } from "../components/maintenance";
import { signInCard } from "../components/signin-card";
import { errorMessage, notice, setBusy } from "../components/ui";
import { h } from "../dom";
import { icon } from "../icons";
import type { Screen } from "../router";
import { session } from "../session";
import { logOut } from "../shell";
import { passkeysSupported } from "../webauthn";
import { finishSignIn } from "./signin";

/** Why this person cannot go on without a passkey. */
function reason(): string {
  const site = session.config?.siteTitle ?? "This site";
  const what = "sign in with a passkey: your fingerprint, face or screen lock. Add yours to carry on.";
  if (session.passkeysForAll) return `${site} asks everyone to ${what}`;
  if (session.me?.role === "owner") return `${site} asks its owners to ${what}`;
  return `You had a passkey for ${site} and it was removed. Add a new one, with your fingerprint, face or screen lock, to carry on.`;
}

const screen: Screen = {
  bare: true,
  render({ query }) {
    const supported = passkeysSupported();
    const status = h("div", { class: "signin-status", "aria-live": "polite" }, supported ? null : notice("This browser can’t make passkeys. Log out, then sign in on your phone or in another browser.", "danger"));
    const label = h("span", {}, "Add a passkey");
    const add = h(
      "button",
      {
        type: "button",
        class: ["btn", "btn-big"],
        onclick: async () => {
          setBusy(add, true, "spinner");
          status.replaceChildren();
          let problem = "No passkey was added. Try again when you’re ready.";
          try {
            if (await registerPasskey()) {
              // The maintenance state could not be read while the passkey was missing.
              await loadMaintenance();
              return void (await finishSignIn(query));
            }
          } catch (error) {
            // The server says why it refused; closing the browser's own dialog needs no explanation.
            if (error instanceof ApiError) problem = errorMessage(error);
          }
          status.replaceChildren(notice(problem, "danger"));
          label.textContent = "Try again";
          setBusy(add, false, "spinner");
        },
      },
      icon("passkey", 20, 1.8),
      label,
    );
    return signInCard(
      "Add your passkey",
      reason(),
      status,
      supported ? add : null,
      h("div", { class: "signin-who" }, h("span", {}, `Signed in as ${session.me?.email ?? ""}`), h("button", { type: "button", onclick: () => void logOut() }, "Log out")),
    );
  },
};

export default screen;
