// Dates and numbers as the admin shows them: "21 Dec 2026", "Edited 20 Dec", "24 Dec, 09:00".

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const dayMonthYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const longDay = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });

export const formatDate = (iso: string): string => dayMonthYear.format(new Date(iso));
export const formatDayMonth = (iso: string): string => dayMonth.format(new Date(iso));
export const formatDateTime = (iso: string): string => `${dayMonth.format(new Date(iso))}, ${time.format(new Date(iso))}`;
export const formatLongDay = (date: Date = new Date()): string => longDay.format(date);

/** "Edited 20 Dec" for drafts, the schedule for scheduled posts, the date for published ones. */
export function entryDate(entry: { status: string; updated_at: string; published_at: string | null; scheduled_for: string | null }): string {
  if (entry.status === "scheduled" && entry.scheduled_for) return formatDateTime(entry.scheduled_for);
  if (entry.status === "published" && entry.published_at) return formatDate(entry.published_at);
  return `Edited ${formatDayMonth(entry.updated_at)}`;
}

/** "3 min ago", "2 h ago", then the date. */
export function ago(iso: string, now: number = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return formatDate(iso);
}

export const greeting = (date: Date = new Date()): string => (date.getHours() < 12 ? "Good morning" : date.getHours() < 18 ? "Good afternoon" : "Good evening");

export const fileSize = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
