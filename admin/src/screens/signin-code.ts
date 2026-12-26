// The emailed code (LoginCode mockup). The same text shows for every address, so the screen never
// says who is invited. After 5 wrong tries the code stops working and the person asks for a new one.

import { api, ApiError } from "../api";
import { forgetPendingCode, onCodeExpired, pendingCode } from "../components/pending-code";
import { signInCard } from "../components/signin-card";
import { errorMessage, setBusy } from "../components/ui";
import { h, replace } from "../dom";
import { href, navigate, type Screen } from "../router";
import { session } from "../session";
import { finishSignIn } from "./signin";

const MAX_TRIES = 5;

const screen: Screen = {
  bare: true,
  render({ query, onLeave }) {
    const pending = pendingCode();
    const holder = h("div");
    if (!pending) {
      void navigate("/login", { replace: true });
      return holder;
    }
    const { address, paused } = pending;
    const siteTitle = session.config?.siteTitle ?? "this site";
    let wrong = 0;

    const stopped = () =>
      replace(
        holder,
        signInCard(
          "That code has stopped working",
          "After 5 wrong tries, or after 10 minutes, a code can’t be used. Ask for a new one.",
          h("a", { class: ["btn", "btn-big"], href: href(`/login${location.search}`) }, "Send a new code"),
          h("a", { class: "signin-back", href: href("/login"), onclick: forgetPendingCode }, "Back to sign in"),
        ),
      );

    onCodeExpired(pending, onLeave, stopped);

    const input = h("input", { id: "sign-in-code", class: "code-input", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 6, pattern: "[0-9]{6}", required: true, "aria-describedby": "code-hint" });
    const hint = h("span", { id: "code-hint", class: "signin-error", role: "alert" });
    const submit = h("button", { type: "submit", class: ["btn", "btn-big"] }, "Sign in");
    const form = h(
      "form",
      {
        class: "signin-form",
        onsubmit: async (event: SubmitEvent) => {
          event.preventDefault();
          const code = input.value.replace(/\D/g, "");
          if (code.length !== 6) return void (hint.textContent = "Enter the 6 digits from the email.");
          setBusy(submit, true, "spinner");
          try {
            await api.post("/auth/code/verify", { email: address, code });
            await finishSignIn(query);
          } catch (error) {
            if (error instanceof ApiError && error.status === 401) {
              wrong += 1;
              if (wrong >= MAX_TRIES) return stopped();
              input.setAttribute("aria-invalid", "true");
              hint.textContent = `That code didn’t match. ${MAX_TRIES - wrong} ${MAX_TRIES - wrong === 1 ? "try" : "tries"} left.`;
              input.select();
            } else hint.textContent = errorMessage(error);
          } finally {
            setBusy(submit, false, "spinner");
          }
        },
      },
      h("label", { class: "fld", for: "sign-in-code" }, "Sign-in code"),
      input,
      hint,
      submit,
    );

    replace(
      holder,
      signInCard(
        "Check your email",
        paused ?? `If ${address} can sign in to ${siteTitle} by email, a 6-digit code is on its way. It works once and lasts 10 minutes. If you have a passkey, sign in with that instead.`,
        form,
        h("div", { class: "signin-links" }, h("a", { href: href(`/login${location.search}`) }, "Send a new code"), h("a", { href: href("/login"), onclick: forgetPendingCode }, "Use another email")),
      ),
    );
    queueMicrotask(() => input.focus());
    return holder;
  },
};

export default screen;
