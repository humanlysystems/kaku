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
import { checksOnFor, senderFor } from "./checks";
import { type ChecksQueueMessage, queueChecks } from "./checks-queue";
import { emailHash, formEmail, formFailureResponse, formText, gateChecks, honeypotFilled, plainResponse, readFormBody, requestIp, seeOther } from "./common";
import { isSpamNetwork, networkHash } from "./network";
import { auditStatement } from "../db/audit";

const refuse = (code: FormErrorCode) => seeOther(`${CONTACT_PAGE_PATH}?message-error=${code}#${noticeIds.messageError(code)}`);
const sent = () => seeOther(`${CONTACT_PAGE_PATH}?message=sent#${noticeIds.messageSent}`);

/** The method, origin and declared size are already checked (cheapFormRefusal in src/app.ts). */
export async function handleContactForm(request: Request, env: Env): Promise<Response> {
  const emailSettings = await readSettings(env.DB, "email");
  if (!emailSettings.contactForm) return plainResponse(404, "There is no contact form here.");
  let form: URLSearchParams;
  try {
    form = await readFormBody(request, env);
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
  const network = await networkHash(env, ip);
  const spam = await isSpamNetwork(env.DB, network);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, status, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, name, email, await emailHash(env, email), body, spam ? "spam" : "new", nowIso(), spam ? "" : network),
    ...(spam ? [auditStatement(env.DB, { userId: null, action: "message_marked_spam", target: `${id}:network`, outcome: "done" })] : []),
  ]);
  // The visitor gets the usual answer, so a spammer learns nothing; no provider is asked and no email goes out.
  if (spam) return sent();
  const integrations = await readSettings(env.DB, "integrations");
  const checksOn = checksOnFor(integrations, "message");
  const tasks: ChecksQueueMessage[] = [];
  if (checksOn || emailSettings.translateMessages) tasks.push({ task: "check_message", id, sender: senderFor(integrations, "message", { ip, userAgent: userAgent(request) }), translate: emailSettings.translateMessages });
  // Its own message, so the email never waits on, or fails with, a provider.
  tasks.push({ task: "notify_messages" });
  await queueChecks(env, tasks);
  return sent();
}
