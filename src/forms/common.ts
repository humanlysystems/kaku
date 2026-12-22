// What the public comment and contact forms share: the same-origin check, the size cap, reading the
// form, Turnstile and the per-visitor limit, and the redirect back to the page. A refused form is
// answered with a redirect carrying only a fixed error code, never anything the visitor typed.

import { FORMS } from "../config";
import type { RateLimitName } from "../config";
import { isTurnstileUnavailable, verifyTurnstile } from "../auth/turnstile";
import { PUBLIC_HEADERS } from "../http/headers";
import { HttpError, readTextCapped } from "../http/respond";
import { clientIp } from "../http/request";
import { keyedHash, normalizeEmail } from "../lib/crypto";
import { rateLimit } from "../limiter";
import { FORMS_PAUSED, maintenanceOn } from "../publisher/maintenance";
import { HONEYPOT_FIELD, type FormErrorCode } from "../render/comments";

const NO_STORE = { ...PUBLIC_HEADERS, "Cache-Control": "no-store" };

export const plainResponse = (status: number, text: string): Response => new Response(text, { status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });

/** 303 so the browser follows with a GET, and a reload never posts the form again. */
export const seeOther = (location: string): Response => new Response(null, { status: 303, headers: { ...NO_STORE, Location: location } });

/**
 * A form post must come from the site's own pages. Browsers send Origin on every POST and
 * Sec-Fetch-Site on all current versions; a post with neither is refused, as is one where either
 * names another site.
 */
export function isSameOriginPost(request: Request, siteOrigin: string): boolean {
  const origin = request.headers.get("Origin");
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (origin === null && fetchSite === null) return false;
  if (origin !== null && origin !== siteOrigin) return false;
  if (fetchSite !== null && fetchSite !== "same-origin") return false;
  return true;
}

/**
 * The checks that cost nothing: the method, the origin and the declared size. src/app.ts runs them
 * before it asks the Publisher whether maintenance is on, so junk posts never reach a Durable
 * Object. Null when the post may go on to its handler.
 */
export function cheapFormRefusal(request: Request, siteOrigin: string): Response | null {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...NO_STORE, Allow: "POST" } });
  if (!isSameOriginPost(request, siteOrigin)) return plainResponse(403, "This form did not come from the site.");
  if (Number(request.headers.get("Content-Length") ?? "0") > FORMS.maxBodyBytes) return plainResponse(413, "The form is too large.");
  return null;
}

/** Reads a URL-encoded form body of at most FORMS.maxBodyBytes. Throws a 413 or 400 HttpError. */
export async function readFormBody(request: Request, env: Env): Promise<URLSearchParams> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > FORMS.maxBodyBytes) throw new HttpError(413, "too_large", "The form is too large.");
  const mediaType = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/x-www-form-urlencoded") throw new HttpError(400, "bad_request", "Send the form as a web form.");
  const form = new URLSearchParams(await readTextCapped(request, FORMS.maxBodyBytes));
  // Asked again after the body, which can take its time: nothing is stored while the database is restored.
  if (await maintenanceOn(env)) throw new HttpError(503, "maintenance", FORMS_PAUSED);
  return form;
}

/** Answers a refused or malformed form post before any page is known. */
export function formFailureResponse(error: unknown): Response {
  if (error instanceof HttpError) return plainResponse(error.status, error.message);
  throw error;
}

/** One trimmed text field, or null when it is missing, too short or too long. */
export function formText(form: URLSearchParams, field: string, options: { min: number; max: number }): string | null {
  const value = (form.get(field) ?? "").replace(/\r\n?/g, "\n").trim();
  return value.length >= options.min && value.length <= options.max ? value : null;
}

const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;

/** The address in its normalized form; "" when empty and allowed; null when invalid. */
export function formEmail(form: URLSearchParams, required: boolean): string | null {
  const value = normalizeEmail(form.get("email") ?? "");
  if (value === "") return required ? null : "";
  return value.length <= FORMS.emailChars && EMAIL.test(value) ? value : null;
}

export const honeypotFilled = (form: URLSearchParams): boolean => (form.get(HONEYPOT_FIELD) ?? "") !== "";

/**
 * Kaku's own checks that run before anything is stored: the per-visitor limit, then Turnstile.
 * Returns the refusal code, or null when both pass. The limit counts first, so a script that fails
 * Turnstile still fills its window.
 */
export async function gateChecks(env: Env, form: URLSearchParams, limit: RateLimitName, action: string, ip: string): Promise<FormErrorCode | null> {
  if (!(await rateLimit(env, limit, [{ ip }]))) return "rate_limited";
  try {
    await verifyTurnstile(env, form.get("cf-turnstile-response") ?? "", action, ip);
  } catch (error) {
    if (isTurnstileUnavailable(error)) return "unavailable";
    if (error instanceof HttpError) return "turnstile_failed";
    throw error;
  }
  return null;
}

export const requestIp = (request: Request): string => clientIp(request);

/** Keyed hashes, so stored rows can be matched by address or name but never read back. */
export const emailHash = (env: Env, email: string): Promise<string> => keyedHash(env.HASH_SECRET, normalizeEmail(email));
/** Names match as WordPress's do: ignoring case and runs of spaces. */
export const nameHash = (env: Env, name: string): Promise<string> => keyedHash(env.HASH_SECRET, `name:${name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase()}`);
