// POST /_kaku/forms/newsletter: a newsletter signup from the form at the end of posts and on the
// home page. Only while Integrations has the signup on. The same guards as the contact form run here
// (the origin and size in src/app.ts, then Turnstile, the hidden field and the per-visitor limit);
// the address then goes to Buttondown, and nothing is stored in Kaku.

import { readSettings } from "../db/settings";
import { normalizePath, PathError } from "../lib/paths";
import { newsletterNoticeIds, type NewsletterErrorCode } from "../render/newsletter";
import { readButtondownKey, subscribeToButtondown } from "./buttondown";
import { formEmail, formFailureResponse, gateChecks, honeypotFilled, plainResponse, readFormBody, requestIp, seeOther } from "./common";

/** A page path the redirect may go back to: plain ASCII path characters only, so it can never leave the site. */
const RETURN_PATH = /^\/[a-z0-9/._~-]{0,300}$/;

/** The page the form was on, from its hidden `page` field; the home page when it is missing or odd. */
function returnPath(form: URLSearchParams): string {
  try {
    const path = normalizePath(form.get("page") ?? "/");
    return RETURN_PATH.test(path) && !path.startsWith("//") ? path : "/";
  } catch (error) {
    if (error instanceof PathError) return "/";
    throw error;
  }
}

const refuse = (path: string, code: NewsletterErrorCode) => seeOther(`${path}?newsletter-error=${code}#${newsletterNoticeIds.error(code)}`);
const sent = (path: string) => seeOther(`${path}?newsletter=sent#${newsletterNoticeIds.sent}`);

/** The method, origin and declared size are already checked (cheapFormRefusal in src/app.ts). */
export async function handleNewsletterForm(request: Request, env: Env): Promise<Response> {
  const integrations = await readSettings(env.DB, "integrations");
  if (!integrations.newsletter) return plainResponse(404, "There is no newsletter signup here.");
  let form: URLSearchParams;
  try {
    form = await readFormBody(request, env);
  } catch (error) {
    return formFailureResponse(error);
  }
  const path = returnPath(form);
  const gate = await gateChecks(env, form, "newsletterSignup", "newsletter", requestIp(request));
  // gateChecks answers only with codes every form shares, all of which the newsletter form shows.
  if (gate) return refuse(path, gate as NewsletterErrorCode);
  // The hidden field was filled: answered as sent so a script learns nothing, and nothing is sent on.
  if (honeypotFilled(form)) return sent(path);

  const email = formEmail(form, true);
  if (!email) return refuse(path, "invalid");
  const key = await readButtondownKey(env);
  if (!key) return refuse(path, "unavailable");
  return (await subscribeToButtondown(key, email)) === "subscribed" ? sent(path) : refuse(path, "unavailable");
}
