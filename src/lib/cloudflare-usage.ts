// The Dashboard's "Cloudflare this month" panel: what the account used since the 1st (UTC, as
// Cloudflare bills) against what the Workers Paid plan includes, and a cost worked out from the
// published prices. Usage is account-wide, because that is what the invoice counts: every Worker on
// the account shares the plan's allowances. Each dataset is its own request, so one Cloudflare renames
// drops only its own meter.

import { CloudflareApiError, type CloudflareCaller, datasetLimits, graphql, isoDay, MAX_WINDOWS, type TimeWindow, windows } from "./cloudflare-analytics";

/**
 * Workers Paid prices and allowances, from Cloudflare's pricing pages for Workers, D1, R2 and Queues,
 * checked on 26 December 2026. R2 Standard storage is $0.015 per GB-month for accounts that started
 * before 1 January 2027 ($0.0185 after); the older price is used, as existing installs keep it until
 * 15 March 2027.
 */
export const PLAN_BASE_USD = 5;
const GB = 1024 ** 3;
export const PRICES = {
  workerRequests: { included: 10_000_000, perMillion: 0.3 },
  cpuMs: { included: 30_000_000, perMillion: 0.02 },
  d1RowsRead: { included: 25_000_000_000, perMillion: 0.001 },
  d1RowsWritten: { included: 50_000_000, perMillion: 1 },
  r2StorageBytes: { included: 10 * GB, perGbMonth: 0.015 },
  r2ClassA: { included: 1_000_000, perMillion: 4.5 },
  r2ClassB: { included: 10_000_000, perMillion: 0.36 },
  queueOperations: { included: 1_000_000, perMillion: 0.4 },
  /** Email Sending on Workers Paid (docs/design.md, "Email delivery"); no price is added for it. */
  emails: { included: 3_000 },
} as const;

/** R2 operations by class, as R2's pricing page lists them. Deletes and aborts are free. */
const R2_CLASS_A = new Set(["ListBuckets", "PutBucket", "ListObjects", "PutObject", "CopyObject", "CompleteMultipartUpload", "CreateMultipartUpload", "LifecycleStorageTierTransition", "ListMultipartUploads", "UploadPart", "UploadPartCopy", "ListParts", "PutBucketEncryption", "PutBucketCors", "PutBucketLifecycleConfiguration"]);
const R2_CLASS_B = new Set(["HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption", "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration"]);

const DATASETS = ["workersInvocationsAdaptive", "d1AnalyticsAdaptiveGroups", "r2OperationsAdaptiveGroups", "r2StorageAdaptiveGroups", "queueMessageOperationsAdaptiveGroups"] as const;

export interface UsageMeter {
  id: keyof typeof PRICES;
  label: string;
  used: number;
  included: number;
  unit: "count" | "ms" | "bytes";
}

export interface Usage {
  from: string;
  to: string;
  estimate: number;
  projected: number;
  meters: UsageMeter[];
}

/** Measured amounts; undefined where Cloudflare did not answer for that dataset. */
export interface UsageAmounts {
  workerRequests?: number;
  cpuMs?: number;
  d1RowsRead?: number;
  d1RowsWritten?: number;
  r2StorageBytes?: number;
  r2ClassA?: number;
  r2ClassB?: number;
  queueOperations?: number;
  emails?: number;
}

type Rows = { sum?: Record<string, number>; max?: Record<string, number>; dimensions?: Record<string, string> }[];
type Node = { viewer: { accounts: Record<string, Rows>[] } };

const total = (rows: Rows, field: string): number => rows.reduce((sum, row) => sum + (row.sum?.[field] ?? 0), 0);

