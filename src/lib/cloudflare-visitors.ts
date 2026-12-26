// The Dashboard's Visitors panel: visits, page views, top pages and where visits come from, read from
// Cloudflare Web Analytics for this site's host. Web Analytics counts a visit when a page view comes
// from another site or a direct link, and keeps about six months, so the 12-month view starts where
// Cloudflare's data does.

import { type CloudflareCaller, datasetLimits, graphql, isoDay, type TimeWindow, windows } from "./cloudflare-analytics";

const DATASET = "rumPageloadEventsAdaptiveGroups";
/** Rows per window for the ranked lists; enough that the top four survive merging windows. */
const RANKED_ROWS = 50;
export const TOP_ROWS = 4;

export type VisitorsPeriod = "7d" | "30d" | "12m";

export interface Visitors {
  visits: number;
  pageViews: number;
  visitsBefore: number | null;
  pageViewsBefore: number | null;
  keys: string[];
  visitsSeries: number[];
  pageViewsSeries: number[];
  topPages: { path: string; views: number }[];
  sources: { name: string; visits: number }[];
}

interface Group {
  count?: number;
  sum?: { visits?: number };
  dimensions?: { date?: string; requestPath?: string; refererHost?: string };
}

/** Search engines and social networks, so the list reads Search and Social rather than a dozen hosts. */
const SEARCH_HOSTS = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com|yandex\.[a-z]+|baidu\.com|ecosia\.org|search\.brave\.com|kagi\.com|startpage\.com|qwant\.com)$/;
const SOCIAL_HOSTS = /(^|\.)(t\.co|twitter\.com|x\.com|facebook\.com|fb\.com|instagram\.com|linkedin\.com|lnkd\.in|reddit\.com|bsky\.app|threads\.net|youtube\.com|pinterest\.com|mastodon\.social|tumblr\.com)$/;

export function sourceName(host: string, siteHost: string): string {
  const bare = host.toLowerCase().replace(/^www\./, "");
  if (!bare || bare === siteHost.toLowerCase().replace(/^www\./, "")) return "Direct";
  if (SEARCH_HOSTS.test(bare)) return "Search";
  if (SOCIAL_HOSTS.test(bare)) return "Social";
  return bare;
}

/** The buckets of the chart: days for 7 and 30 days, calendar months for 12. */
export function periodBuckets(period: VisitorsPeriod, now: Date): { keys: string[]; start: Date; previousStart: Date | null } {
  if (period === "12m") {
    const keys = Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1)).toISOString().slice(0, 7));
    return { keys, start: new Date(`${keys[0]}-01T00:00:00Z`), previousStart: null };
  }
  const days = period === "7d" ? 7 : 30;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const keys = Array.from({ length: days }, (_, index) => isoDay(new Date(today - (days - 1 - index) * 86_400_000)));
  const start = new Date(today - (days - 1) * 86_400_000);
  return { keys, start, previousStart: new Date(start.getTime() - days * 86_400_000) };
}

/** One request holding every window's nodes: per-day totals, top paths and top referrers. */
function visitorsQuery(current: TimeWindow[], previous: TimeWindow[]): { query: string; variables: Record<string, string> } {
  const variables: Record<string, string> = {};
  const nodes: string[] = [];
  const filter = (name: string) => `filter: { datetime_geq: $${name}s, datetime_leq: $${name}e, requestHost: $host }`;
  const add = (name: string, window: TimeWindow) => {
    variables[`${name}s`] = window.start.toISOString();
    variables[`${name}e`] = window.end.toISOString();
  };
  current.forEach((window, index) => {
    const name = `w${index}`;
    add(name, window);
    nodes.push(
      `${name}days: ${DATASET}(limit: 400, ${filter(name)}) { count sum { visits } dimensions { date } }`,
      `${name}paths: ${DATASET}(limit: ${RANKED_ROWS}, orderBy: [count_DESC], ${filter(name)}) { count sum { visits } dimensions { requestPath } }`,
      `${name}refs: ${DATASET}(limit: ${RANKED_ROWS}, orderBy: [sum_visits_DESC], ${filter(name)}) { count sum { visits } dimensions { refererHost } }`,
    );
  });
  previous.forEach((window, index) => {
    const name = `p${index}`;
    add(name, window);
    nodes.push(`${name}total: ${DATASET}(limit: 1, ${filter(name)}) { count sum { visits } }`);
  });
  const declarations = Object.keys(variables).map((name) => `$${name}: Time!`).join(", ");
  return { query: `query($accountTag: string!, $host: string!, ${declarations}) { viewer { accounts(filter: { accountTag: $accountTag }) { ${nodes.join(" ")} } } }`, variables };
}

