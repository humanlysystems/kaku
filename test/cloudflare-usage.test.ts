import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { readIntegrationKey } from "../src/ai/keys";
import { readSettings, writeSettingsStatement } from "../src/db/settings";
import { costOf, PLAN_BASE_USD, projectedAmounts, siteResources } from "../src/lib/cloudflare-usage";
import { periodBuckets, sourceName } from "../src/lib/cloudflare-visitors";
import { CloudflareApiError, windows } from "../src/lib/cloudflare-analytics";
import { countHit, refundLimit, reserveLimit } from "../src/limiter";
import { call, publishEntry, signedInAs } from "./helpers";

// The fake Cloudflare API in vitest.config.ts accepts these and nothing else.
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "cf-good-token";

interface Row {
  visitors: { visits: number; pageViews: number; visitsBefore: number | null; keys: string[]; topPages: { path: string; title: string | null; views: number }[]; sources: { name: string; visits: number }[] } | null;
  visitorsError: string | null;
  usage: { estimate: number; projected: number; meters: { id: string; used: number; included: number }[] } | null;
  usageError: string | null;
}

const save = (cookie: string, body: Record<string, unknown>) => call("/ctrl/api/integrations/cloudflare-usage", { method: "PUT", body, cookie });

describe("Integrations › Cloudflare usage", () => {
  it("saves a token Cloudflare accepts for the account, sealed, and never returns it", async () => {
    const cookie = await signedInAs(`cf-save-${crypto.randomUUID()}@site.example`, "owner");
    const saved = await save(cookie, { accountId: ACCOUNT.toUpperCase(), token: GOOD_TOKEN });
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain(GOOD_TOKEN);
    expect((await readSettings(env.DB, "integrations")).cloudflareAccountId).toBe(ACCOUNT);
    expect(await readIntegrationKey(env, "cloudflare-usage")).toBe(GOOD_TOKEN);
    const overview = await (await call("/ctrl/api/integrations", { cookie })).text();
    expect(overview).not.toContain(GOOD_TOKEN);
    expect(JSON.parse(overview).cloudflareUsage).toEqual({ accountId: ACCOUNT, hasKey: true });
    // Saving the ID again without a token checks and keeps the stored one.
    expect((await save(cookie, { accountId: ACCOUNT })).status).toBe(200);
    expect((await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie })).status).toBe(200);
    expect(await readIntegrationKey(env, "cloudflare-usage")).toBeNull();
    expect((await readSettings(env.DB, "integrations")).cloudflareAccountId).toBe("");
  });

  it("refuses a malformed ID, a token Cloudflare refuses, an account the token can't see, and non-owners", async () => {
    const cookie = await signedInAs(`cf-refuse-${crypto.randomUUID()}@site.example`, "owner");
    const malformed = await save(cookie, { accountId: "not-an-id", token: GOOD_TOKEN });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ field: "accountId" });
    const refused = await save(cookie, { accountId: ACCOUNT, token: "cf-wrong-token" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ field: "token", message: expect.stringContaining("Account Analytics: Read") });
    // A working token pasted with an account it cannot see is the account ID's fault.
    const elsewhere = await save(cookie, { accountId: "9123456789abcdef0123456789abcdef", token: GOOD_TOKEN });
    expect(elsewhere.status).toBe(400);
    expect(await elsewhere.json()).toMatchObject({ field: "accountId", message: expect.stringContaining("can't see that account") });
    const unseen = await save(cookie, { accountId: "f".repeat(32), token: GOOD_TOKEN });
    expect(unseen.status).toBe(400);
    expect(await readIntegrationKey(env, "cloudflare-usage")).toBeNull();
    const editor = await signedInAs(`cf-editor-${crypto.randomUUID()}@site.example`, "editor");
    expect((await save(editor, { accountId: ACCOUNT, token: GOOD_TOKEN })).status).toBe(403);
  });
});

