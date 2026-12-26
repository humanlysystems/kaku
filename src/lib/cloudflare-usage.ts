// The Dashboard's "Cloudflare this month" panel: what this site used since the 1st (UTC, as
// Cloudflare bills) against what the Workers Paid plan includes, and a cost worked out from the
// published prices. Usage is filtered to this site's own Worker, D1 database, R2 bucket and queues
// (SiteResources), so other Workers on the account are left out; the panel's footnote says the
// invoice may differ because they share the plan. Each dataset is its own request, so one Cloudflare
// renames drops only its own meter.

import { CloudflareApiError, type CloudflareCaller, datasetLimits, graphql, isoDay, MAX_WINDOWS, type TimeWindow, windows } from "./cloudflare-analytics";

/**
 * Workers Paid prices and allowances, from Cloudflare's pricing pages for Workers, D1, R2, Queues and
 * Durable Objects, checked on 26 December 2026. R2 Standard storage is $0.015 per GB-month for accounts that started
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
  d1StorageBytes: { included: 5 * GB, perGbMonth: 0.75 },
  r2StorageBytes: { included: 10 * GB, perGbMonth: 0.015 },
  r2ClassA: { included: 1_000_000, perMillion: 4.5 },
  r2ClassB: { included: 10_000_000, perMillion: 0.36 },
  queueOperations: { included: 1_000_000, perMillion: 0.4 },
  durableObjectRequests: { included: 1_000_000, perMillion: 0.15 },
  /** Duration: the time an object is active, weighted by its memory limit (128 MB unless set), in GB-seconds. */
  durableObjectGbSeconds: { included: 400_000, perMillion: 12.5 },
  durableObjectRowsRead: { included: 25_000_000_000, perMillion: 0.001 },
  durableObjectRowsWritten: { included: 50_000_000, perMillion: 1 },
  /** SQLite-backed objects' stored data. */
  durableObjectStorageBytes: { included: 5 * GB, perGbMonth: 0.2 },
  /** Email Sending on Workers Paid (docs/design.md, "Email delivery"); no price is added for it. */
  emails: { included: 3_000 },
} as const;

/** R2 operations by class, as R2's pricing page lists them. Deletes and aborts are free. */
const R2_CLASS_A = new Set(["ListBuckets", "PutBucket", "ListObjects", "PutObject", "CopyObject", "CompleteMultipartUpload", "CreateMultipartUpload", "LifecycleStorageTierTransition", "ListMultipartUploads", "UploadPart", "UploadPartCopy", "ListParts", "PutBucketEncryption", "PutBucketCors", "PutBucketLifecycleConfiguration"]);
const R2_CLASS_B = new Set(["HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption", "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration"]);

const DATASETS = [
  "workersInvocationsAdaptive",
  "d1AnalyticsAdaptiveGroups",
  "d1StorageAdaptiveGroups",
  "r2OperationsAdaptiveGroups",
  "r2StorageAdaptiveGroups",
  "queueMessageOperationsAdaptiveGroups",
  "durableObjectsInvocationsAdaptiveGroups",
  "durableObjectsPeriodicGroups",
  "durableObjectsStorageGroups",
] as const;

/**
 * This site's own resources on the account, which the usage is filtered to. `npm run deploy` and the
 * installer read them from the Wrangler configuration (queue IDs from Wrangler) and pass them to the
 * Worker as the KAKU_RESOURCES variable, since bindings do not expose names or IDs.
 */
export interface SiteResources {
  worker: string;
  databaseId: string;
  bucket: string;
  queueIds: string[];
}

const WORKER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// A bucket in a jurisdiction is named with the jurisdiction first, as R2's analytics name it: eu_media.
const BUCKET_NAME = /^(?:[a-z]+_)?[a-z0-9][a-z0-9-]{1,62}$/;
const QUEUE_ID = /^[0-9a-f]{32}$/;
// Namespace IDs come back from Cloudflare and go into the next filter, so they are held to this shape too.
const NAMESPACE_ID = /^[0-9a-f]{32}$/;