/** Runs one dataset's query over every window it needs, adding the rows together. */
async function across(caller: CloudflareCaller, accountId: string, node: string, windowsOf: { start: Date; end: Date }[], body: (filter: string) => string, dateTyped = false): Promise<Rows> {
  const rows: Rows = [];
  // Date filters are inclusive at both ends, so a later window starts the day after the one before ends.
  let lastDay = "";
  for (const window of windowsOf) {
    const firstDay = dateTyped && lastDay && isoDay(window.start) <= lastDay ? isoDay(new Date(Date.parse(`${lastDay}T00:00:00Z`) + 86_400_000)) : isoDay(window.start);
    if (dateTyped && firstDay > isoDay(window.end)) continue;
    lastDay = isoDay(window.end);
    const filter = dateTyped ? "filter: { date_geq: $start, date_leq: $end }" : "filter: { datetime_geq: $start, datetime_leq: $end }";
    const type = dateTyped ? "Date!" : "Time!";
    const data = await graphql<Node>(caller, `query($accountTag: string!, $start: ${type}, $end: ${type}) { viewer { accounts(filter: { accountTag: $accountTag }) { rows: ${node}${body(filter)} } } }`, {
      accountTag: accountId,
      start: dateTyped ? firstDay : window.start.toISOString(),
      end: dateTyped ? isoDay(window.end) : window.end.toISOString(),
    });
    // A node that is not a list breaks Cloudflare's own schema; it counts as no rows rather than a crash.
    const got: unknown = data.viewer.accounts[0]?.rows;
    if (Array.isArray(got)) rows.push(...(got as Rows));
  }
  return rows;
}

/** The most GraphQL requests fetchUsageAmounts sends: the limits lookup, then at most MAX_WINDOWS windows. */
export const MAX_USAGE_QUERIES = 1 + MAX_WINDOWS;

/** Each dataset on its own; a failure is logged by the GraphQL helper and leaves that amount out. */
export async function fetchUsageAmounts(caller: CloudflareCaller, accountId: string, now = new Date()): Promise<UsageAmounts> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const limits = await datasetLimits(caller, accountId, DATASETS);
  // One budget of windows for the whole panel, so a load sends at most MAX_WINDOWS usage queries
  // however narrow Cloudflare's limits are. A dataset that does not fit, or whose own range is
  // refused, fails alone and loses only its meter.
  let budget = MAX_WINDOWS;
  const span = (name: (typeof DATASETS)[number], from = monthStart): TimeWindow[] => {
    const needed = windows(from, now, limits[name]!, now.getTime());
    if (needed.length > budget) throw new CloudflareApiError("Cloudflare allows only short time ranges for this account, so Kaku did not ask.");
    budget -= needed.length;
    return needed;
  };
  const run = async (name: (typeof DATASETS)[number], body: (filter: string) => string, options: { from?: Date; dateTyped?: boolean } = {}): Promise<Rows> => across(caller, accountId, name, span(name, options.from), body, options.dateTyped);
  const settled = await Promise.allSettled([
    // Storage first: it needs one window, so a narrow month cannot spend the budget it needs.
    // Storage is a level, not a sum: the newest reading per bucket over the last day.
    run("r2StorageAdaptiveGroups", (filter) => `(limit: 10000, orderBy: [datetime_DESC], ${filter}) { max { payloadSize metadataSize } dimensions { bucketName datetime } }`, { from: new Date(now.getTime() - 86_400_000) }),
    run("workersInvocationsAdaptive", (filter) => `(limit: 10000, ${filter}) { sum { requests cpuTimeUs } }`),
    run("d1AnalyticsAdaptiveGroups", (filter) => `(limit: 10000, ${filter}) { sum { rowsRead rowsWritten } }`, { dateTyped: true }),
    run("r2OperationsAdaptiveGroups", (filter) => `(limit: 10000, ${filter}) { sum { requests } dimensions { actionType } }`),
    run("queueMessageOperationsAdaptiveGroups", (filter) => `(limit: 10000, ${filter}) { sum { billableOperations } }`),
  ]);
  const value = (index: number): Rows | undefined => {
    const one = settled[index]!;
    if (one.status === "fulfilled") return one.value;
    if (!(one.reason instanceof CloudflareApiError)) throw one.reason;
    return undefined;
  };
  if (settled.every((one) => one.status === "rejected")) throw (settled[0] as PromiseRejectedResult).reason;
  const [r2Storage, workers, d1, r2Ops, queues] = [value(0), value(1), value(2), value(3), value(4)];
  // The newest reading per bucket by its own time: rows from several windows arrive oldest window first.
  const newestPerBucket = new Map<string, { at: number; bytes: number }>();
  for (const row of r2Storage ?? []) {
    const bucket = row.dimensions?.bucketName ?? "";
    const at = Date.parse(row.dimensions?.datetime ?? "") || 0;
    if ((newestPerBucket.get(bucket)?.at ?? -1) < at) newestPerBucket.set(bucket, { at, bytes: (row.max?.payloadSize ?? 0) + (row.max?.metadataSize ?? 0) });
  }
  const byClass = (names: Set<string>) => (r2Ops ?? []).filter((row) => names.has(row.dimensions?.actionType ?? "")).reduce((sum, row) => sum + (row.sum?.requests ?? 0), 0);
  return {
    workerRequests: workers && total(workers, "requests"),
    // Cloudflare reports CPU time in microseconds; the plan counts milliseconds.
    cpuMs: workers && Math.round(total(workers, "cpuTimeUs") / 1000),
    d1RowsRead: d1 && total(d1, "rowsRead"),
    d1RowsWritten: d1 && total(d1, "rowsWritten"),
    r2StorageBytes: r2Storage && [...newestPerBucket.values()].reduce((sum, reading) => sum + reading.bytes, 0),
    r2ClassA: r2Ops && byClass(R2_CLASS_A),
    r2ClassB: r2Ops && byClass(R2_CLASS_B),
    queueOperations: queues && total(queues, "billableOperations"),
  };
}

