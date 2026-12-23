// The optional checks that run after a comment or contact message is stored: the AI spam check,
// Akismet and translation. They run away from the visitor's request (in the checks queue or the cron), and
// none of them ever throws: a provider that fails leaves the item unchecked, and it waits for a person.

import { readSettings } from "../db/settings";
import { activeConnection } from "../ai/config";
import { completeChat, type ModelConnection } from "../ai/client";
import { detectLanguageRequest, parseLanguageAnswer, parseSpamAnswer, sameLanguage, spamRequest, type SpamAnswer, translateRequest, translationProblem } from "../ai/prompts";
import { akismetCheck, akismetSubmit, readAkismetKey } from "./akismet";
import type { CheckedKind, CheckInput, CheckVerdict, Translation } from "./types";

/** What one check concluded; "failed" means it was on but could not answer. */
type SingleOutcome = { label: "spam" | "unsure" | "clean"; score: number } | { label: "failed" };

const switchFor = (kind: CheckedKind): "comments" | "messages" => (kind === "comment" ? "comments" : "messages");

function logFailure(event: string, detail: Record<string, unknown>, error: unknown): void {
  // Provider errors carry fixed messages; nothing from the checked text or a key reaches the log.
  console.error(JSON.stringify({ event, ...detail, error: error instanceof Error ? error.message : "unknown" }));
}

export async function runChecks(env: Env, input: CheckInput): Promise<CheckVerdict> {
  try {
    const integrations = await readSettings(env.DB, "integrations");
    const outcomes: SingleOutcome[] = [];
    if (integrations.aiSpam[switchFor(input.kind)]) outcomes.push(await aiSpamOutcome(env, input));
    // Akismet needs the sender's IP, which only the checks queue message carries. A cron re-check
    // has none, so Akismet sits that run out rather than being sent an empty address or counted as failed.
    if (integrations.akismet[switchFor(input.kind)] && input.ip !== "") outcomes.push(await akismetOutcome(env, input));
    return combineOutcomes(outcomes);
  } catch (error) {
    logFailure("checks_failed", { kind: input.kind, id: input.id }, error);
    return { label: "unchecked", score: null };
  }
}

/**
 * Spam from any check wins. Otherwise a check that was on but failed keeps the item unchecked, so it
 * waits rather than going up on the word of the checks that did answer. Then unsure beats clean.
 * Unchecked always carries a null score, even when one check answered: the null score is what marks
 * the item for the cron to try again.
 */
export function combineOutcomes(outcomes: SingleOutcome[]): CheckVerdict {
  const answered = outcomes.filter((outcome): outcome is Exclude<SingleOutcome, { label: "failed" }> => outcome.label !== "failed");
  const score = answered.length ? Math.max(...answered.map((outcome) => outcome.score)) : null;
  if (answered.some((outcome) => outcome.label === "spam")) return { label: "spam", score };
  if (answered.length === 0 || answered.length < outcomes.length) return { label: "unchecked", score: null };
  if (answered.some((outcome) => outcome.label === "unsure")) return { label: "unsure", score };
  return { label: "clean", score };
}

async function aiSpamOutcome(env: Env, input: CheckInput): Promise<SingleOutcome> {
  const connection = await activeConnection(env);
  if (!connection) return { label: "failed" };
  try {
    const answer = (await askForSpamVerdict(env, connection, input)) ?? (await askForSpamVerdict(env, connection, input));
    return answer ?? { label: "failed" };
  } catch (error) {
    logFailure("ai_spam_check_failed", { kind: input.kind, id: input.id, provider: connection.provider }, error);
    return { label: "failed" };
  }
}

async function askForSpamVerdict(env: Env, connection: ModelConnection, input: CheckInput): Promise<SpamAnswer | null> {
  return parseSpamAnswer(await completeChat(env, connection, spamRequest(input.kind, input.name, input.body)));
}

async function akismetOutcome(env: Env, input: CheckInput): Promise<SingleOutcome> {
  const key = await readAkismetKey(env);
  if (!key) return { label: "failed" };
  try {
    return await akismetCheck(env, key, input);
  } catch (error) {
    logFailure("akismet_check_failed", { kind: input.kind, id: input.id }, error);
    return { label: "failed" };
  }
}

/**
 * Translates a contact message into the site's language. Null when translation is off, no AI model
 * works, the message is already in the site's language, or the reply fails the guardrails twice.
 */
export async function translateMessage(env: Env, text: string): Promise<Translation | null> {
  try {
    if (!(await readSettings(env.DB, "email")).translateMessages) return null;
    const connection = await activeConnection(env);
    if (!connection) return null;
    const siteLanguage = (await readSettings(env.DB, "general")).language;
    const language = parseLanguageAnswer(await completeChat(env, connection, detectLanguageRequest(text)));
    if (!language || sameLanguage(language, siteLanguage)) return null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const reply = await completeChat(env, connection, translateRequest(text, siteLanguage));
      const problem = translationProblem(text, reply);
      if (!problem) return { language, text: reply, provider: connection.provider };
      console.warn(JSON.stringify({ event: "translation_rejected", attempt, problem, provider: connection.provider }));
    }
    return null;
  } catch (error) {
    logFailure("translation_failed", {}, error);
    return null;
  }
}

/** Mark as spam and Not spam, reported back so Akismet learns the site. Does nothing when Akismet is off for this kind. */
export async function reportToAkismet(env: Env, input: CheckInput, verdict: "spam" | "ham"): Promise<void> {
  try {
    if (!(await readSettings(env.DB, "integrations")).akismet[switchFor(input.kind)]) return;
    const key = await readAkismetKey(env);
    if (key) await akismetSubmit(env, key, input, verdict);
  } catch (error) {
    logFailure("akismet_report_failed", { kind: input.kind, id: input.id, verdict }, error);
  }
}
