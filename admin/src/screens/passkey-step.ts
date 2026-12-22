// The step at /passkey (PasskeyRequired mockup): where the site asks everyone for a passkey, a person
// without one adds it here before any other screen. There is no rail and no way past it; the page they
// asked for opens afterwards.

import { registerPasskey } from "../components/add-passkey";
import { loadMaintenance } from "../components/maintenance";
import { signInCard } from "../components/signin-card";
import { notice } from "../components/ui";
import { h } from "../dom";
import { icon } from "../icons";
import type { Screen } from "../router";
import { session } from "../session";
import { logOut } from "../shell";
import { passkeysSupported } from "../webauthn";
import { finishSignIn } from "./signin";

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
          add.disabled = true;
          status.replaceChildren();
          const added = await registerPasskey().catch(() => null);
          if (added) {
            // The maintenance state could not be read while the passkey was missing.
            await loadMaintenance();
            return void (await finishSignIn(query));
          }
          status.replaceChildren(notice("No passkey was added. Try again when you’re ready.", "danger"));
          label.textContent = "Try again";
          add.disabled = false;
        },
      },
      icon("passkey", 20, 1.8),
      label,
    );
    return signInCard(
      "Add your passkey",
      `${session.config?.siteTitle ?? "This site"} asks everyone to sign in with a passkey: your fingerprint, face or screen lock. Add yours to carry on.`,
      status,
      supported ? add : null,
      h("div", { class: "signin-who" }, h("span", {}, `Signed in as ${session.me?.email ?? ""}`), h("button", { type: "button", onclick: () => void logOut() }, "Log out")),
    );
  },
};

export default screen;
