// Server-side Turnstile check. A missing secret fails closed: the form it protects is refused rather
// than accepted without a bot check.

import { HttpError } from "../http/respond";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface SiteverifyResult {
  success: boolean;
  hostname?: string;
  action?: string;
  "error-codes"?: string[];
}

const SITEVERIFY_TIMEOUT_MS = 10_000;

/**
 * Asks Cloudflare about a token. An answer that never comes, or is not JSON, reads as a failed
 * check: the visitor sees "try again" (400) rather than a server error, and nothing is stored.
 */
async function siteverify(form: FormData): Promise<SiteverifyResult> {
  try {
    const response = await fetch(SITEVERIFY, { method: "POST", body: form, signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS) });
    const result = (await response.json()) as SiteverifyResult | null;
    if (result && typeof result === "object") return result;
  } catch (error) {
    console.error(JSON.stringify({ event: "turnstile_unreachable", error: error instanceof Error ? error.name : "unknown" }));
  }
  return { success: false };
}

export async function verifyTurnstile(env: Env, token: string, action: string, ip: string): Promise<void> {
  if (!env.TURNSTILE_SECRET) throw new HttpError(503, "turnstile_unconfigured", "This form is turned off until the site's bot check is set up.");
  if (!token || token.length > 2048) throw new HttpError(400, "turnstile_failed", "The bot check did not pass. Try again.");
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  form.append("remoteip", ip);
  const result = await siteverify(form);
  // Cloudflare's test secrets answer with hostname "example.com" and no action, so the hostname and
  // action checks apply only to real keys.
  const isTestSecret = env.TURNSTILE_SECRET.startsWith("1x0000000000000000000000000000000");
  const matches = isTestSecret || (result.hostname === env.SITE_HOST && result.action === action);
  if (!result.success || !matches) throw new HttpError(400, "turnstile_failed", "The bot check did not pass. Try again.");
}