const over = (used: number | undefined, included: number): number => Math.max(0, (used ?? 0) - included);

/** The bill for these amounts: the plan, plus each amount over its allowance at its price. */
export function costOf(amounts: UsageAmounts): number {
  const perMillion = (key: "workerRequests" | "cpuMs" | "d1RowsRead" | "d1RowsWritten" | "r2ClassA" | "r2ClassB" | "queueOperations") => (over(amounts[key], PRICES[key].included) / 1_000_000) * PRICES[key].perMillion;
  const storage = (over(amounts.r2StorageBytes, PRICES.r2StorageBytes.included) / GB) * PRICES.r2StorageBytes.perGbMonth;
  const extra = perMillion("workerRequests") + perMillion("cpuMs") + perMillion("d1RowsRead") + perMillion("d1RowsWritten") + perMillion("r2ClassA") + perMillion("r2ClassB") + perMillion("queueOperations") + storage;
  return Math.round((PLAN_BASE_USD + extra) * 100) / 100;
}

/** Counted amounts grown to the whole month at the pace so far; storage is a level and stays as it is. */
export function projectedAmounts(amounts: UsageAmounts, now: Date): UsageAmounts {
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const elapsed = (now.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) / 86_400_000;
  const scale = elapsed > 0 ? daysInMonth / Math.max(elapsed, 1) : 1;
  const grow = (value: number | undefined) => (value === undefined ? undefined : Math.round(value * scale));
  return { ...Object.fromEntries(Object.entries(amounts).map(([key, value]) => [key, grow(value)])), r2StorageBytes: amounts.r2StorageBytes };
}

const METERS: { id: UsageMeter["id"]; label: string; unit: UsageMeter["unit"] }[] = [
  { id: "workerRequests", label: "Worker requests", unit: "count" },
  { id: "cpuMs", label: "CPU time", unit: "ms" },
  { id: "d1RowsRead", label: "D1 rows read", unit: "count" },
  { id: "d1RowsWritten", label: "D1 rows written", unit: "count" },
  { id: "r2StorageBytes", label: "R2 storage", unit: "bytes" },
  { id: "r2ClassB", label: "R2 reads", unit: "count" },
  { id: "r2ClassA", label: "R2 writes", unit: "count" },
  { id: "queueOperations", label: "Queue operations", unit: "count" },
  { id: "emails", label: "Emails sent", unit: "count" },
];

export function usageSummary(amounts: UsageAmounts, now: Date): Usage {
  const meters = METERS.filter((meter) => amounts[meter.id] !== undefined).map((meter) => ({ ...meter, used: amounts[meter.id]!, included: PRICES[meter.id].included }));
  return { from: isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))), to: isoDay(now), estimate: costOf(amounts), projected: costOf(projectedAmounts(amounts, now)), meters };
}
