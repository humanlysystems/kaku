import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/** The only keys the fake providers accept, so tests can tell a stored key from a missing one. */
const FAKE_CLAUDE_KEY = "sk-ant-test-key";
const FAKE_AKISMET_KEY = "akismet-test-key";

/**
 * One fake model shared by the Claude and OpenAI-compatible fakes. It answers each of Kaku's fixed
 * prompts by their first line, and words in the checked text pick a good or a bad reply.
 */
function fakeModelReply(system: string, user: string): string {
  if (system.startsWith("You check one comment")) return user.includes("BUY CHEAP PILLS") ? '{"label":"spam","score":0.97}' : '{"label":"clean","score":0.03}';
  if (system.startsWith("You identify the language")) return user.includes("Bonjour") ? '{"language":"fr"}' : '{"language":"en"}';
  if (system.startsWith("You translate")) {
    if (user.includes("EMDASH-REPLY")) return "Hello \u2014 friend, see https://example.com/a";
    if (user.includes("EXTRA-PARAGRAPH")) return "Hello friend.\n\nSee https://example.com/a";
    if (user.includes("LINK-CHANGE")) return "Hello friend, see https://elsewhere.example/b";
    return "Hello friend, see https://example.com/a";
  }
  if (system.startsWith("You help an author")) return user.includes("EMDASH-ALWAYS") ? "Slow \u2014 mornings" : "Most mornings start with the kettle.";
  return "OK";
}

async function fakeClaude(request: Request): Promise<Response> {
  if (request.headers.get("x-api-key") !== FAKE_CLAUDE_KEY) return Response.json({ type: "error" }, { status: 401 });
  const path = new URL(request.url).pathname;
  if (path.startsWith("/v1/models")) return Response.json({ data: [{ id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }] });
  const body = (await request.json()) as { system: string; messages: { content: string }[] };
  return Response.json({ content: [{ type: "text", text: fakeModelReply(body.system, body.messages[0]?.content ?? "") }] });
}

async function fakeOpenAiCompatible(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/models")) return Response.json({ data: [{ id: "llama-test" }] });
  const body = (await request.json()) as { messages: { content: string }[] };
  return Response.json({ choices: [{ message: { content: fakeModelReply(body.messages[0]?.content ?? "", body.messages[1]?.content ?? "") } }] });
}

async function fakeAkismet(request: Request): Promise<Response> {
  const form = new URLSearchParams(await request.text());
  if (form.get("api_key") !== FAKE_AKISMET_KEY) return new Response("invalid");
  const path = new URL(request.url).pathname;
  if (path.endsWith("/verify-key")) return new Response("valid");
  if (path.endsWith("/comment-check")) return new Response(form.get("comment_author") === "viagra-test-123" ? "true" : "false");
  return new Response("Thanks for making the web a better place.");
}

/** The only Buttondown key the fake accepts; an address starting "already" answers as already subscribed. */
const FAKE_BUTTONDOWN_KEY = "buttondown-test-key";

async function fakeButtondown(request: Request): Promise<Response> {
  if (request.headers.get("Authorization") !== `Token ${FAKE_BUTTONDOWN_KEY}`) return Response.json({ detail: "Invalid token." }, { status: 401 });
  const body = (await request.json()) as { email_address?: string };
  if (body.email_address?.startsWith("already")) return Response.json({ code: "email_already_exists" }, { status: 400 });
  return Response.json({ id: "subscriber-test", email_address: body.email_address }, { status: 201 });
}

/** This test site's resources, base64url JSON as bin/site-resources.mjs passes them: the fake below refuses usage queries not filtered to them. */
const SITE_RESOURCES = Buffer.from(JSON.stringify({ worker: "kaku-test", databaseId: "00000000-0000-4000-8000-000000000001", bucket: "kaku-media", queueIds: ["a".repeat(32), "b".repeat(32)] })).toString("base64url");
const SITE_FILTERS: Record<string, string> = {
  workersInvocationsAdaptive: 'scriptName: "kaku-test"',
  durableObjectsInvocationsAdaptiveGroups: 'scriptName: "kaku-test"',
  // The periodic dataset has no scriptName; it is filtered by the namespaces invocations name.
  durableObjectsPeriodicGroups: `namespaceId_in: ["${"c".repeat(32)}", "${"d".repeat(32)}"]`,
  d1AnalyticsAdaptiveGroups: 'databaseId: "00000000-0000-4000-8000-000000000001"',
  d1StorageAdaptiveGroups: 'databaseId: "00000000-0000-4000-8000-000000000001"',
  r2OperationsAdaptiveGroups: 'bucketName: "kaku-media"',
  r2StorageAdaptiveGroups: 'bucketName: "kaku-media"',
  queueMessageOperationsAdaptiveGroups: `queueId_in: ["${"a".repeat(32)}", "${"b".repeat(32)}"]`,
};

