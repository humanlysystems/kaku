// Sign in: a passkey first, or an emailed code (Login mockup). The email field also offers saved
// passkeys through autofill where the browser supports it.

import { api, ApiError } from "../api";
import { signInCard } from "../components/signin-card";
import { errorMessage, notice } from "../components/ui";
import { h } from "../dom";
import { icon } from "../icons";
import { navigate, type Screen, type ScreenContext } from "../router";
import { loadCounts, loadMe, passkeySetupPath, session } from "../session";
import { turnstileWidget } from "../turnstile";
import { conditionalMediationAvailable, getPasskey, passkeysSupported } from "../webauthn";

const PENDING_KEY = "kaku-sign-in-code";
/** How long an emailed code works; the address typed for it is not kept in the tab for longer. */
const PENDING_MS = 10 * 60_000;

interface PendingCode {
  address: string;
  /** The server's message when it sends no more codes for a while; the code screen shows it. */
  paused: string | null;
  at: number;
}

const rememberPendingCode = (address: string, paused: string | null): void => sessionStorage.setItem(PENDING_KEY, JSON.stringify({ address, paused, at: Date.now() } satisfies PendingCode));
export const forgetPendingCode = (): void => sessionStorage.removeItem(PENDING_KEY);

/** The code sign-in this tab is in the middle of, or null when there is none or its code has expired. */
export function pendingCode(): PendingCode | null {
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? "null") as PendingCode | null;
  if (pending && Date.now() - pending.at < PENDING_MS) return pending;
  forgetPendingCode();
  return null;
}

/** Forgets the address once its code has expired, while the screen showing it is still open, then runs `clear`. */
export function forgetWhenExpired(pending: PendingCode, onLeave: ScreenContext["onLeave"], clear: () => void): void {
  const timer = setTimeout(() => {
    forgetPendingCode();
    clear();
  }, pending.at + PENDING_MS - Date.now());
  onLeave(() => clearTimeout(timer));
}

/** Where to go after signing in: the page the person asked for, if it is inside the admin. */
export function afterSignIn(query: URLSearchParams): string {
  const next = query.get("next") ?? "/";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}

export async function finishSignIn(query: URLSearchParams): Promise<void> {
  // The address typed for a code must not wait in this tab for whoever uses the browser next.
  forgetPendingCode();
  await loadMe();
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
    const status = h("div", { "aria-live": "polite" });
    const pending = pendingCode();
    const email = h("input", { id: "sign-in-email", class: ["inp", "inp-big"], type: "email", placeholder: "you@example.com", autocomplete: "username webauthn", required: true, value: pending?.address ?? "" });
    if (pending) forgetWhenExpired(pending, onLeave, () => void (email.value === pending.address && (email.value = "")));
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
          passkeyButton.disabled = true;
          try {
            await passkeySignIn(query);
          } catch (error) {
            status.replaceChildren(notice(errorMessage(error), "danger"));
          } finally {
            passkeyButton.disabled = false;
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
          codeButton.disabled = true;
          try {
            let paused: string | null = null;
            await api.post("/auth/code", { email: address, turnstileToken: token }).catch((error: unknown) => {
              // No new code, but the last one may still work, so the person goes on to enter it.
              if (!(error instanceof ApiError && error.body.error === "codes_paused")) throw error;
              paused = error.message;
            });
            rememberPendingCode(address, paused);
            await navigate(`/login/code${location.search}`);
          } catch (error) {
            widget?.reset();
            status.replaceChildren(notice(errorMessage(error), "danger"));
          } finally {
            codeButton.disabled = false;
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
