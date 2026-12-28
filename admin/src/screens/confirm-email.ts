// Confirming a new sign-in email, from the link mailed to that address (src/auth/email-change.ts).
// The token arrives in the address fragment, which browsers never send to the server or in Referer
// headers; it is read once and removed from the address bar. Nothing changes until the button is
// pressed, so a mail scanner that opens the link does not spend it.

import { api } from "../api";
import { signInCard } from "../components/signin-card";
import { errorMessage, notice, setBusy, toast } from "../components/ui";
import { h } from "../dom";
import { href, navigate, replaceAddress, type Screen } from "../router";
import { loadMe } from "../session";

const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

const screen: Screen = {
  bare: true,
  render() {
    const token = location.hash.slice(1);
    replaceAddress(location.pathname);
    if (!TOKEN.test(token)) {
      return signInCard("This link is not complete", "Open the link from the email again, or ask for a new one from Your account.", h("a", { class: "link", href: href("/login") }, "Back to sign in"));
    }
    const status = h("div", { class: "signin-status", "aria-live": "polite" });
    const submit = h("button", { type: "submit", class: ["btn", "btn-big"] }, "Confirm new email");
    const form = h(
      "form",
      {
        class: "signin-form",
        onsubmit: async (event: SubmitEvent) => {
          event.preventDefault();
          setBusy(submit, true, "spinner");
          try {
            const result = await api.post<{ email: string; signedIn: boolean }>("/account/email/confirm", { token });
            if (result.signedIn) {
              // Someone else may have signed in from another tab since this page opened, and it is their email then.
              await loadMe("/account");
              toast(`Your sign-in email is now ${result.email}.`);
              return void navigate("/account", { replace: true });
            }
            form.replaceWith(notice(`Your sign-in email is now ${result.email}. Other devices were signed out.`, "ok"), h("a", { class: "link", href: href("/login") }, "Sign in"));
          } catch (error) {
            status.replaceChildren(notice(errorMessage(error), "danger"));
            setBusy(submit, false, "spinner");
          }
        },
      },
      submit,
    );
    return signInCard("Confirm your new email", "Use this address to sign in and to get codes and alerts from now on.", form, status);
  },
};

export default screen;
