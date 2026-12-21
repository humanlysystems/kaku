// The Limiter Durable Object counts attempts in a sliding window. Each counted key (for example the
// code requests from one IP) is its own object, so limits never contend with each other.

import { DurableObject } from "cloudflare:workers";
import { RATE_LIMITS, type RateLimitName } from "./config";
import { sha256Hex } from "./lib/crypto";

export interface LimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class Limiter extends DurableObject<Env> {
  /** Records one attempt if the window has room, and reports whether it was allowed. */
  async hit(limit: number, windowMs: number, now: number = Date.now()): Promise<LimitResult> {
    const recent = (this.ctx.storage.kv.get<number[]>("hits") ?? []).filter((at) => at > now - windowMs);
    if (recent.length >= limit) {
      this.ctx.storage.kv.put("hits", recent);
      return { allowed: false, remaining: 0, retryAfterMs: (recent[0] ?? now) + windowMs - now };
    }
    recent.push(now);
    this.ctx.storage.kv.put("hits", recent);
    // Once the window has passed with no new hits the object holds nothing worth keeping.
    await this.ctx.storage.setAlarm(now + windowMs);
    return { allowed: true, remaining: limit - recent.length, retryAfterMs: 0 };
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/**
 * Counts one attempt against every subject (such as an IP and an email address). All subjects are
 * counted even after one refuses, so trying several addresses from one IP still fills that IP's
 * window. Subjects are hashed so object names never hold an address in the clear.
 */
export async function rateLimit(env: Env, name: RateLimitName, subjects: string[]): Promise<boolean> {
  const { limit, windowMs } = RATE_LIMITS[name];
  const results = await Promise.all(
    subjects.map(async (subject) => {
      const stub = env.LIMITER.getByName(`${name}:${await sha256Hex(subject)}`) as DurableObjectStub<Limiter>;
      return stub.hit(limit, windowMs);
    }),
  );
  return results.every((result) => result.allowed);
}
