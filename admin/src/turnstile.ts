// Loads Cloudflare Turnstile once and renders a widget. The script comes from challenges.cloudflare.com,
// which the admin CSP allows for scripts and frames and nothing else.

interface TurnstileApi {
  render(container: HTMLElement, options: { sitekey: string; action: string; callback: (token: string) => void; "expired-callback": () => void; "error-callback": () => void; "before-interactive-callback": () => void; appearance?: string }): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load.")));
    script.onerror = () => reject(new Error("Turnstile did not load."));
    document.head.appendChild(script);
  });
  return loading;
}

/** Renders a widget and keeps the latest token; `token()` is empty until the check passes. */
export async function turnstileWidget(container: HTMLElement, siteKey: string, action: string): Promise<{ token: () => string; reset: () => void; remove: () => void }> {
  const turnstile = await loadTurnstile();
  let current = "";
  const id = turnstile.render(container, {
    sitekey: siteKey,
    action,
    appearance: "interaction-only",
    callback: (token) => (current = token),
    "expired-callback": () => (current = ""),
    "error-callback": () => (current = ""),
    // Only now does the widget show anything, so only now does the form make room for it.
    "before-interactive-callback": () => container.classList.add("turnstile-asks"),
  });
  return { token: () => current, reset: () => ((current = ""), turnstile.reset(id)), remove: () => turnstile.remove(id) };
}
