// Accepting an invite. The token arrives in the address fragment, which browsers never send to the
// server or in Referer headers; it is read once and removed from the address bar.

import { api } from "../api";
import { signInCard } from "../components/signin-card";
import { errorMessage, notice, setBusy } from "../components/ui";
import { h } from "../dom";
import { href, type Screen } from "../router";
import { ADD_PASSKEY_PATH } from "../session";
import { finishSignIn } from "./signin";

const screen: Screen = {
  bare: true,
  render() {
    const token = location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) {
      return signInCard("This invite link is not complete", "Open the link from the email again, or ask the person who invited you for a new one.", h("a", { class: "link", href: href("/login") }, "Back to sign in"));
    }
    const status = h("div", { class: "signin-status", "aria-live": "polite" });
    const name = h("input", { id: "invite-name", class: ["inp", "inp-big"], autocomplete: "name", required: true, maxlength: 100 });
    const submit = h("button", { type: "submit", class: ["btn", "btn-big"] }, "Accept and continue");
    return signInCard(
      "You’re invited",
      "Add your name, then set up a passkey to sign in from now on.",
      h(
        "form",
        {
          class: "signin-form",
          onsubmit: async (event: SubmitEvent) => {
            event.preventDefault();
            if (!name.reportValidity()) return;
            setBusy(submit, true, "spinner");
            try {
              await api.post("/auth/invite", { token, name: name.value.trim() });
              await finishSignIn(new URLSearchParams({ next: ADD_PASSKEY_PATH }));
            } catch (error) {
              status.replaceChildren(notice(errorMessage(error), "danger"));
              setBusy(submit, false, "spinner");
            }
          },
        },
        h("div", { class: "fld" }, h("label", { for: "invite-name" }, "Your name"), name),
        submit,
      ),
      status,
    );
  },
};

export default screen;
