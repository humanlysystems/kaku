import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The playground's own tests run against playground/wrangler.jsonc. Nothing they do reaches the internet.
export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc", environment: "local" },
      miniflare: { outboundService: () => new Response("No network in tests", { status: 502 }) },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
