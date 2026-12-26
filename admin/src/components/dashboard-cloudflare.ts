// The Dashboard's Cloudflare row (Dashboard mockup): Visitors, from Cloudflare Web Analytics, and
// Cloudflare this month, the account's usage against what the Workers Paid plan includes with a cost
// worked out from Cloudflare's published prices. Both come from GET /dashboard/cloudflare, which asks
// Cloudflare with the owner's read-only token, so the row loads after the rest of the dashboard and a
// slow or failing Cloudflare never holds the other panels up.

import { api } from "../api";
import { h, replace } from "../dom";
import { compact, lineChart, meter, type Series, swatch } from "./dashboard-charts";
import { bone } from "./lists-loading";
import { errorMessage } from "./ui";

type Period = "7d" | "30d" | "12m";

export interface Visitors {
  visits: number;
  pageViews: number;
  /** The same figures for the period before, for the change beside each; null when Cloudflare has none. */
  visitsBefore: number | null;
  pageViewsBefore: number | null;
  /** Bucket keys (days as YYYY-MM-DD, months as YYYY-MM) with a value per bucket for each line. */
  keys: string[];
  visitsSeries: number[];
  pageViewsSeries: number[];
  topPages: { path: string; title: string | null; views: number }[];
  sources: { name: string; visits: number }[];
}

export interface UsageMeter {
  id: string;
  label: string;
  used: number;
  included: number;
  unit: "count" | "ms" | "bytes" | "gbSeconds";
}

export interface Usage {
  /** The first and last day counted, YYYY-MM-DD, in UTC as Cloudflare bills. */
  from: string;
  to: string;
  estimate: number;
  projected: number;
  meters: UsageMeter[];
}

export interface CloudflareRow {
  /** Null with a message when Cloudflare could not answer for that panel; the other panel still shows. */
  visitors: Visitors | null;
  visitorsError: string | null;
  usage: Usage | null;
  usageError: string | null;
}

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const monthShort = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const dayOf = (key: string): Date => new Date(`${key.length === 7 ? `${key}-01` : key}T00:00:00Z`);
const bucketLabel = (key: string): string => (key.length === 7 ? monthShort.format(dayOf(key)) : dayMonth.format(dayOf(key)));
const number = (value: number): string => value.toLocaleString("en-GB");
const money = (value: number): string => `$${value.toFixed(2)}`;

/** The change on the period before, as "+12%"; nothing when there is no earlier figure to compare with. */
function change(now: number, before: number | null): HTMLElement | null {
  if (!before) return null;
  const percent = Math.round(((now - before) / before) * 100);
  return h("span", { class: ["dash-delta", percent < 0 && "dash-delta-down"] }, `${percent >= 0 ? "+" : "−"}${Math.abs(percent)}%`);
}

function stat(label: string, value: string, delta: HTMLElement | null): HTMLElement {
  return h("div", { class: "dash-vstat" }, h("span", { class: "dash-sub" }, label), h("b", {}, value), delta);
}

/** A ranked list with a bar per row, the longest row full width. */
function barList(title: string, rows: { name: string; value: number }[]): HTMLElement {
  const largest = Math.max(1, ...rows.map((row) => row.value));
  return h(
    "div",
    { class: "dash-barlist" },
    h("h3", { class: "dash-subtitle" }, title),
    rows.length
      ? rows.map((row) => h("div", { class: "dash-bl" }, h("span", { class: "ellipsis" }, row.name), meter(row.value / largest, "dash-bl-bar"), h("b", {}, number(row.value))))
      : h("p", { class: "dash-sub" }, "Nothing counted yet."),
  );
}

function head(id: string, title: string, aside: string): HTMLElement {
  return h("div", { class: "dash-card-head" }, h("h2", { id, class: "dash-title" }, title), h("span", { class: "dash-sub" }, aside));
}

