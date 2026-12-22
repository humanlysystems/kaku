// Times as people say them: "now", "5 minutes ago", "yesterday", then the date and time once a week
// has passed. One function serves the admin and the public pages, so both read the same.
//
// It runs in the visitor's browser, so the time zone is theirs. The browser's own Intl does the
// wording in the page's language, which moment.js would need a language file for.

/**
 * RELATIVE_TIME_SCRIPT sends this function's own source to the browser, so it keeps to plain code:
 * no imports, no outside names and no functions inside it.
 */
export function relativeTime(iso: string, now: number, locale: string | undefined): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  const words = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (seconds < 45) return words.format(0, "second");
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return words.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return words.format(-hours, "hour");
  const days = Math.round(hours / 24);
  if (days < 7) return words.format(-days, "day");
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/**
 * The script a page with comments loads. It rewrites each <time data-relative> once a minute and puts
 * the exact local time in its tooltip. Without it, or when the browser refuses the page's language,
 * the date the server wrote stays.
 */
export const RELATIVE_TIME_SCRIPT = `(() => {
const relativeTime = ${relativeTime.toString()};
const locale = document.documentElement.lang || undefined;
const update = () => {
  for (const element of document.querySelectorAll("time[data-relative]")) {
    element.textContent = relativeTime(element.dateTime, Date.now(), locale);
    element.title = new Date(element.dateTime).toLocaleString(locale, { dateStyle: "long", timeStyle: "short" });
  }
};
try {
  update();
  setInterval(update, 60000);
} catch {}
})();
`;
