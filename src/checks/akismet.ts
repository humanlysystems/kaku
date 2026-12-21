// Akismet, with the owner's API key. It receives the commenter's name, email, IP address, browser
// and text, which the privacy page says when it is on (docs/design.md, "Spam protection").
//
// The key travels as the api_key form field to rest.akismet.com rather than as the older
// <key>.rest.akismet.com host name, so it never appears in a URL or a log line.

import { fetchBounded, ProviderError } from "../ai/http";
import { readIntegrationKey } from "../ai/keys";
import type { CheckInput } from "./types";

const AKISMET_API = "https://rest.akismet.com/1.1";
/** The integration_keys row that holds the Akismet key. */
export const AKISMET_KEY_NAME = "akismet";
/** Akismet's own "certain spam" hint scores 1; a plain spam answer scores a little lower. */
const SCORE_CERTAIN_SPAM = 1;
const SCORE_SPAM = 0.9;

export interface AkismetVerdict {
  label: "spam" | "clean";
  score: number;
}

export const readAkismetKey = (env: Env): Promise<string | null> => readIntegrationKey(env, AKISMET_KEY_NAME);

function checkFields(env: Env, key: string, input: CheckInput): URLSearchParams {
  return new URLSearchParams({
    api_key: key,
    blog: env.SITE_ORIGIN,
    user_ip: input.ip,
    user_agent: input.userAgent,
    permalink: input.permalink,
    comment_type: input.kind === "comment" ? "comment" : "contact-form",
    comment_author: input.name,
    comment_author_email: input.email ?? "",
    comment_content: input.body,
    blog_charset: "UTF-8",
  });
}

const post = (path: string, form: URLSearchParams) =>
  fetchBounded(`${AKISMET_API}/${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });

export async function akismetCheck(env: Env, key: string, input: CheckInput): Promise<AkismetVerdict> {
  const { text, headers } = await post("comment-check", checkFields(env, key, input));
  if (text === "true") return { label: "spam", score: headers.get("X-akismet-pro-tip") === "discard" ? SCORE_CERTAIN_SPAM : SCORE_SPAM };
  if (text === "false") return { label: "clean", score: 0 };
  // "invalid" or anything else means the key or request was refused; the item stays unchecked.
  throw new ProviderError("Akismet refused the check.");
}

/** Mark as spam and Not spam teach Akismet about this site. */
export async function akismetSubmit(env: Env, key: string, input: CheckInput, verdict: "spam" | "ham"): Promise<void> {
  const { text } = await post(verdict === "spam" ? "submit-spam" : "submit-ham", checkFields(env, key, input));
  if (!text.startsWith("Thanks")) throw new ProviderError("Akismet refused the report.");
}

export async function akismetVerifyKey(env: Env, key: string): Promise<boolean> {
  const { text } = await post("verify-key", new URLSearchParams({ api_key: key, blog: env.SITE_ORIGIN }));
  return text === "valid";
}