function visitorsPanel(visitors: Visitors | null, error: string | null): HTMLElement {
  const section = h("section", { class: ["panel", "dash-card"], "aria-labelledby": "dash-visitors" }, head("dash-visitors", "Visitors", "Cloudflare Web Analytics, no cookies"));
  if (!visitors) {
    section.append(h("p", { class: "dash-sub" }, error ?? "No visits yet."));
    return section;
  }
  const perVisit = visitors.visits ? (visitors.pageViews / visitors.visits).toFixed(1) : "0";
  const labels = visitors.keys.map(bucketLabel);
  const series: Series[] = [
    { name: "Page views", tone: 1, values: visitors.pageViewsSeries },
    { name: "Visits", tone: 2, values: visitors.visitsSeries },
  ];
  section.append(
    h("div", { class: "dash-vstats" }, stat("Visits", number(visitors.visits), change(visitors.visits, visitors.visitsBefore)), stat("Page views", number(visitors.pageViews), change(visitors.pageViews, visitors.pageViewsBefore)), stat("Pages per visit", perVisit, null)),
    h("div", { class: "dash-legend" }, series.map((one) => h("span", {}, swatch(one.tone), one.name))),
    lineChart(labels, series, (index) => labels[index] ?? "", "Visits and page views over the period"),
    h(
      "div",
      { class: "dash-vlists" },
      barList("Top pages", visitors.topPages.map((page) => ({ name: page.title ?? page.path, value: page.views }))),
      barList("Where visits come from", visitors.sources.map((source) => ({ name: source.name, value: source.visits }))),
    ),
  );
  return section;
}

/** Short counts as the mockup writes them: 212, 3,000, 14K, 2.9M, 25B. */
function count(value: number): string {
  if (value < 10_000) return number(value);
  return value >= 1_000_000_000 ? `${+(value / 1_000_000_000).toFixed(1)}B` : compact(value);
}

function amount(value: number, unit: UsageMeter["unit"]): string {
  if (unit === "bytes") return value >= 1024 ** 3 ? `${+(value / 1024 ** 3).toFixed(1)} GB` : `${+(value / 1024 ** 2).toFixed(1)} MB`;
  if (unit === "gbSeconds") return `${count(value)} GB-s`;
  return unit === "ms" ? `${count(value)} ms` : count(value);
}

/** The month's last day, for "Expected by 31 Dec". */
const lastDayOfMonth = (key: string): Date => {
  const day = dayOf(key);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0));
};

function usagePanel(usage: Usage | null, error: string | null): HTMLElement {
  // As the mock writes it: "1–26 Dec". The range never leaves one month, since billing starts on the 1st.
  const range = usage ? `${dayOf(usage.from).getUTCDate()}–${dayMonth.format(dayOf(usage.to))}` : "";
  const section = h("section", { class: ["panel", "dash-card"], "aria-labelledby": "dash-cost" }, head("dash-cost", "Cloudflare this month", range));
  if (!usage) {
    section.append(h("p", { class: "dash-sub" }, error ?? "No usage yet."));
    return section;
  }
  const over = usage.estimate > 5;
  section.append(
    h("div", { class: "dash-cost" }, h("b", {}, money(usage.estimate)), h("span", { class: "dash-sub" }, over ? "estimated so far: the Workers Paid plan and what went over it" : "estimated so far: the Workers Paid plan, nothing over what it includes")),
    h("div", { class: "dash-proj" }, `Expected by ${dayMonth.format(lastDayOfMonth(usage.to))}: `, h("b", {}, money(usage.projected))),
    h(
      "div",
      { class: "dash-meters" },
      usage.meters.map((one) =>
        h("div", { class: "dash-mt" }, h("div", { class: "dash-ml" }, h("span", {}, one.label), h("b", {}, amount(one.used, one.unit), " ", h("em", {}, `of ${one.unit === "ms" ? count(one.included) : amount(one.included, one.unit)}`))), meter(one.included ? one.used / one.included : 0, one.used > one.included ? "dash-meter-over" : undefined)),
      ),
    ),
    h("span", { class: ["dash-sub", "dash-cost-foot"] }, "From Cloudflare's usage for this site and its published prices. Your invoice may differ: other Workers on the account share the plan."),
  );
  return section;
}

function loadingRow(): HTMLElement[] {
  const card = () => h("section", { class: ["panel", "dash-sk-card"], "aria-hidden": "true" }, bone("lists-sk-w60p", "dash-sk-heading"), bone("dash-sk-block"));
  return [card(), card()];
}

/** The row, drawn as two grey cards until Cloudflare answers. */
export function cloudflareRow(period: Period): HTMLElement {
  const row = h("div", { class: "dash-row", "aria-busy": "true" }, loadingRow());
  api
    .get<CloudflareRow>(`/dashboard/cloudflare?period=${period}`)
    .then((data) => replace(row, visitorsPanel(data.visitors, data.visitorsError), usagePanel(data.usage, data.usageError)))
    .catch((error: unknown) => {
      const message = errorMessage(error);
      replace(row, visitorsPanel(null, message), usagePanel(null, message));
    })
    .finally(() => row.removeAttribute("aria-busy"));
  return row;
}
