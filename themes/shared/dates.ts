// Short dates for the lists of every theme. The shared formatDate gives the full date a post shows;
// lists need the month and day under a year heading, or a short date with the year. Both follow the
// site's date format and time zone, the same way the shared core picks its locale.

import type { SiteData } from "../../src/render/types";

type DateKind = "month-day" | "year" | "short";

const OPTIONS: Record<SiteData["dateFormat"], Record<DateKind, Intl.DateTimeFormatOptions>> = {
  "d MMMM yyyy": { "month-day": { day: "numeric", month: "short" }, year: { year: "numeric" }, short: { day: "numeric", month: "short", year: "numeric" } },
  "MMMM d, yyyy": { "month-day": { month: "short", day: "numeric" }, year: { year: "numeric" }, short: { month: "short", day: "numeric", year: "numeric" } },
  // Month and day for this format are cut from the short date, so this entry is never used.
  "yyyy-MM-dd": { "month-day": {}, year: { year: "numeric" }, short: { year: "numeric", month: "2-digit", day: "2-digit" } },
};

const LOCALE: Record<SiteData["dateFormat"], string> = { "d MMMM yyyy": "en-GB", "MMMM d, yyyy": "en-US", "yyyy-MM-dd": "en-CA" };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(site: SiteData, kind: DateKind): Intl.DateTimeFormat {
  const key = `${site.dateFormat}|${site.timeZone}|${kind}`;
  let format = formatters.get(key);
  if (!format) {
    const options = OPTIONS[site.dateFormat][kind];
    try {
      format = new Intl.DateTimeFormat(LOCALE[site.dateFormat], { ...options, timeZone: site.timeZone });
    } catch {
      // An unknown time zone falls back to UTC, as the shared core does, rather than failing the build.
      format = new Intl.DateTimeFormat(LOCALE[site.dateFormat], { ...options, timeZone: "UTC" });
    }
    formatters.set(key, format);
  }
  return format;
}

/** British English shortens September to "Sept"; every month here takes three letters. */
const threeLetterMonth = (date: string): string => date.replace("Sept", "Sep");

/** "18 Dec" or "Dec 18", for a row under its year heading. The ISO format keeps "12-18". */
export const monthDay = (site: SiteData, iso: string): string =>
  site.dateFormat === "yyyy-MM-dd" ? shortDate(site, iso).slice("yyyy-".length) : threeLetterMonth(formatter(site, "month-day").format(new Date(iso)));

export const yearOf = (site: SiteData, iso: string): string => formatter(site, "year").format(new Date(iso));

/** "18 Dec 2026", "Dec 18, 2026" or "2026-12-18". */
export const shortDate = (site: SiteData, iso: string): string => threeLetterMonth(formatter(site, "short").format(new Date(iso)));