/**
 * Cloudflare's GraphQL Analytics API. "cf-good-token" reads account "0123456789abcdef0123456789abcdef"
 * and gets fixed figures per dataset; "cf-no-queues" gets an error for the Queues dataset only;
 * "cf-narrow-d1" reports a one-hour D1 window; "cf-budget" reads like the good token on its own
 * account; "cf-no-objects" gets an error for Durable Objects invocations only; any
 * other token is refused as Cloudflare refuses it, with a 200 and an errors list.
 */
async function fakeCloudflareGraphql(request: Request): Promise<Response> {
  const token = request.headers.get("authorization")?.replace("Bearer ", "");
  const { query, variables } = (await request.json()) as { query: string; variables: Record<string, string> };
  const refused = Response.json({ data: null, errors: [{ message: "not authorized for that account" }] });
  if (!["cf-good-token", "cf-no-queues", "cf-narrow-d1", "cf-budget", "cf-no-objects"].includes(token ?? "")) return refused;
  // Each test token has its own account, so one test's cached usage never answers another's.
  if (variables.accountTag !== ({ "cf-no-queues": "1123456789abcdef0123456789abcdef", "cf-narrow-d1": "2123456789abcdef0123456789abcdef", "cf-budget": "3123456789abcdef0123456789abcdef", "cf-no-objects": "4123456789abcdef0123456789abcdef" }[token] ?? "0123456789abcdef0123456789abcdef")) return Response.json({ data: { viewer: { accounts: [] } } });
  // "cf-narrow-d1" says D1 can be asked an hour at a time, which a month cannot fit in the window budget.
  if (query.includes("settings")) return Response.json({ data: { viewer: { accounts: [{ settings: token === "cf-narrow-d1" ? { d1AnalyticsAdaptiveGroups: { maxDuration: 3600, notOlderThan: 2_678_400 } } : {} }] } } });
  const nodes: Record<string, unknown[]> = {};
  // A usage query must be filtered to this site; one that is not would count other Workers too.
  const unfiltered = Object.entries(SITE_FILTERS).find(([dataset, filter]) => query.includes(`: ${dataset}(`) && !query.includes(filter));
  if (unfiltered) return Response.json({ data: null, errors: [{ message: `${unfiltered[0]} was not filtered to this site` }] });
  // D1 and Durable Objects datasets take dates; the others take times, as Cloudflare's schema types them.
  const dated = /: (d1AnalyticsAdaptiveGroups|d1StorageAdaptiveGroups|durableObjects\w+)\(/.test(query);
  if (/rows: \w+\(/.test(query) && !query.includes(dated ? "$start: Date!" : "$start: Time!")) return Response.json({ data: null, errors: [{ message: "wrong type for $start" }] });
  if (query.includes("rumPageloadEventsAdaptiveGroups")) {
    for (const [, alias] of query.matchAll(/(\w+): rumPageloadEventsAdaptiveGroups/g)) {
      const start = variables[`${alias!.replace(/(days|paths|refs|total)$/, "")}s`]!;
      if (alias!.endsWith("days")) nodes[alias!] = [{ count: 30, sum: { visits: 12 }, dimensions: { date: start.slice(0, 10) } }];
      if (alias!.endsWith("paths")) nodes[alias!] = [{ count: 20, sum: { visits: 8 }, dimensions: { requestPath: "/" } }, { count: 10, sum: { visits: 4 }, dimensions: { requestPath: "/cf-top-post" } }];
      if (alias!.endsWith("refs")) nodes[alias!] = [{ count: 9, sum: { visits: 7 }, dimensions: { refererHost: "www.google.com" } }, { count: 6, sum: { visits: 5 }, dimensions: { refererHost: "" } }, { count: 2, sum: { visits: 2 }, dimensions: { refererHost: "news.example.com" } }];
      if (alias!.endsWith("total")) nodes[alias!] = [{ count: 15, sum: { visits: 6 } }];
    }
  }
  if (query.includes("workersInvocationsAdaptive")) nodes.rows = [{ sum: { requests: 12_000_000, cpuTimeUs: 2_000_000_000 } }];
  if (query.includes("d1AnalyticsAdaptiveGroups")) nodes.rows = [{ sum: { rowsRead: 48_000_000, rowsWritten: 86_000 } }];
  if (query.includes("r2OperationsAdaptiveGroups")) nodes.rows = [{ sum: { requests: 1_100_000 }, dimensions: { actionType: "GetObject" } }, { sum: { requests: 2_000 }, dimensions: { actionType: "PutObject" } }, { sum: { requests: 50 }, dimensions: { actionType: "DeleteObject" } }];
  if (query.includes("r2StorageAdaptiveGroups")) // Oldest first, as rows from several windows arrive: the newest reading must win.
nodes.rows = [{ max: { payloadSize: 1, metadataSize: 0 }, dimensions: { bucketName: "kaku-media", datetime: "2026-12-25T00:00:00Z" } }, { max: { payloadSize: 2 * 1024 ** 3, metadataSize: 0 }, dimensions: { bucketName: "kaku-media", datetime: "2026-12-26T00:00:00Z" } }];
  if (query.includes("d1StorageAdaptiveGroups")) nodes.rows = [{ max: { databaseSizeBytes: 300 * 1024 ** 2 }, dimensions: { databaseId: "00000000-0000-4000-8000-000000000001", date: "2026-12-26" } }];
  // Storage cannot be filtered by namespace: another Worker's namespace comes back too and must be dropped.
  if (query.includes("durableObjectsStorageGroups")) nodes.rows = [{ max: { storedBytes: 1024 ** 2 }, dimensions: { namespaceIds: ["c".repeat(32)], date: "2026-12-26" } }, { max: { storedBytes: 2 * 1024 ** 2 }, dimensions: { namespaceIds: ["d".repeat(32)], date: "2026-12-26" } }, { max: { storedBytes: 9 * 1024 ** 3 }, dimensions: { namespaceIds: ["e".repeat(32)], date: "2026-12-26" } }, { max: { storedBytes: 5 * 1024 ** 3 }, dimensions: { namespaceIds: ["c".repeat(32), "e".repeat(32)], date: "2026-12-26" } }];
  if (query.includes("durableObjectsInvocationsAdaptiveGroups") && token === "cf-no-objects") return Response.json({ data: null, errors: [{ message: "unknown field" }] });
  if (query.includes("durableObjectsInvocationsAdaptiveGroups")) nodes.rows = [{ sum: { requests: 1_500_000 }, dimensions: { namespaceId: "c".repeat(32) } }, { sum: { requests: 500_000 }, dimensions: { namespaceId: "d".repeat(32) } }];
  if (query.includes("durableObjectsPeriodicGroups")) nodes.rows = [{ sum: { duration: 500_000, rowsRead: 1_000_000, rowsWritten: 52_000_000 } }];
  if (query.includes("queueMessageOperationsAdaptiveGroups")) {
    if (token === "cf-no-queues") return Response.json({ data: null, errors: [{ message: "unknown field" }] });
    nodes.rows = [{ sum: { billableOperations: 14_000 } }];
  }
  return Response.json({ data: { viewer: { accounts: [nodes] } } });
}

/** Turnstile always passes, except for two tokens that stand for an answer that is not JSON and an unreachable service. */
async function fakeTurnstile(request: Request): Promise<Response> {
  const token = (await request.formData()).get("response");
  if (token === "not-json-token") return new Response("<html>Bad gateway</html>", { status: 502 });
  if (token === "unreachable-token") throw new Error("connection reset");
  return Response.json({ success: true });
}

export default defineConfig(async () => {
  // The tests read the bundled themes as the Worker does, from the module the theme build writes,
  // so a template edited since the last build is what they check.
  execFileSync(process.execPath, ["scripts/build-themes.mjs"], { stdio: "inherit" });
  const migrations = await readD1Migrations("./migrations");
  return {
    // Lets tests run the admin's own save code; test/admin-modules.d.ts holds its types.
    resolve: { alias: { "#admin": fileURLToPath(new URL("./admin/src", import.meta.url)) } },
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Outbound calls from the Worker under test never reach the internet: Turnstile always
          // passes, and the AI and Akismet hosts the tests use get the fakes above.
          outboundService: (request: Request) => {
            const host = new URL(request.url).hostname;
            if (host === "challenges.cloudflare.com") return fakeTurnstile(request);
            if (host === "api.anthropic.com") return fakeClaude(request);
            if (host === "llm.example.com") return fakeOpenAiCompatible(request);
            // These two list the key they were sent as a model, so a test can see which key reached them.
            if (host === "keyed.example.com" || host === "keyed-two.example.com") return Response.json({ data: [{ id: `saw-${request.headers.get("authorization")?.replace("Bearer ", "") ?? "no-key"}` }] });
            if (host === "rest.akismet.com") return fakeAkismet(request);
            if (host === "api.buttondown.com") return fakeButtondown(request);
            if (host === "api.cloudflare.com") return fakeCloudflareGraphql(request);
            if (host === "redirect.example.com") return new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } });
            return new Response("No network in tests", { status: 502 });
          },
          bindings: { TEST_MIGRATIONS: migrations, SITE_HOST: "localhost", SITE_ORIGIN: "http://localhost:8787", KAKU_RESOURCES: SITE_RESOURCES, TURNSTILE_SECRET: "1x0000000000000000000000000000000AA", HASH_SECRET: "test-hash-secret-that-is-long-enough-0123456789" } },
      }),
    ],
    // The playground has its own Worker and its own tests (playground/vitest.config.ts).
    // Theme and admin stylesheets are processed so a test's `?raw` import reads the file; Vitest leaves CSS empty otherwise.
    // A GitHub runner can take twice as long as usual, and some tests wait PUBLISH.liveWaitMs, so 5 seconds, the default, is too short there.
    test: { testTimeout: 15_000, setupFiles: ["./test/apply-migrations.ts"], include: ["test/**/*.test.ts"], css: { include: [/\/(themes|admin)\/.+\.css(\?|$)/] } },
  };
});
