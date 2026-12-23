// The four helpers a template may use. They format values Kaku already hands the template; none
// reads anything else or calls out.

import { monthDay, shortDate, yearOf } from "../../themes/shared/dates";
import type { SiteData } from "../render/types";
import type { HelperName } from "./types";

/** The forms {{date value "<form>"}} takes; with no form it is the site's full date format. */
export const DATE_FORMS = ["full", "short", "month-day", "year", "iso"] as const;
export type DateForm = (typeof DATE_FORMS)[number];

export interface HelperContext {
  site: SiteData;
  formatDate(iso: string): string;
  asset(name: string): string;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The first letter of a text as a reader sees it, so an accented or combined letter stays whole. */
export function firstLetter(text: string): string {
  for (const { segment } of graphemes.segment(text.trim())) return segment;
  return "";
}

function formatDate(context: HelperContext, value: unknown, form: unknown): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return "";
  switch ((form ?? "full") as DateForm) {
    case "short":
      return shortDate(context.site, value);
    case "month-day":
      return monthDay(context.site, value);
    case "year":
      return yearOf(context.site, value);
    case "iso":
      return value;
    default:
      return context.formatDate(value);
  }
}

/** Runs a helper on arguments already looked up. The check at build or upload time has made sure of their kinds. */
export function runHelper(name: HelperName, args: readonly unknown[], context: HelperContext): string {
  switch (name) {
    case "date":
      return formatDate(context, args[0], args[1]);
    case "asset":
      return typeof args[0] === "string" ? context.asset(args[0]) : "";
    case "first-letter":
      return typeof args[0] === "string" ? firstLetter(args[0]) : "";
    case "plural": {
      const count = typeof args[0] === "number" ? args[0] : Number.NaN;
      if (!Number.isFinite(count)) return "";
      return `${count} ${count === 1 ? String(args[1] ?? "") : String(args[2] ?? "")}`;
    }
  }
}