const ranked = (totals: Map<string, number>): [string, number][] => [...totals].sort((a, b) => b[1] - a[1]).slice(0, TOP_ROWS);

/** The GraphQL requests fetchVisitors sends: the limits lookup and one query holding every window. */
export const VISITORS_QUERIES = 2;

export async function fetchVisitors(caller: CloudflareCaller, accountId: string, siteHost: string, period: VisitorsPeriod, now = new Date()): Promise<Visitors> {
  const limits = (await datasetLimits(caller, accountId, [DATASET]))[DATASET]!;
  const { keys, start, previousStart } = periodBuckets(period, now);
  const current = windows(start, now, limits, now.getTime());
  // The earlier period ends a second before this one starts, as both ends of a filter are included.
  const previous = previousStart ? windows(previousStart, new Date(start.getTime() - 1000), limits, now.getTime()) : [];
  // Nothing kept for the earlier period means no comparison, not a fall from zero.
  const comparable = previousStart !== null && previous.length > 0 && previous[0]!.start.getTime() === previousStart.getTime();
  const { query, variables } = visitorsQuery(current, comparable ? previous : []);
  const data = await graphql<{ viewer: { accounts: Record<string, Group[]>[] } }>(caller, query, { accountTag: accountId, host: siteHost, ...variables });
  const answered = data.viewer.accounts[0] ?? {};
  // A node that is not a list breaks Cloudflare's own schema; it counts as no rows rather than a crash.
  const node = (name: string): Group[] => (Array.isArray(answered[name]) ? answered[name] : []);

  const visitsByKey = new Map(keys.map((key) => [key, 0]));
  const viewsByKey = new Map(keys.map((key) => [key, 0]));
  const paths = new Map<string, number>();
  const sources = new Map<string, number>();
  current.forEach((_, index) => {
    for (const group of node(`w${index}days`)) {
      const key = period === "12m" ? (group.dimensions?.date ?? "").slice(0, 7) : (group.dimensions?.date ?? "");
      if (!visitsByKey.has(key)) continue;
      visitsByKey.set(key, visitsByKey.get(key)! + (group.sum?.visits ?? 0));
      viewsByKey.set(key, viewsByKey.get(key)! + (group.count ?? 0));
    }
    for (const group of node(`w${index}paths`)) paths.set(group.dimensions?.requestPath || "/", (paths.get(group.dimensions?.requestPath || "/") ?? 0) + (group.count ?? 0));
    for (const group of node(`w${index}refs`)) {
      const name = sourceName(group.dimensions?.refererHost ?? "", siteHost);
      if (group.sum?.visits) sources.set(name, (sources.get(name) ?? 0) + (group.sum?.visits ?? 0));
    }
  });
  const sumOf = (prefix: string, count: number, pick: (group: Group) => number) => Array.from({ length: count }, (_, index) => node(`${prefix}${index}total`).reduce((total, group) => total + pick(group), 0)).reduce((a, b) => a + b, 0);
  const visitsSeries = keys.map((key) => visitsByKey.get(key)!);
  const pageViewsSeries = keys.map((key) => viewsByKey.get(key)!);
  return {
    visits: visitsSeries.reduce((a, b) => a + b, 0),
    pageViews: pageViewsSeries.reduce((a, b) => a + b, 0),
    visitsBefore: comparable ? sumOf("p", previous.length, (group) => (group.sum?.visits ?? 0)) : null,
    pageViewsBefore: comparable ? sumOf("p", previous.length, (group) => (group.count ?? 0)) : null,
    keys,
    visitsSeries,
    pageViewsSeries,
    topPages: ranked(paths).map(([path, views]) => ({ path, views })),
    sources: ranked(sources).map(([name, visits]) => ({ name, visits })),
  };
}
