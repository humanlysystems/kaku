// POST /_kaku/forms/contact: a message from the contact form on /contact. Only while Email and forms
// has the form on. Turnstile, the hidden field and the per-visitor limit run here; the optional spam
// checks, translation and the email to whoever gets messages run after the visitor has their answer.

import { FORMS } from "../config";
import { readSettings } from "../db/settings";
import { userAgent } from "../http/request";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { livePointer } from "../publisher/pointer";
import { CONTACT_PAGE_PATH, type FormErrorCode, noticeIds } from "../render/comments";
import { checkMessage, notifyNewMessage, type SenderMeta } from "./checks";
import { emailHash, formEmail, formFailureResponse, formText, gateChecks, honeypotFilled, ipHash, isSameOriginPost, plainResponse, readFormBody, requestIp, seeOther } from "./common";

const refuse = (code: FormErrorCode) => seeOther(`${CONTACT_PAGE_PATH}?message-error=${code}#${noticeIds.messageError(code)}`);
const sent = () => seeOther(`${CONTACT_PAGE_PATH}?message=sent#${noticeIds.messageSent}`);

/** The checks, translation and notification, away from the visitor's request. */
async function afterStore(env: Env, messageId: string, sender: SenderMeta, translate: boolean): Promise<void> {
  const keptInInbox = await checkMessage(env, messageId, sender, translate);
  if (!keptInInbox) return;
  try {
    await notifyNewMessage(env, (await livePointer(env)).adminPath);
  } catch (error) {
    console.error(JSON.stringify({ event: "message_notify_failed", id: messageId, error: error instanceof Error ? error.message : "unknown" }));
  }
}

export async function handleContactForm(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const emailSettings = await readSettings(env.DB, "email");
  if (!emailSettings.contactForm) return plainResponse(404, "There is no contact form here.");
  if (!isSameOriginPost(request, env.SITE_ORIGIN)) return plainResponse(403, "This form did not come from the site.");
  let form: URLSearchParams;
  try {
    form = await readFormBody(request);
  } catch (error) {
    return formFailureResponse(error);
  }
  const ip = requestIp(request);
  const gate = await gateChecks(env, form, "contactMessage", "contact", ip);
  if (gate) return refuse(gate);
  // The hidden field was filled: answered as sent so a script learns nothing, and not stored.
  if (honeypotFilled(form)) return sent();

  const name = formText(form, "name", { min: 1, max: FORMS.nameChars });
  const email = formEmail(form, true);
  const body = formText(form, "body", { min: 1, max: FORMS.bodyChars });
  if (name === null || !email || body === null) return refuse("invalid");

  const id = randomId();
  await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, 'new', ?, ?)")
    .bind(id, name, email, await emailHash(env, email), body, nowIso(), await ipHash(env, ip))
    .run();
  ctx.waitUntil(afterStore(env, id, { ip, userAgent: userAgent(request) }, emailSettings.translateMessages));
  return sent();
}
