// A new install shows the theme's own pages, not a bare placeholder: the first visit asks for one
// build of the empty site, and from then on / is the theme's home page and unknown paths its 404.

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, settleSite } from "./helpers";

describe("a site with no site version yet", () => {
  it("builds the theme's home and 404 pages after the first visit", async () => {
    const first = await call("/");
    expect(first.status).toBe(503);
    expect(first.headers.get("Retry-After")).toBe("5");
    expect(await first.text()).toContain("being set up");
    // A second visit before the build adds no second job.
    await call("/");
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs").first<{ n: number }>())?.n).toBe(1);

    await settleSite();
    const home = await call("/");
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("<html");
    const missing = await call("/no-such-page");
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain("being set up");
  });
});
