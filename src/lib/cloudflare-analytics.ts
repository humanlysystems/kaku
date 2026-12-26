// Calls to Cloudflare's GraphQL Analytics API with the owner's read-only token (Integrations ›
// Cloudflare usage). Each call goes through fetchBounded, so it has a time limit, follows no
// redirects and reads a capped number of bytes. Field names follow Cloudflare's documentation and
// its own tools; the API is still marked beta for some datasets, so every caller expects a dataset to
// fail on its own and shows what the others returned.

import { readIntegrationKey } from "../ai/keys";
import { fetchBounded, ProviderError } from "../ai/http";

export const CLOUDFLARE_TOKEN_KEY_NAME = "cloudflare-usage";
/** Cloudflare account IDs are 32 lowercase hex characters. */
export const CLOUDFLARE_ACCOUNT_ID = /^[0-9a-f]{32}$/;
const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
// Cloudflare's schema names its string scalar `string`, in lower case, as every query in its docs
// declares it (`$accountTag: string!`); `String!` is not its type for account and zone tags.
/** Adaptive datasets keep at least 31 days on every plan; used when the settings node does not answer for one. */
const FALLBACK_MAX_SECONDS = 31 * 86_400;
/** A window narrower than an hour would split a month into hundreds of requests; such an answer is not trusted. */
const MIN_WINDOW_SECONDS = 3_600;
/** Bounds what one dashboard load may ask: past this many windows the question is refused, not sent. */
export const MAX_WINDOWS = 40;

/** A limit from Cloudflare's settings node, or the 31-day floor when it is missing or outside sane bounds. */
const saneSeconds = (value: unknown, floor: number): number => (typeof value === "number" && Number.isFinite(value) && value >= floor ? value : FALLBACK_MAX_SECONDS);

export const readCloudflareToken = (env: Env): Promise<string | null> => readIntegrationKey(env, CLOUDFLARE_TOKEN_KEY_NAME);

/** A failure that is safe to show the owner: never the token, never Cloudflare's raw reply. */
export class CloudflareApiError extends Error {}
/** The token works but cannot see the account asked for: the account ID, or the token's scope, is wrong. */
export class CloudflareAccountNotVisible extends CloudflareApiError {}

/**
 * The token for one dashboard load, with the GraphQL requests it has sent so far, so the load can
 * pay the account's query allowance back for what it reserved and did not use.
 */
export interface CloudflareCaller {
  readonly token: string;
  queries: number;
}

/** One GraphQL request. Cloudflare answers 200 with an errors list for a refused token or a bad field. */
export async function graphql<T>(caller: CloudflareCaller, query: string, variables: Record<string, unknown>): Promise<T> {
  caller.queries += 1;
  const { token } = caller;
  let text: string;
  try {
    ({ text } = await fetchBounded(GRAPHQL_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    }));
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    throw new CloudflareApiError(error.status === 401 || error.status === 403 ? "Cloudflare refused the token. Check that it has Account Analytics: Read." : `Couldn't reach Cloudflare. ${error.message}`);
  }
  let parsed: { data?: T | null; errors?: { message?: string }[] | null };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new CloudflareApiError("Cloudflare sent an answer Kaku could not read.");
  }
  if (parsed.errors?.length || !parsed.data || !Array.isArray((parsed.data as { viewer?: { accounts?: unknown } }).viewer?.accounts)) {
    // Logged for the owner's Workers Logs, without the token; the admin gets a plain sentence.
    console.error(JSON.stringify({ event: "cloudflare_graphql_failed", errors: (parsed.errors ?? []).map((one) => String(one.message ?? "").slice(0, 200)) }));
    const denied = (parsed.errors ?? []).some((one) => /auth|permission|not authorized|access/i.test(one.message ?? ""));
    throw new CloudflareApiError(denied ? "Cloudflare refused the token for this account. Check the account ID and that the token has Account Analytics: Read." : "Cloudflare could not answer this question.");
  }
  // No account in the answer means the token lost access to it: an error to fix in Integrations, not zero visits.
  if (((parsed.data as { viewer?: { accounts?: unknown[] } }).viewer?.accounts ?? []).length === 0) throw new CloudflareAccountNotVisible("This token can't see that account. Check the account ID and that the token has Account Analytics: Read.");
  return parsed.data;
}

