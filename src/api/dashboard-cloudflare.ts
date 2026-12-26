// GET /dashboard/cloudflare: the Dashboard's Visitors and "Cloudflare this month" panels, for owners
// who saved a token under Integrations › Cloudflare usage. The admin asks for it after the rest of the
// dashboard has drawn. Answers are kept in the Worker's cache for five minutes, so reloading the
// dashboard does not spend the token's GraphQL allowance (300 queries in 5 minutes); on workers.dev,
// where the Cache API does nothing, every load asks Cloudflare.

import { readSettings } from "../db/settings";
import { HttpError, json, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { CloudflareApiError, readCloudflareToken } from "../lib/cloudflare-analytics";
import { fetchUsageAmounts, type Usage, usageSummary } from "../lib/cloudflare-usage";
import { fetchVisitors, type Visitors, type VisitorsPeriod } from "../lib/cloudflare-visitors";
import { monthKey } from "../lib/month";
import { rateLimit } from "../limiter";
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
    ? await db.prepare(`SELECT public_path, title FROM entries WHERE status = 'published' AND deleted_at IS NULL AND public_path IN (${paths.map(() => "?").join(", ")})`).bind(...paths).all<{ public_path: string; title: string }>()
    : { results: [] };
  const titles = new Map(results.filter((row) => row.title.trim()).map((row) => [row.public_path, row.title]));
  return pages.map((page) => ({ ...page, title: page.path === "/" ? "Home" : (titles.get(page.path) ?? null) }));
}

/** Mail Kaku sent this month, from its own counts (Cloudflare's analytics have no Email Sending dataset). */
async function emailsThisMonth(db: D1Database, timeZone: string): Promise<number> {
  const row = await db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM monthly_counts WHERE month = ? AND name LIKE 'mail_sent:%'").bind(monthKey(timeZone)).first<{ n: number }>();
  return row?.n ?? 0;
}

const failure = (error: unknown): string => {
  if (error instanceof CloudflareApiError) return error.message;
  throw error;
};

async function buildRow(context: ApiContext, token: string, accountId: string, period: VisitorsPeriod): Promise<CloudflareRow> {
  const db = context.env.DB;
  const now = new Date();
  const { timeZone } = await readSettings(db, "general");
  const [visitors, amounts] = await Promise.allSettled([fetchVisitors(token, accountId, context.env.SITE_HOST, period, now), fetchUsageAmounts(token, accountId, now)]);
  const row: CloudflareRow = { visitors: null, visitorsError: null, usage: null, usageError: null };
  if (visitors.status === "fulfilled") row.visitors = { ...visitors.value, topPages: await withTitles(db, visitors.value.topPages) };
  else row.visitorsError = failure(visitors.reason);
  if (amounts.status === "fulfilled") row.usage = usageSummary({ ...amounts.value, emails: await emailsThisMonth(db, timeZone) }, now);
  else row.usageError = failure(amounts.reason);
  return row;
}

async function cloudflareRow(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const asked = new URL(context.request.url).searchParams.get("period");
  const period: VisitorsPeriod = (DASHBOARD_PERIODS as readonly string[]).includes(asked ?? "") ? (asked as VisitorsPeriod) : "12m";
  const [{ cloudflareAccountId }, token] = await Promise.all([readSettings(context.env.DB, "integrations"), readCloudflareToken(context.env)]);
  if (!cloudflareAccountId || !token) throw new HttpError(404, "not_set_up", "Add a Cloudflare API token under Integrations › Cloudflare usage.");
  // The site copy is part of the key: the playground runs many sites under one host, each with its own titles.
  const cacheKey = new Request(`${CACHE_ORIGIN}/${cloudflareAccountId}/${encodeURIComponent(context.env.SITE_HOST)}/${encodeURIComponent(siteKey(context.env) || "-")}/${period}`);
  const cached = await caches.default.match(cacheKey);
  if (cached) return json(await cached.json());
  // Counted per Cloudflare account, whose GraphQL allowance every owner of the site shares.
  if (!(await rateLimit(context.env, "cloudflareDashboard", [{ user: `cloudflare:${cloudflareAccountId}` }]))) throw tooMany("The dashboard asked Cloudflare too often. Wait a few minutes and reload.");
  const row = await buildRow(context, token, cloudflareAccountId, period);
  // Only full answers are kept, so a passing Cloudflare hiccup is not shown for five minutes.
  if (!row.visitorsError && !row.usageError) context.ctx.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(row), { headers: { "cache-control": `max-age=${CACHE_SECONDS}` } })));
  return json(row);
}

export function dashboardCloudflareRoutes(router: Router<ApiContext>): void {
  router.get("/dashboard/cloudflare", cloudflareRow);
}
