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

/** The documented secrets that always pass, always fail or call a token spent. */
const TEST_SECRET = /^[123]x0{20,}[A-F]{2}$/;

const SITEVERIFY_TIMEOUT_MS = 10_000;

/** Answers that are about the service or the site's own secret, never about the visitor. */
const NOT_THE_VISITOR: ReadonlySet<string> = new Set(["internal-error", "missing-input-secret", "invalid-input-secret"]);

/** Asks Cloudflare about a token. Returns null when no usable answer came, which says nothing about the visitor. */
async function siteverify(form: FormData): Promise<SiteverifyResult | null> {
  try {
    const response = await fetch(SITEVERIFY, { method: "POST", body: form, signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS) });
    const result = (await response.json()) as SiteverifyResult | null;
    const fault = result?.["error-codes"]?.find((code) => NOT_THE_VISITOR.has(code));
    if (result && typeof result === "object" && !fault) return result;
    console.error(JSON.stringify({ event: "turnstile_unreachable", error: fault ?? "bad_answer" }));
  } catch (error) {
    console.error(JSON.stringify({ event: "turnstile_unreachable", error: error instanceof Error ? error.name : "unknown" }));
  }
  return null;
}

/** True for a refusal the visitor did not cause: the check is not set up or cannot be reached. */
export const isTurnstileUnavailable = (error: unknown): boolean => error instanceof HttpError && error.status === 503;

export async function verifyTurnstile(env: Env, token: string, action: string, ip: string): Promise<void> {
  if (!env.TURNSTILE_SECRET) throw new HttpError(503, "turnstile_unconfigured", "This form is turned off until the site's bot check is set up.");
  // Cloudflare's test secret passes every bot, so it works only on a local site.
  const isTestSecret = TEST_SECRET.test(env.TURNSTILE_SECRET);
  if (isTestSecret && env.SITE_HOST !== "localhost") throw new HttpError(503, "turnstile_unconfigured", "This form is turned off until the site's bot check is set up.");
  if (!token || token.length > 2048) throw new HttpError(400, "turnstile_failed", "The bot check did not pass. Try again.");
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  form.append("remoteip", ip);
  const result = await siteverify(form);
  if (!result) throw new HttpError(503, "turnstile_unreachable", "The bot check can’t be reached right now. Try again in a few minutes.");
  // Cloudflare's test secrets answer with hostname "example.com" and no action, so the hostname and
  // action checks apply only to real keys.
  const matches = isTestSecret || (result.hostname === env.SITE_HOST && result.action === action);
  if (!result.success || !matches) throw new HttpError(400, "turnstile_failed", "The bot check did not pass. Try again.");
}