/**
 * Reads KAKU_RESOURCES (base64url JSON), or null when it is missing or malformed. The values go into GraphQL filters,
 * so each is held to the shape Cloudflare gives it and nothing else gets through.
 */
export function siteResources(raw: string | undefined): SiteResources | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    // base64url of the JSON (bin/site-resources.mjs), so no shell on the way can change it.
    parsed = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
  const value = parsed as Partial<SiteResources> | null;
  if (!value || typeof value !== "object") return null;
  const { worker, databaseId, bucket, queueIds } = value;
  if (typeof worker !== "string" || !WORKER_NAME.test(worker)) return null;
  if (typeof databaseId !== "string" || !UUID.test(databaseId)) return null;
  if (typeof bucket !== "string" || !BUCKET_NAME.test(bucket)) return null;
  if (!Array.isArray(queueIds) || queueIds.length === 0 || queueIds.length > 10 || !queueIds.every((id) => typeof id === "string" && QUEUE_ID.test(id))) return null;
  return { worker, databaseId, bucket, queueIds };
}

export interface UsageMeter {
  id: keyof typeof PRICES;
  label: string;
  used: number;
  included: number;
  unit: "count" | "ms" | "bytes" | "gbSeconds";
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
  d1StorageBytes?: number;
  r2StorageBytes?: number;
  r2ClassA?: number;
  r2ClassB?: number;
  queueOperations?: number;
  durableObjectRequests?: number;
  durableObjectGbSeconds?: number;
  durableObjectRowsRead?: number;
  durableObjectRowsWritten?: number;
  durableObjectStorageBytes?: number;
  emails?: number;
}

type Rows = { sum?: Record<string, number>; max?: Record<string, number>; dimensions?: Record<string, string> }[];
type Node = { viewer: { accounts: Record<string, Rows>[] } };

const total = (rows: Rows, field: string): number => rows.reduce((sum, row) => sum + (row.sum?.[field] ?? 0), 0);

