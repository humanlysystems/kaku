// Sign in: a passkey first, or an emailed code (Login mockup). The email field also offers saved
// passkeys through autofill where the browser supports it.

import { api, ApiError } from "../api";
import { signInCard } from "../components/signin-card";
import { forgetPendingCode, onCodeExpired, pendingCode, rememberPendingCode } from "../components/pending-code";
import { errorMessage, notice, setBusy } from "../components/ui";
import { h } from "../dom";
import { icon } from "../icons";
import { navigate, screenGuard, type Screen } from "../router";
import { applyTheme, loadCounts, loadMe, passkeySetupPath, session } from "../session";
import { turnstileWidget } from "../turnstile";
import { conditionalMediationAvailable, getPasskey, passkeysSupported } from "../webauthn";

/** Where to go after signing in: the page the person asked for, if it is inside the admin. */
export function afterSignIn(query: URLSearchParams): string {
  const next = query.get("next") ?? "/";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}

export async function finishSignIn(query: URLSearchParams): Promise<void> {
  // The address typed for a code must not wait in this tab for whoever uses the browser next.
  forgetPendingCode();
  const me = await loadMe(afterSignIn(query));
  if (me) applyTheme(me.adminTheme);
  // Refused, and written to the audit log, until the passkey is added.
  if (!session.mustAddPasskey) await loadCounts().catch(() => undefined);
  await navigate(session.mustAddPasskey ? passkeySetupPath(afterSignIn(query)) : afterSignIn(query), { replace: true });
}

async function passkeySignIn(query: URLSearchParams, signal?: AbortSignal, conditional = false): Promise<void> {
  const options = await api.post<Parameters<typeof getPasskey>[0]>("/auth/passkey/options");
  const credential = await getPasskey(options, signal, conditional);
  await api.post("/auth/passkey/verify", { credential });
  await finishSignIn(query);
}

const screen: Screen = {
  bare: true,
  async render({ query, onLeave }) {
    const config = session.config;
    const status = h("div", { class: "signin-status", "aria-live": "polite" });
    const pending = pendingCode();
    const email = h("input", { id: "sign-in-email", class: ["inp", "inp-big"], type: "email", placeholder: "you@example.com", autocomplete: "username webauthn", required: true, value: pending?.address ?? "" });
    if (pending) onCodeExpired(pending, onLeave, () => void (email.value === pending.address && (email.value = "")));
    const turnstileBox = h("div", { class: "turnstile-box" });
    const autofill = new AbortController();
    onLeave(() => autofill.abort());

    const passkeyButton = h(
      "button",
      {
        type: "button",
        class: ["btn", "btn-big"],
        onclick: async () => {
          autofill.abort();
          setBusy(passkeyButton, true, "spinner");
          try {
            await passkeySignIn(query);
          } catch (error) {
            status.replaceChildren(notice(errorMessage(error), "danger"));
          } finally {
            setBusy(passkeyButton, false, "spinner");
          }
        },
      },
      icon("passkey", 20, 1.8),
      "Sign in with passkey",
    );

    let widget: Awaited<ReturnType<typeof turnstileWidget>> | null = null;
    const codeButton = h("button", { type: "submit", class: ["btn2", "btn-big"] }, "Email me a sign-in code");
    const form = h(
      "form",
      {
        class: "signin-form",
        onsubmit: async (event: SubmitEvent) => {
          event.preventDefault();
          const address = email.value.trim();
          if (!email.reportValidity()) return;
          const token = widget?.token() ?? "";
          if (!token) return void status.replaceChildren(notice("Wait a moment for the check below to finish, then try again.", "warn"));
          setBusy(codeButton, true, "spinner");
          const stillHere = screenGuard();
          try {
            let paused: string | null = null;
            await api.post("/auth/code", { email: address, turnstileToken: token }).catch((error: unknown) => {
              // No new code, but the last one may still work, so the person goes on to enter it.
              if (!(error instanceof ApiError && error.body.error === "codes_paused")) throw error;
              paused = error.message;
            });
            // Someone who signed in with a passkey meanwhile stays where that took them.
            if (!stillHere()) return;
            rememberPendingCode(address, paused);
            await navigate(`/login/code${location.search}`);
          } catch (error) {
            if (!stillHere()) return;
            widget?.reset();
            status.replaceChildren(notice(errorMessage(error), "danger"));
          } finally {
            setBusy(codeButton, false, "spinner");
          }
        },
      },
      h("div", { class: "fld" }, h("label", { for: "sign-in-email" }, "Email"), email),
      codeButton,
      turnstileBox,
    );

    const card = signInCard(
      `Sign in to ${config?.siteTitle ?? "your site"}`,
      "Only people you invite can get in.",
      passkeysSupported() ? passkeyButton : null,
      passkeysSupported() && config?.codesAvailable ? h("div", { class: "signin-or" }, "or") : null,
      config?.codesAvailable ? form : null,
      status,
      config?.codesAvailable ? h("p", { class: "signin-note" }, icon("lock", 14, 2), "Protected by Cloudflare Turnstile") : null,
    );

    card.querySelector(".signin-card")?.classList.add("signin-beam");

    if (config?.codesAvailable) {
      turnstileWidget(turnstileBox, config.turnstileSiteKey, "sign_in_code")
        .then((created) => {
          widget = created;
          onLeave(() => created.remove());
        })
        .catch(() => status.replaceChildren(notice("The bot check could not load. Check your connection and reload.", "danger")));
    }
    // Passkeys offered in the email field's autofill; a cancelled or unsupported request is ignored.
    void conditionalMediationAvailable().then((available) => {
      if (available) passkeySignIn(query, autofill.signal, true).catch(() => undefined);
    });
    return card;
  },
};

export default screen;
