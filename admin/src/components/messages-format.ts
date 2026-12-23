// Messages as the inbox shows them: list times ("08:12", "Yesterday", "Mon", "18 Dec"), the subject,
// language names, and the address a reply goes to.

import type { AiProviderId } from "./integrations-types";
import { clockTime, formatDate, formatDayMonth } from "./format";

export type MessageStatus = "new" | "read" | "spam" | "archived";

export interface Message {
  id: string;
  name: string;
  email: string;
  body: string;
  body_translated: string | null;
  language: string | null;
  /** Whose AI model translated it; null for messages translated before this was recorded. */
  translated_by: AiProviderId | null;
  spam_score: number | null;
  status: MessageStatus;
  note: string | null;
  created_at: string;
}

const DAY_MS = 86_400_000;
/** Within this many days the list shows a weekday instead of a date. */
const WEEKDAY_DAYS = 6;
const SPAM_SCORE_DIGITS = 2;

const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const languages = new Intl.DisplayNames(["en"], { type: "language" });

const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Whole calendar days between the message and today, in the person's own time zone. */
const daysAgo = (iso: string, now: Date): number => Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY_MS);

export function listTime(iso: string, now: Date = new Date()): string {
  const days = daysAgo(iso, now);
  if (days <= 0) return clockTime(iso);
  if (days === 1) return "Yesterday";
  if (days <= WEEKDAY_DAYS) return weekday.format(new Date(iso));
  return new Date(iso).getFullYear() === now.getFullYear() ? formatDayMonth(iso) : formatDate(iso);
}

/** "Spanish" for "es"; the code itself when the browser does not know it. */
export function languageName(code: string): string {
  try {
    return languages.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "ES" for "es-MX", for the small language pill in the list. */
export const languageCode = (code: string): string => (code.split("-")[0] ?? code).toUpperCase();

export const spamScore = (score: number): string => score.toFixed(SPAM_SCORE_DIGITS);

// A plain address only: anything that could add mailto fields (?, &, #) or extra recipients means
// no Reply by email link rather than a link that does something the person did not ask for.
const PLAIN_ADDRESS = /^[^\s@?&#,;<>"]+@[^\s@?&#,;<>"]+\.[^\s@?&#,;<>"]+$/;

export const replyAddress = (email: string): string | null => (PLAIN_ADDRESS.test(email) ? `mailto:${email}` : null);

/** The text the inbox shows first: the translation when there is one. */
export const shownText = (message: Message): string => message.body_translated ?? message.body;

/** A first line longer than this is a paragraph rather than a subject. */
const SUBJECT_MAX = 120;

/**
 * The heading and the text under it. The contact form has one text field, so the first line is the
 * subject. When that line is all there is, or is a whole paragraph, the text keeps it.
 */
export function subjectAndText(text: string): { subject: string; text: string } {
  const [, subject = "", rest = ""] = /^([^\n]*)([\s\S]*)$/.exec(text.trim()) ?? [];
  return { subject: subject.trim(), text: rest.trim() && subject.length <= SUBJECT_MAX ? rest.trim() : text };
}

/** Paragraphs split on blank lines, with single line breaks kept inside each. */
export const paragraphs = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
