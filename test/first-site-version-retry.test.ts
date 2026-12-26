// A first build that used up its attempts must not leave a new install on the setting-up page for
// good: a visit some minutes later puts it back in the queue, and a visit straight after does not.

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, settleSite } from "./helpers";

const firstBuild = () => env.DB.prepare("SELECT status, attempts FROM publish_jobs WHERE idempotency_key = 'first-site-version'").first<{ status: string; attempts: number }>();
const failFirstBuild = (minutesAgo: number) =>
  env.DB.prepare("UPDATE publish_jobs SET status = 'failed', attempts = 5, error = 'R2 was unavailable', updated_at = ? WHERE idempotency_key = 'first-site-version'").bind(new Date(Date.now() - minutesAgo * 60_000).toISOString()).run();

describe("a failed first build", () => {
  it("waits a few minutes, then a visit queues it again and the site comes up", async () => {
    expect((await call("/")).status).toBe(503);

    await failFirstBuild(1);
    expect((await call("/")).status).toBe(503);
    expect(await firstBuild()).toEqual({ status: "failed", attempts: 5 });

    await failFirstBuild(6);
    expect((await call("/")).status).toBe(503);
    expect(await firstBuild()).toEqual({ status: "waiting", attempts: 0 });

    await settleSite();
    expect((await call("/")).status).toBe(200);
  });
});