describe("the dashboard's Cloudflare row", () => {
  it("is offered to owners only once a token is saved, and answers 404 before", async () => {
    const owner = await signedInAs(`cf-row-${crypto.randomUUID()}@site.example`, "owner");
    await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie: owner });
    expect(((await (await call("/ctrl/api/dashboard", { cookie: owner })).json()) as { cloudflare: boolean }).cloudflare).toBe(false);
    expect((await call("/ctrl/api/dashboard/cloudflare", { cookie: owner })).status).toBe(404);
    expect((await save(owner, { accountId: ACCOUNT, token: GOOD_TOKEN })).status).toBe(200);
    expect(((await (await call("/ctrl/api/dashboard", { cookie: owner })).json()) as { cloudflare: boolean }).cloudflare).toBe(true);
    const author = await signedInAs(`cf-author-${crypto.randomUUID()}@site.example`, "author");
    expect(((await (await call("/ctrl/api/dashboard", { cookie: author })).json()) as { cloudflare: boolean }).cloudflare).toBe(false);
    expect((await call("/ctrl/api/dashboard/cloudflare", { cookie: author })).status).toBe(403);
  });

  it("tells only owners whether the latest sign-in mail went out", async () => {
    await env.DB.prepare("INSERT INTO mail_outbox (id, kind, to_address, subject, body_text, status, created_at) VALUES (?, 'sign_in_code', 'x@site.example', 's', 'b', 'failed', ?)").bind(crypto.randomUUID(), new Date().toISOString()).run();
    const health = async (role: "owner" | "author") => ((await (await call("/ctrl/api/dashboard", { cookie: await signedInAs(`cf-mail-${role}-${crypto.randomUUID()}@site.example`, role) })).json()) as { health: { signInMail: string | null } }).health.signInMail;
    expect(await health("author")).toBeNull();
    expect(await health("owner")).not.toBeNull();
  });

  it("shows visits by day with titles and grouped sources, and the month's usage against the plan", async () => {
    const owner = await signedInAs(`cf-data-${crypto.randomUUID()}@site.example`, "owner");
    const top = await publishEntry(owner, "post", "cf-top-post");
    // Another address waits to be published; visitors still come to the live one.
    const { entry } = (await (await call(`/ctrl/api/entries/${top}`, { cookie: owner })).json()) as { entry: { version: number } };
    expect((await call(`/ctrl/api/entries/${top}`, { method: "PUT", cookie: owner, body: { version: entry.version, slug: "cf-top-post-moved" } })).status).toBe(200);
    expect((await save(owner, { accountId: ACCOUNT, token: GOOD_TOKEN })).status).toBe(200);
    const row = (await (await call("/ctrl/api/dashboard/cloudflare?period=7d", { cookie: owner })).json()) as Row;
    expect(row.visitorsError).toBeNull();
    expect(row.visitors!.keys).toHaveLength(7);
    expect(row.visitors!.visits).toBe(12);
    expect(row.visitors!.pageViews).toBe(30);
    expect(row.visitors!.visitsBefore).toBe(6);
    expect(row.visitors!.topPages).toEqual([
      { path: "/", title: "Home", views: 20 },
      { path: "/cf-top-post", title: "Title cf-top-post", views: 10 },
    ]);
    expect(row.visitors!.sources.map((source) => source.name)).toEqual(["Search", "Direct", "news.example.com"]);

    expect(row.usageError).toBeNull();
    const meter = (id: string) => row.usage!.meters.find((one) => one.id === id)!;
    expect(meter("workerRequests")).toMatchObject({ used: 12_000_000, included: 10_000_000 });
    expect(meter("cpuMs").used).toBe(2_000_000);
    // The newest reading per bucket, not the sum of every reading.
    expect(meter("r2StorageBytes").used).toBe(2 * 1024 ** 3);
    expect(meter("r2ClassB").used).toBe(1_100_000);
    expect(meter("emails")).toMatchObject({ included: 3_000 });
    expect(meter("d1StorageBytes")).toMatchObject({ used: 300 * 1024 ** 2, included: 5 * 1024 ** 3 });
    expect(meter("durableObjectRequests")).toMatchObject({ used: 2_000_000, included: 1_000_000 });
    expect(meter("durableObjectGbSeconds")).toMatchObject({ used: 500_000, included: 400_000, unit: "gbSeconds" });
    expect(meter("durableObjectRowsRead").used).toBe(1_000_000);
    expect(meter("durableObjectRowsWritten")).toMatchObject({ used: 52_000_000, included: 50_000_000 });
    // The newest reading of each of this Worker's namespaces, added up; another Worker's is left out,
    // and so is a reading shared with another Worker's namespace.
    expect(meter("durableObjectStorageBytes").used).toBe(3 * 1024 ** 2);
    // Over the allowances: 2M Worker requests at $0.30 a million, 1M Durable Objects requests at
    // $0.15 a million, 100,000 GB-s at $12.50 a million and 2M rows written at $1 a million.
    expect(row.usage!.estimate).toBe(5 + 0.6 + 0.15 + 1.25 + 2);
  });

  it("shows the other meters when one dataset fails", async () => {
    const owner = await signedInAs(`cf-partial-${crypto.randomUUID()}@site.example`, "owner");
    expect((await save(owner, { accountId: "1123456789abcdef0123456789abcdef", token: "cf-no-queues" })).status).toBe(200);
    const row = (await (await call("/ctrl/api/dashboard/cloudflare?period=30d", { cookie: owner })).json()) as Row;
    expect(row.usage!.meters.map((one) => one.id)).not.toContain("queueOperations");
    expect(row.usage!.meters.map((one) => one.id)).toContain("workerRequests");
    await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie: owner });
  });

  it("drops only the Durable Objects meters when their invocations cannot be read", async () => {
    const owner = await signedInAs(`cf-objects-${crypto.randomUUID()}@site.example`, "owner");
    expect((await save(owner, { accountId: "4123456789abcdef0123456789abcdef", token: "cf-no-objects" })).status).toBe(200);
    const row = (await (await call("/ctrl/api/dashboard/cloudflare?period=30d", { cookie: owner })).json()) as Row;
    const ids = row.usage!.meters.map((one) => one.id);
    for (const id of ["durableObjectRequests", "durableObjectGbSeconds", "durableObjectRowsRead", "durableObjectRowsWritten", "durableObjectStorageBytes"]) expect(ids).not.toContain(id);
    expect(ids).toEqual(expect.arrayContaining(["workerRequests", "d1StorageBytes", "queueOperations"]));
    await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie: owner });
  });

  it("drops only the meters of a dataset Cloudflare allows too short a range for", async () => {
    const owner = await signedInAs(`cf-narrow-${crypto.randomUUID()}@site.example`, "owner");
    expect((await save(owner, { accountId: "2123456789abcdef0123456789abcdef", token: "cf-narrow-d1" })).status).toBe(200);
    const row = (await (await call("/ctrl/api/dashboard/cloudflare?period=12m", { cookie: owner })).json()) as Row;
    const ids = row.usage!.meters.map((one) => one.id);
    // Early in a month an hour-wide D1 window still fits the budget; only past day one does it not.
    if (new Date().getUTCDate() > 2) expect(ids).not.toContain("d1RowsRead");
    expect(ids).toContain("workerRequests");
    expect(ids).toContain("queueOperations");
    await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie: owner });
  });
});

