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
            if (host === "redirect.example.com") return new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } });
            return new Response("No network in tests", { status: 502 });
          },
          bindings: { TEST_MIGRATIONS: migrations, TURNSTILE_SECRET: "1x0000000000000000000000000000000AA", HASH_SECRET: "test-hash-secret-that-is-long-enough-0123456789" } },
      }),
    ],
    // The playground has its own Worker and its own tests (playground/vitest.config.ts).
    // Theme stylesheets are processed so a test's `?raw` import reads the file; Vitest leaves CSS empty otherwise.
    test: { setupFiles: ["./test/apply-migrations.ts"], include: ["test/**/*.test.ts"], css: { include: [/\/themes\/.+\.css(\?|$)/] } },
  };
});
