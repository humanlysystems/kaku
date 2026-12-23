import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The playground's own tests run against playground/playground.jsonc. Nothing they do reaches the internet.
export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: { configPath: "./playground.jsonc", environment: "local" },
      // The start page's bot check is the one request that leaves; its answer passes every token but "fail-token".
      miniflare: {
        outboundService: async (request: Request) => {
          if (new URL(request.url).hostname !== "challenges.cloudflare.com") return new Response("No network in tests", { status: 502 });
          return Response.json({ success: (await request.formData()).get("response") !== "fail-token" });
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
