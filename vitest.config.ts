import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Outbound calls from the Worker under test never reach the internet: Turnstile always passes.
          outboundService: (request: Request) =>
            new URL(request.url).hostname === "challenges.cloudflare.com" ? Response.json({ success: true }) : new Response("No network in tests", { status: 502 }),
          bindings: { TEST_MIGRATIONS: migrations, TURNSTILE_SECRET: "1x0000000000000000000000000000000AA", HASH_SECRET: "test-hash-secret-that-is-long-enough-0123456789" } },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