/** Runs one dataset's query over every window it needs, adding the rows together. */
async function across(caller: CloudflareCaller, accountId: string, node: string, windowsOf: { start: Date; end: Date }[], body: (filter: string) => string, dateTyped: boolean, siteFilter: string): Promise<Rows> {
  const rows: Rows = [];
  // Date filters are inclusive at both ends, so a later window starts the day after the one before ends.
  let lastDay = "";
  for (const window of windowsOf) {
    const firstDay = dateTyped && lastDay && isoDay(window.start) <= lastDay ? isoDay(new Date(Date.parse(`${lastDay}T00:00:00Z`) + 86_400_000)) : isoDay(window.start);
    if (dateTyped && firstDay > isoDay(window.end)) continue;
    lastDay = isoDay(window.end);
    const filter = dateTyped ? `filter: { date_geq: $start, date_leq: $end, ${siteFilter} }` : `filter: { datetime_geq: $start, datetime_leq: $end, ${siteFilter} }`;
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
export async function fetchUsageAmounts(caller: CloudflareCaller, accountId: string, site: SiteResources, now = new Date()): Promise<UsageAmounts> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const limits = await datasetLimits(caller, accountId, DATASETS);
  // One budget of windows for the whole panel, so a load sends at most MAX_WINDOWS usage queries
  // however narrow Cloudflare's limits are. A dataset that does not fit, or whose own range is
  // refused, fails alone and loses only its meter.
  let budget = MAX_WINDOWS;
  type Planned = { windows: TimeWindow[] } | { error: CloudflareApiError };
  const plan = (name: (typeof DATASETS)[number], from = monthStart): Planned => {
    let needed: TimeWindow[];
    try {
      needed = windows(from, now, limits[name]!, now.getTime());
    } catch (error) {
      // A range Cloudflare would split into too many windows fails that dataset alone.
      if (error instanceof CloudflareApiError) return { error };
      throw error;
    }
    if (needed.length > budget) return { error: new CloudflareApiError("Cloudflare allows only short time ranges for this account, so Kaku did not ask.") };
    budget -= needed.length;
    return { windows: needed };
  };
  const lastDay = new Date(now.getTime() - 86_400_000);
  // Every dataset's windows are taken from the budget here, before any query starts, storage first:
  // a level needs one window, so a narrow month cannot spend what it needs. The Durable Objects
  // queries that wait for the namespaces below draw on what was planned for them here.
  const planned = {
    r2Storage: plan("r2StorageAdaptiveGroups", lastDay),
    d1Storage: plan("d1StorageAdaptiveGroups", lastDay),
    objectStorage: plan("durableObjectsStorageGroups", lastDay),
    workers: plan("workersInvocationsAdaptive"),
    d1: plan("d1AnalyticsAdaptiveGroups"),
    r2Ops: plan("r2OperationsAdaptiveGroups"),
    queues: plan("queueMessageOperationsAdaptiveGroups"),
    objectCalls: plan("durableObjectsInvocationsAdaptiveGroups"),
    objectTime: plan("durableObjectsPeriodicGroups"),
  };
  // The values were checked by siteResources(), so JSON quoting is all they need inside a filter.
  const quoted = (value: string) => JSON.stringify(value);
  const byWorker = `scriptName: ${quoted(site.worker)}`;
  const run = async (name: (typeof DATASETS)[number], windowsOf: Planned, siteFilter: string, body: (filter: string) => string, dateTyped = false): Promise<Rows> => {
    if ("error" in windowsOf) throw windowsOf.error;
    return across(caller, accountId, name, windowsOf.windows, body, dateTyped, siteFilter);
  };
  // Of the Durable Objects datasets only invocations can be filtered by Worker; it also names this
  // Worker's namespaces, which the periodic dataset is filtered by and storage rows are picked by.
  const objectCalls = run("durableObjectsInvocationsAdaptiveGroups", planned.objectCalls, byWorker, (filter) => `(limit: 10000, ${filter}) { sum { requests } dimensions { namespaceId } }`, true);
  const namespaces = objectCalls.then((rows) => [...new Set(rows.map((row) => row.dimensions?.namespaceId).filter((id): id is string => typeof id === "string" && NAMESPACE_ID.test(id)))]);
  const settled = await Promise.allSettled([
    run("r2StorageAdaptiveGroups", planned.r2Storage, `bucketName: ${quoted(site.bucket)}`, (filter) => `(limit: 10000, orderBy: [datetime_DESC], ${filter}) { max { payloadSize metadataSize } dimensions { bucketName datetime } }`),
    run("d1StorageAdaptiveGroups", planned.d1Storage, `databaseId: ${quoted(site.databaseId)}`, (filter) => `(limit: 10000, orderBy: [date_DESC], ${filter}) { max { databaseSizeBytes } dimensions { databaseId date } }`, true),
    namespaces.then((ids) => objectStorageRows(ids, () => run("durableObjectsStorageGroups", planned.objectStorage, "", (filter) => `(limit: 10000, orderBy: [date_DESC], ${filter}) { max { storedBytes } dimensions { namespaceIds date } }`, true))),
    run("workersInvocationsAdaptive", planned.workers, byWorker, (filter) => `(limit: 10000, ${filter}) { sum { requests cpuTimeUs } }`),
    run("d1AnalyticsAdaptiveGroups", planned.d1, `databaseId: ${quoted(site.databaseId)}`, (filter) => `(limit: 10000, ${filter}) { sum { rowsRead rowsWritten } }`, true),
    run("r2OperationsAdaptiveGroups", planned.r2Ops, `bucketName: ${quoted(site.bucket)}`, (filter) => `(limit: 10000, ${filter}) { sum { requests } dimensions { actionType } }`),
    run("queueMessageOperationsAdaptiveGroups", planned.queues, `queueId_in: [${site.queueIds.map(quoted).join(", ")}]`, (filter) => `(limit: 10000, ${filter}) { sum { billableOperations } }`),
    objectCalls,
    // No call this month means no active time or rows to bill.
    namespaces.then((ids) => (ids.length === 0 ? [] : run("durableObjectsPeriodicGroups", planned.objectTime, `namespaceId_in: [${ids.map(quoted).join(", ")}]`, (filter) => `(limit: 10000, ${filter}) { sum { duration rowsRead rowsWritten } }`, true))),
  ]);
  const value = (index: number): Rows | undefined => {
    const one = settled[index]!;
    if (one.status === "fulfilled") return one.value;
    if (!(one.reason instanceof CloudflareApiError)) throw one.reason;
    return undefined;
  };
  if (settled.every((one) => one.status === "rejected")) throw (settled[0] as PromiseRejectedResult).reason;
  const [r2Storage, d1Storage, objectStorage, workers, d1, r2Ops, queues, objectCallRows, objectTime] = settled.map((_, index) => value(index));
  const byClass = (names: Set<string>) => (r2Ops ?? []).filter((row) => names.has(row.dimensions?.actionType ?? "")).reduce((sum, row) => sum + (row.sum?.requests ?? 0), 0);
  return {
    workerRequests: workers && total(workers, "requests"),
    // Cloudflare reports CPU time in microseconds; the plan counts milliseconds.
    cpuMs: workers && Math.round(total(workers, "cpuTimeUs") / 1000),
    d1RowsRead: d1 && total(d1, "rowsRead"),
    d1RowsWritten: d1 && total(d1, "rowsWritten"),
    d1StorageBytes: d1Storage && newestLevel(d1Storage, "databaseId", "date", (row) => row.max?.databaseSizeBytes ?? 0),
    r2StorageBytes: r2Storage && newestLevel(r2Storage, "bucketName", "datetime", (row) => (row.max?.payloadSize ?? 0) + (row.max?.metadataSize ?? 0)),
    r2ClassA: r2Ops && byClass(R2_CLASS_A),
    r2ClassB: r2Ops && byClass(R2_CLASS_B),
    queueOperations: queues && total(queues, "billableOperations"),
    durableObjectRequests: objectCallRows && total(objectCallRows, "requests"),
    // Cloudflare reports duration in GB-seconds, weighted by each object's memory limit, as it bills it.
    durableObjectGbSeconds: objectTime && Math.round(total(objectTime, "duration")),
    durableObjectRowsRead: objectTime && total(objectTime, "rowsRead"),
    durableObjectRowsWritten: objectTime && total(objectTime, "rowsWritten"),
    durableObjectStorageBytes: objectStorage && newestLevel(objectStorage, "namespaceIds", "date", (row) => row.max?.storedBytes ?? 0),
  };
}

/**
 * This Worker's Durable Objects storage rows. Storage cannot be filtered by namespace, only grouped
 * by its list of namespace IDs, so a row counts only when every ID in its list is this Worker's, and
 * the sorted list is its key. Without any call this month the namespaces are unknown, and so is the
 * storage: the meter is left out rather than shown as 0.
 */
async function objectStorageRows(ids: string[], query: () => Promise<Rows>): Promise<Rows> {
  if (ids.length === 0) throw new CloudflareApiError("No Durable Objects call this month names this site's namespaces yet.");
  const rows = await query();
  return rows.flatMap((row) => {
    const listed: unknown = row.dimensions?.namespaceIds;
    const own = Array.isArray(listed) && listed.length > 0 && listed.every((id) => typeof id === "string" && ids.includes(id));
    return own ? [{ ...row, dimensions: { ...row.dimensions, namespaceIds: [...(listed as string[])].sort().join(",") } }] : [];
  });
}

/**
 * Adds up the newest reading of each thing a storage dataset measures (a bucket, a database, a
 * namespace), by the reading's own time: rows from several windows arrive oldest window first.
 */
function newestLevel(rows: Rows, key: string, time: string, bytes: (row: Rows[number]) => number): number {
  const newest = new Map<string, { at: number; bytes: number }>();
  for (const row of rows) {
    const id = row.dimensions?.[key] ?? "";
    const at = Date.parse(row.dimensions?.[time] ?? "") || 0;
    if ((newest.get(id)?.at ?? -1) < at) newest.set(id, { at, bytes: bytes(row) });
  }
  return [...newest.values()].reduce((sum, reading) => sum + reading.bytes, 0);
}

const over = (used: number | undefined, included: number): number => Math.max(0, (used ?? 0) - included);

/** The bill for these amounts: the plan, plus each amount over its allowance at its price. */
const PER_MILLION = ["workerRequests", "cpuMs", "d1RowsRead", "d1RowsWritten", "r2ClassA", "r2ClassB", "queueOperations", "durableObjectRequests", "durableObjectGbSeconds", "durableObjectRowsRead", "durableObjectRowsWritten"] as const;
const PER_GB_MONTH = ["d1StorageBytes", "r2StorageBytes", "durableObjectStorageBytes"] as const;
/** Amounts that are a level (how much is stored now), not a count that grows through the month. */
const LEVELS = new Set<keyof UsageAmounts>(PER_GB_MONTH);

export function costOf(amounts: UsageAmounts): number {
  const counted = PER_MILLION.reduce((sum, key) => sum + (over(amounts[key], PRICES[key].included) / 1_000_000) * PRICES[key].perMillion, 0);
  const stored = PER_GB_MONTH.reduce((sum, key) => sum + (over(amounts[key], PRICES[key].included) / GB) * PRICES[key].perGbMonth, 0);
  return Math.round((PLAN_BASE_USD + counted + stored) * 100) / 100;
}

/** Counted amounts grown to the whole month at the pace so far; storage is a level and stays as it is. */
export function projectedAmounts(amounts: UsageAmounts, now: Date): UsageAmounts {
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const elapsed = (now.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) / 86_400_000;
  const scale = elapsed > 0 ? daysInMonth / Math.max(elapsed, 1) : 1;
  const grow = (value: number | undefined) => (value === undefined ? undefined : Math.round(value * scale));
  return Object.fromEntries(Object.entries(amounts).map(([key, value]) => [key, LEVELS.has(key as keyof UsageAmounts) ? value : grow(value)]));
}

const METERS: { id: UsageMeter["id"]; label: string; unit: UsageMeter["unit"] }[] = [
  { id: "workerRequests", label: "Worker requests", unit: "count" },
  { id: "cpuMs", label: "CPU time", unit: "ms" },
  { id: "d1RowsRead", label: "D1 rows read", unit: "count" },
  { id: "d1RowsWritten", label: "D1 rows written", unit: "count" },
  { id: "d1StorageBytes", label: "D1 storage", unit: "bytes" },
  { id: "r2StorageBytes", label: "R2 storage", unit: "bytes" },
  { id: "r2ClassB", label: "R2 reads", unit: "count" },
  { id: "r2ClassA", label: "R2 writes", unit: "count" },
  { id: "queueOperations", label: "Queue operations", unit: "count" },
  { id: "durableObjectRequests", label: "Durable Objects requests", unit: "count" },
  { id: "durableObjectGbSeconds", label: "Durable Objects active time", unit: "gbSeconds" },
  { id: "durableObjectRowsRead", label: "Durable Objects rows read", unit: "count" },
  { id: "durableObjectRowsWritten", label: "Durable Objects rows written", unit: "count" },
  { id: "durableObjectStorageBytes", label: "Durable Objects storage", unit: "bytes" },
  { id: "emails", label: "Emails sent", unit: "count" },
];

export function usageSummary(amounts: UsageAmounts, now: Date): Usage {
  const meters = METERS.filter((meter) => amounts[meter.id] !== undefined).map((meter) => ({ ...meter, used: amounts[meter.id]!, included: PRICES[meter.id].included }));
  return { from: isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))), to: isoDay(now), estimate: costOf(amounts), projected: costOf(projectedAmounts(amounts, now)), meters };
}