/** Proves the token can read analytics on that account, before Integrations saves it. */
export async function checkCloudflareAccess(token: string, accountId: string): Promise<void> {
  // graphql() refuses an answer without the account, so reaching the end means the token can read it.
  await graphql<{ viewer: { accounts: unknown[] } }>({ token, queries: 0 }, "query($accountTag: string!) { viewer { accounts(filter: { accountTag: $accountTag }) { settings { workersInvocationsAdaptive { enabled } } } } }", { accountTag: accountId });
}

export interface DatasetLimits {
  /** The widest time range one query may cover, in seconds. */
  maxSeconds: number;
  /** How far back data goes, in seconds. */
  keptSeconds: number;
}

/** Each dataset's range and retention from the settings node, which Cloudflare's docs point to instead of fixed numbers. */
export async function datasetLimits(caller: CloudflareCaller, accountId: string, datasets: readonly string[]): Promise<Record<string, DatasetLimits>> {
  const fields = datasets.map((name) => `${name} { maxDuration notOlderThan }`).join(" ");
  const fallback = Object.fromEntries(datasets.map((name) => [name, { maxSeconds: FALLBACK_MAX_SECONDS, keptSeconds: FALLBACK_MAX_SECONDS }]));
  try {
    const data = await graphql<{ viewer: { accounts: { settings: Record<string, { maxDuration?: number; notOlderThan?: number } | null> }[] } }>(caller, `query($accountTag: string!) { viewer { accounts(filter: { accountTag: $accountTag }) { settings { ${fields} } } } }`, { accountTag: accountId });
    const settings = data.viewer.accounts[0]?.settings ?? {};
    return Object.fromEntries(datasets.map((name) => [name, { maxSeconds: saneSeconds(settings[name]?.maxDuration, MIN_WINDOW_SECONDS), keptSeconds: saneSeconds(settings[name]?.notOlderThan, MIN_WINDOW_SECONDS) }]));
  } catch (error) {
    // A settings node Cloudflare renamed or dropped should not take the panels down; the 31-day floor holds for adaptive datasets.
    if (!(error instanceof CloudflareApiError)) throw error;
    return fallback;
  }
}

export interface TimeWindow {
  start: Date;
  end: Date;
}

/** Splits [start, end] into windows no wider than the dataset allows, starting no earlier than it keeps. */
export function windows(start: Date, end: Date, limits: DatasetLimits, now: number = Date.now()): TimeWindow[] {
  // Whole seconds, as Cloudflare's times are: a fractional start would leave a second between windows.
  const earliest = Math.ceil(Math.max(start.getTime(), now - limits.keptSeconds * 1000 + 60_000) / 1000) * 1000;
  const step = Math.max(MIN_WINDOW_SECONDS, limits.maxSeconds) * 1000 - 1000;
  if ((end.getTime() - earliest) / step > MAX_WINDOWS) throw new CloudflareApiError("Cloudflare allows only short time ranges for this account, so Kaku did not ask.");
  // Cloudflare's filters include both ends, and its times are whole seconds, so each window starts a
  // second after the one before ends: nothing on a boundary is counted twice.
  const out: TimeWindow[] = [];
  for (let from = earliest; from < end.getTime(); ) {
    const until = Math.min(end.getTime(), from + step);
    out.push({ start: new Date(from), end: new Date(until) });
    from = until + 1000;
  }
  return out;
}

export const isoDay = (date: Date): string => date.toISOString().slice(0, 10);
