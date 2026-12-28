// GET /dashboard/cloudflare: the Dashboard's Visitors and "Cloudflare this month" panels, for owners
// who saved a token under Integrations › Cloudflare usage. The admin asks for it after the rest of the
// dashboard has drawn. Answers are kept in the Worker's cache for five minutes (visits per period, usage once), so reloading the
// dashboard does not spend the token's GraphQL allowance (300 queries in 5 minutes); on workers.dev,
// where the Cache API does nothing, every load asks Cloudflare.

import { readSettings } from "../db/settings";
import { HttpError, json, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { CloudflareApiError, type CloudflareCaller, readCloudflareToken } from "../lib/cloudflare-analytics";
import { fetchUsageAmounts, MAX_USAGE_QUERIES, siteResources, type Usage, usageSummary } from "../lib/cloudflare-usage";
import { fetchVisitors, VISITORS_QUERIES, type Visitors, type VisitorsPeriod } from "../lib/cloudflare-visitors";
import { monthKey } from "../lib/month";
import { refundLimit, reserveLimit } from "../limiter";
import { SENT_MAIL_UTC_COUNT } from "../mail/outbox";
import { siteKey } from "../publisher/pointer";
import { type ApiContext, requireCapability } from "./context";
import { DASHBOARD_PERIODS } from "./dashboard-insights";

const CACHE_SECONDS = 300;
/** A key only this Worker builds; it never leaves the Worker and holds no token. */
const CACHE_ORIGIN = "https://cloudflare-usage.kaku.invalid";

type TitledPage = { path: string; title: string | null; views: number };

export interface CloudflareRow {
  visitors: (Omit<Visitors, "topPages"> & { topPages: TitledPage[] }) | null;
  visitorsError: string | null;
  usage: Usage | null;
  usageError: string | null;
}

/** Top pages by their entry's title where the path is a published entry; "/" reads Home. */
async function withTitles(db: D1Database, pages: Visitors["topPages"]): Promise<TitledPage[]> {
  const paths = pages.map((page) => page.path).filter((path) => path !== "/");
  const { results } = paths.length
    ? await db
        .prepare(
          `SELECT h.path, e.title FROM path_holds h
           JOIN entry_publications p ON p.id = h.holder_id
           JOIN entries e ON e.id = p.entry_id AND p.id = e.published_publication_id
           WHERE h.holder_kind = 'publication' AND e.deleted_at IS NULL AND h.path IN (${paths.map(() => "?").join(", ")})`,
        )
        .bind(...paths)
        .all<{ path: string; title: string }>()
    : { results: [] };
  const titles = new Map(results.filter((row) => row.title.trim()).map((row) => [row.path, row.title]));
  return pages.map((page) => ({ ...page, title: page.path === "/" ? "Home" : (titles.get(page.path) ?? null) }));
}

/**
 * Mail Kaku sent this UTC month, Cloudflare's billing month, from its own count (Cloudflare's
 * analytics have no Email Sending dataset).
 */
async function emailsThisMonth(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT count FROM monthly_counts WHERE month = ? AND name = ?").bind(monthKey("UTC"), SENT_MAIL_UTC_COUNT).first<{ count: number }>();
  return row?.count ?? 0;
}

const failure = (error: unknown): string => {
  if (error instanceof CloudflareApiError) return error.message;
  throw error;
};

type VisitorsPart = Pick<CloudflareRow, "visitors" | "visitorsError">;
type UsagePart = Pick<CloudflareRow, "usage" | "usageError">;

async function visitorsPart(context: ApiContext, caller: CloudflareCaller, accountId: string, period: VisitorsPeriod, now: Date): Promise<VisitorsPart> {
  try {
    const visitors = await fetchVisitors(caller, accountId, context.env.SITE_HOST, period, now);
    return { visitors: { ...visitors, topPages: await withTitles(context.env.DB, visitors.topPages) }, visitorsError: null };
  } catch (error) {
    return { visitors: null, visitorsError: failure(error) };
  }
}

async function usagePart(context: ApiContext, caller: CloudflareCaller, accountId: string, now: Date): Promise<UsagePart> {
  try {
    const site = siteResources(context.env.KAKU_RESOURCES);
    // Without them the usage cannot be told apart from other Workers' on the account, so nothing is shown.
    if (!site) return { usage: null, usageError: "Deploy Kaku again with npm run deploy so this panel can count this site's usage." };
    const amounts = await fetchUsageAmounts(caller, accountId, site, now);
    return { usage: usageSummary({ ...amounts, emails: await emailsThisMonth(context.env.DB) }, now), usageError: null };
  } catch (error) {
    return { usage: null, usageError: failure(error) };
  }
}

const cacheRequest = (key: string): Request => new Request(`${CACHE_ORIGIN}/${key}`);
async function cachedPart<T>(key: string): Promise<T | null> {
  const hit = await caches.default.match(cacheRequest(key));
  return hit ? ((await hit.json()) as T) : null;
}
/** Only full answers are kept, so a passing Cloudflare hiccup is not shown for five minutes. */
function keepPart(context: ApiContext, key: string, part: object): void {
  context.ctx.waitUntil(caches.default.put(cacheRequest(key), new Response(JSON.stringify(part), { headers: { "cache-control": `max-age=${CACHE_SECONDS}` } })));
}

async function cloudflareRow(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const asked = new URL(context.request.url).searchParams.get("period");
  const period: VisitorsPeriod = (DASHBOARD_PERIODS as readonly string[]).includes(asked ?? "") ? (asked as VisitorsPeriod) : "12m";
  const [{ cloudflareAccountId }, token] = await Promise.all([readSettings(context.env.DB, "integrations"), readCloudflareToken(context.env)]);
  if (!cloudflareAccountId || !token) throw new HttpError(404, "not_set_up", "Add a Cloudflare API token under Integrations › Cloudflare usage.");
  // The site copy is part of the key: the playground runs many sites under one host, each with its own titles.
  // Usage covers the month whatever the period, so it is kept once rather than once per period.
  const base = `${cloudflareAccountId}/${encodeURIComponent(context.env.SITE_HOST)}/${encodeURIComponent(siteKey(context.env) || "-")}`;
  // The UTC month is in the usage key, so an answer kept just before a new billing month is not shown after it.
  const [visitorsKey, usageKey] = [`${base}/visitors/${period}`, `${base}/usage/${monthKey("UTC")}`];
  const [cachedVisitors, cachedUsage] = await Promise.all([cachedPart<VisitorsPart>(visitorsKey), cachedPart<UsagePart>(usageKey)]);
  if (cachedVisitors && cachedUsage) return json({ ...cachedVisitors, ...cachedUsage } satisfies CloudflareRow);

  // The account's allowance is shared by every owner and every load: reserve the most this load could
  // send, so concurrent loads never go over it together, and give back what it did not send.
  const reserved = (cachedVisitors ? 0 : VISITORS_QUERIES) + (cachedUsage ? 0 : MAX_USAGE_QUERIES);
  const subject = { user: `cloudflare:${cloudflareAccountId}` };
  const reservation = await reserveLimit(context.env, "cloudflareQueries", subject, reserved);
  if (!reservation.allowed) throw tooMany("The dashboard asked Cloudflare too often. Wait a few minutes and reload.");
  const caller: CloudflareCaller = { token, queries: 0 };
  const now = new Date();
  // Both parts finish before anything is given back, even when one fails, so no query is sent
  // after its room was returned.
  const [visitors, usage] = await Promise.allSettled([cachedVisitors ?? visitorsPart(context, caller, cloudflareAccountId, period, now), cachedUsage ?? usagePart(context, caller, cloudflareAccountId, now)]);
  // Awaited, so the next load already sees the room this one gave back. A refund that fails only
  // leaves the units to age out within the window; the answer still goes out.
  await refundLimit(context.env, "cloudflareQueries", subject, reserved - caller.queries, reservation.at).catch((error: unknown) =>
    console.error(JSON.stringify({ event: "cloudflare_refund_failed", error: error instanceof Error ? error.message : "unknown" })),
  );
  if (visitors.status === "rejected") throw visitors.reason;
  if (usage.status === "rejected") throw usage.reason;
  if (!cachedVisitors && !visitors.value.visitorsError) keepPart(context, visitorsKey, visitors.value);
  if (!cachedUsage && !usage.value.usageError) keepPart(context, usageKey, usage.value);
  return json({ ...visitors.value, ...usage.value } satisfies CloudflareRow);
}

export function dashboardCloudflareRoutes(router: Router<ApiContext>): void {
  router.get("/dashboard/cloudflare", cloudflareRow);
}
