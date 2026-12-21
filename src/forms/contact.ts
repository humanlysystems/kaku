// POST /_kaku/forms/contact: a message from the contact form on /contact. Only while Email and forms
// has the form on. Turnstile, the hidden field and the per-visitor limit run here; the optional spam
// checks, translation and the email to whoever gets messages run from the checks queue
// (src/forms/checks-queue.ts) after the visitor has their answer.

import { FORMS } from "../config";
import { readSettings } from "../db/settings";
import { userAgent } from "../http/request";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { CONTACT_PAGE_PATH, type FormErrorCode, noticeIds } from "../render/comments";
import { checksOnFor } from "./checks";
import { type ChecksQueueMessage, queueChecks } from "./checks-queue";
import { emailHash, formEmail, formFailureResponse, formText, gateChecks, honeypotFilled, ipHash, plainResponse, readFormBody, requestIp, seeOther } from "./common";

const refuse = (code: FormErrorCode) => seeOther(`${CONTACT_PAGE_PATH}?message-error=${code}#${noticeIds.messageError(code)}`);
const sent = () => seeOther(`${CONTACT_PAGE_PATH}?message=sent#${noticeIds.messageSent}`);

/** The method, origin and declared size are already checked (cheapFormRefusal in src/app.ts). */
export async function handleContactForm(request: Request, env: Env): Promise<Response> {
  const emailSettings = await readSettings(env.DB, "email");
  if (!emailSettings.contactForm) return plainResponse(404, "There is no contact form here.");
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
  const checksOn = checksOnFor(await readSettings(env.DB, "integrations"), "message");
  const tasks: ChecksQueueMessage[] = [];
  if (checksOn || emailSettings.translateMessages) tasks.push({ task: "check_message", id, sender: { ip, userAgent: userAgent(request) }, translate: emailSettings.translateMessages });
  // Its own message, so the email never waits on, or fails with, a provider.
  tasks.push({ task: "notify_messages" });
  await queueChecks(env, tasks);
  return sent();
}
