// Dates and numbers as the admin shows them: "21 Dec 2026", "Edited 20 Dec", "24 Dec, 09:00", "15 left".

import { NOTE_LIMITS } from "../../../src/config";
import { relativeTime } from "../../../src/lib/relative-time";
import { session } from "../session";

const DAY_MS = 86_400_000;

const dayMonthFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const dayMonthYearFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long" });
const longDayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });

/** Browsers shorten September to "Sept" in British English; the admin gives every month three letters. */
const threeLetterMonth = (date: string): string => date.replace("Sept", "Sep");

export const formatDate = (iso: string): string => threeLetterMonth(dayMonthYearFormat.format(new Date(iso)));
export const formatDayMonth = (iso: string): string => threeLetterMonth(dayMonthFormat.format(new Date(iso)));
export const formatDateTime = (iso: string): string => `${formatDayMonth(iso)}, ${time.format(new Date(iso))}`;
/** "Monday, 21 December". */
export const formatLongDay = (date: Date = new Date()): string => `${weekday.format(date)}, ${longDayMonth.format(date)}`;

// When an entry goes live is chosen in the site's time zone and shown in it, as in WordPress. What people did
// (an edit, a comment, a sign-in) is on the reader's own clock. The browser's zone stands in until /me is read.
const onSiteClock = (iso: string, options: Intl.DateTimeFormatOptions): string => threeLetterMonth(new Intl.DateTimeFormat("en-GB", { ...options, timeZone: session.siteTimeZone ?? undefined }).format(new Date(iso)));

/** "21 Dec 2026" on the site's clock. */
export const siteDate = (iso: string): string => onSiteClock(iso, { day: "numeric", month: "short", year: "numeric" });
/** "21 Dec" on the site's clock. */
export const siteDayMonth = (iso: string): string => onSiteClock(iso, { day: "numeric", month: "short" });
/** "21 Dec, 09:00" on the site's clock. */
export const siteDateTime = (iso: string): string => `${siteDayMonth(iso)}, ${onSiteClock(iso, { hour: "2-digit", minute: "2-digit" })}`;
/** "Mon 28, 09:00" on the site's clock. */
export const siteWeekdayTime = (iso: string): string => `${onSiteClock(iso, { weekday: "short" })} ${onSiteClock(iso, { day: "numeric" })}, ${onSiteClock(iso, { hour: "2-digit", minute: "2-digit" })}`;
/** "2026-12-21", the day on the site's clock. */
export const siteDayKey = (iso: string): string => onSiteClock(iso, { day: "2-digit", month: "2-digit", year: "numeric" }).split("/").reverse().join("-");

/** "Edited 20 Dec" for drafts, the schedule for scheduled posts, the date for published ones. */
export function entryDate(entry: { status: string; updated_at: string; published_at: string | null; scheduled_for: string | null }): string {
  if (entry.status === "scheduled" && entry.scheduled_for) return siteDateTime(entry.scheduled_for);
  if (entry.status === "published" && entry.published_at) return siteDate(entry.published_at);
  return `Edited ${formatDayMonth(entry.updated_at)}`;
}

/** "now", "5 minutes ago", "yesterday", then the date and time, in this browser's time zone. */
export const ago = (iso: string, now: number = Date.now()): string => relativeTime(iso, now, "en-GB");

/** Whole calendar days between a moment and now, in this browser's time zone. */
function calendarDaysAgo(iso: string, now: Date): number {
  const then = new Date(iso);
  // Compared as UTC days, so a day with a clock change still counts as one.
  const dayNumber = (date: Date): number => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
  return dayNumber(now) - dayNumber(then);
}

/** "21 Dec", with the year once it is not this one. */
export const shortDate = (iso: string, now: Date = new Date()): string => (new Date(iso).getFullYear() === now.getFullYear() ? formatDayMonth(iso) : formatDate(iso));

/** "09:41" today, "yesterday", then the date. */
export function clockTime(iso: string, now: Date = new Date()): string {
  const days = calendarDaysAgo(iso, now);
  if (days <= 0) return time.format(new Date(iso));
  return days === 1 ? "yesterday" : shortDate(iso, now);
}

/** "Today 09:41", "Yesterday 22:03", then "21 Dec, 09:41". */
export function clockDayTime(iso: string, now: Date = new Date()): string {
  const days = calendarDaysAgo(iso, now);
  const clock = time.format(new Date(iso));
  if (days <= 0) return `Today ${clock}`;
  return days === 1 ? `Yesterday ${clock}` : `${shortDate(iso, now)}, ${clock}`;
}

export const greeting = (date: Date = new Date()): string => (date.getHours() < 12 ? "Good morning" : date.getHours() < 18 ? "Good afternoon" : "Good evening");

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
/** From this many of a unit the decimal says nothing useful: "22 MB", but "2.4 MB". */
const WHOLE_FROM = 10;

const sized = (amount: number, unit: string): string => `${amount < WHOLE_FROM ? amount.toFixed(1) : Math.round(amount)} ${unit}`;

export function fileSize(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / KB)} KB`;
  return bytes < GB ? sized(bytes / MB, "MB") : sized(bytes / GB, "GB");
}

/** The first words of a text on one line, cut between words with "…" when there is more. */
export function firstWords(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max + 1);
  const end = cut.lastIndexOf(" ");
  return `${(end > 0 ? cut.slice(0, end) : line.slice(0, max)).replace(/[\s,;:.–-]+$/, "")}…`;
}

/** The note box's counter (Notes, NotesWriting and NotesOverLimit mockups): amber from NOTE_LIMITS.warnLeft characters left, red when over. */
export function noteCounter(length: number): { text: string; state: "" | "warn" | "over" } {
  const left = NOTE_LIMITS.chars - length;
  if (left < 0) return { text: `${-left} over`, state: "over" };
  return { text: `${left} left`, state: left <= NOTE_LIMITS.warnLeft ? "warn" : "" };
}

/** Says which menus still link to a page that has just left the site; empty when none does. */
export const stillLinked = (menus: string[]): string => (menus.length ? ` The ${menus.join(" and ")} ${menus.length === 1 ? "menu still links" : "menus still link"} to it.` : "");