describe("the cost and the buckets", () => {
  it("adds only what goes over each allowance to the plan's base", () => {
    expect(costOf({})).toBe(PLAN_BASE_USD);
    expect(costOf({ workerRequests: 10_000_000, d1RowsWritten: 50_000_000 })).toBe(5);
    expect(costOf({ d1RowsWritten: 52_000_000, r2ClassA: 2_000_000 })).toBe(5 + 2 + 4.5);
    expect(costOf({ r2StorageBytes: 20 * 1024 ** 3 })).toBe(5.15);
    expect(costOf({ d1StorageBytes: 7 * 1024 ** 3, durableObjectStorageBytes: 10 * 1024 ** 3 })).toBe(5 + 1.5 + 1);
    expect(costOf({ durableObjectRequests: 3_000_000, durableObjectGbSeconds: 1_400_000 })).toBe(5 + 0.3 + 12.5);
  });

  it("reads this site's resources only in the shape Cloudflare gives them", () => {
    const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const good = { worker: "my-site", databaseId: "00000000-0000-4000-8000-000000000001", bucket: "eu_my-media", queueIds: ["a".repeat(32)] };
    expect(siteResources(encode(good))).toEqual(good);
    expect(siteResources(undefined)).toBeNull();
    expect(siteResources("not base64 json")).toBeNull();
    // Each value goes into a GraphQL filter, so a quote or brace never gets through.
    expect(siteResources(encode({ ...good, worker: 'x" } }) { secret' }))).toBeNull();
    expect(siteResources(encode({ ...good, databaseId: "db" }))).toBeNull();
    expect(siteResources(encode({ ...good, queueIds: [] }))).toBeNull();
    expect(siteResources(encode({ ...good, queueIds: ["A".repeat(32)] }))).toBeNull();
  });

  it("grows counted usage to the whole month but keeps storage as it is", () => {
    const now = new Date("2026-12-16T00:00:00Z");
    const projected = projectedAmounts({ workerRequests: 1_000, r2StorageBytes: 5_000, d1StorageBytes: 6_000, durableObjectStorageBytes: 7_000, durableObjectGbSeconds: 300 }, now);
    expect(projected.workerRequests).toBe(Math.round(1_000 * (31 / 15)));
    expect(projected.durableObjectGbSeconds).toBe(Math.round(300 * (31 / 15)));
    expect(projected).toMatchObject({ r2StorageBytes: 5_000, d1StorageBytes: 6_000, durableObjectStorageBytes: 7_000 });
  });

  it("names sources and builds buckets for each period", () => {
    expect(sourceName("", "site.example")).toBe("Direct");
    expect(sourceName("www.site.example", "site.example")).toBe("Direct");
    expect(sourceName("www.google.co.uk", "site.example")).toBe("Search");
    expect(sourceName("t.co", "site.example")).toBe("Social");
    expect(sourceName("Blog.Example.org", "site.example")).toBe("blog.example.org");
    const now = new Date("2026-12-26T10:00:00Z");
    expect(periodBuckets("7d", now).keys).toEqual(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
    const year = periodBuckets("12m", now);
    expect(year.keys[0]).toBe("2026-01");
    expect(year.keys[11]).toBe("2026-12");
    expect(year.previousStart).toBeNull();
  });

  it("splits a range into windows no wider than allowed and no older than kept", () => {
    const now = Date.parse("2026-12-26T00:00:00Z");
    const split = windows(new Date("2026-01-01T00:00:00Z"), new Date(now), { maxSeconds: 31 * 86_400, keptSeconds: 183 * 86_400 }, now);
    expect(split[0]!.start.getTime()).toBeGreaterThan(now - 183 * 86_400_000);
    expect(split.every((window) => window.end.getTime() - window.start.getTime() <= 31 * 86_400_000)).toBe(true);
    expect(split.at(-1)!.end.getTime()).toBe(now);
    // Windows never share a moment, as Cloudflare's filters include both ends.
    split.slice(1).forEach((window, index) => expect(window.start.getTime()).toBe(split[index]!.end.getTime() + 1000));
  });

  it("refuses a range Cloudflare would split into too many windows instead of looping or sending them", () => {
    const now = Date.parse("2026-12-26T00:00:00Z");
    expect(() => windows(new Date("2026-12-01T00:00:00Z"), new Date(now), { maxSeconds: 1, keptSeconds: 183 * 86_400 }, now)).toThrow(CloudflareApiError);
    expect(windows(new Date("2026-12-25T00:00:00Z"), new Date(now), { maxSeconds: 1, keptSeconds: 183 * 86_400 }, now).length).toBe(24);
  });

  it("tells the owner a token that lost the account, instead of showing zero visits", async () => {
    const owner = await signedInAs(`cf-lost-${crypto.randomUUID()}@site.example`, "owner");
    expect((await save(owner, { accountId: ACCOUNT, token: GOOD_TOKEN })).status).toBe(200);
    // As if access to the account was taken away after the save: Cloudflare answers with no account.
    const integrations = await readSettings(env.DB, "integrations");
    await writeSettingsStatement(env.DB, "integrations", { ...integrations, cloudflareAccountId: "9123456789abcdef0123456789abcdef" }, null).run();
    const row = (await (await call("/ctrl/api/dashboard/cloudflare?period=30d", { cookie: owner })).json()) as Row;
    expect(row.visitors).toBeNull();
    expect(row.visitorsError).toMatch(/can't see that account/);
    expect(row.usage).toBeNull();
    await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie: owner });
  });

  it("refuses a load the account's query allowance cannot cover, and gives back what a load did not use", async () => {
    const account = "3123456789abcdef0123456789abcdef";
    const owner = await signedInAs(`cf-budget-${crypto.randomUUID()}@site.example`, "owner");
    expect((await save(owner, { accountId: account, token: "cf-budget" })).status).toBe(200);
    const subject = { user: `cloudflare:${account}` };
    // Fill the window but for 10 queries: fewer than one uncached load could need.
    const filler = await reserveLimit(env, "cloudflareQueries", subject, 270);
    expect(filler.allowed).toBe(true);
    expect((await call("/ctrl/api/dashboard/cloudflare?period=12m", { cookie: owner })).status).toBe(429);
    await refundLimit(env, "cloudflareQueries", subject, 270, filler.at);
    // Emails count by UTC month, Cloudflare's billing month.
    await env.DB.prepare("INSERT INTO monthly_counts (month, name, count) VALUES (?, 'mail_sent_utc', 7) ON CONFLICT (month, name) DO UPDATE SET count = 7").bind(new Date().toISOString().slice(0, 7)).run();
    const answer = await call("/ctrl/api/dashboard/cloudflare?period=12m", { cookie: owner });
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as Row).usage!.meters.find((one) => one.id === "emails")!.used).toBe(7);
    // That load reserved its worst case and returned the unused part, so most of the window is free again.
    expect((await reserveLimit(env, "cloudflareQueries", subject, 265)).allowed).toBe(true);
    await call("/ctrl/api/integrations/cloudflare-usage", { method: "DELETE", cookie: owner });
  });
});

describe("a reservation of several units", () => {
  it("is allowed only when every unit fits, and counts them all", () => {
    expect(countHit([1, 2, 3], 5, 1000, false, 10, 2).result.allowed).toBe(true);
    expect(countHit([1, 2, 3], 5, 1000, false, 10, 2).hits).toEqual([1, 2, 3, 10, 10]);
    expect(countHit([1, 2, 3], 5, 1000, false, 10, 3).result.allowed).toBe(false);
  });
});
