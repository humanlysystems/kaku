// The Limiter Durable Object counts attempts in a sliding window. Each counted subject (for example
// the code requests from one network) is its own object, so limits never contend with each other.

import { DurableObject } from "cloudflare:workers";
import { RATE_LIMITS, type RateLimitName } from "./config";
import { keyedHash, normalizeEmail } from "./lib/crypto";

export interface LimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/**
 * Decides one attempt from the times already counted, and gives the times to keep. With
 * `pauseAfterLast`, reaching the limit refuses everything for a full window after the last allowed
 * attempt, and the count then starts afresh, instead of making room as each attempt ages out. An
 * attempt that costs more than one (a reservation of several queries) needs room for all of them.
 */
export function countHit(stored: number[], limit: number, windowMs: number, pauseAfterLast: boolean, now: number, cost = 1): { result: LimitResult; hits: number[] } {
  if (pauseAfterLast && stored.length >= limit) {
    const until = (stored.at(-1) ?? 0) + windowMs;
    if (until > now) return { result: { allowed: false, remaining: 0, retryAfterMs: until - now }, hits: stored };
  }
  const recent = stored.filter((at) => at > now - windowMs);
  if (recent.length + cost > limit) return { result: { allowed: false, remaining: Math.max(0, limit - recent.length), retryAfterMs: (recent[0] ?? now) + windowMs - now }, hits: recent };
  const hits = [...recent, ...Array<number>(cost).fill(now)];
  return { result: { allowed: true, remaining: limit - hits.length, retryAfterMs: 0 }, hits };
}

export class Limiter extends DurableObject<Env> {
  /** Records one attempt if the window has room, and reports whether it was allowed. */
  async hit(limit: number, windowMs: number, pauseAfterLast = false, now: number = Date.now(), cost = 1): Promise<LimitResult> {
    const { result, hits } = countHit(this.ctx.storage.kv.get<number[]>("hits") ?? [], limit, windowMs, pauseAfterLast, now, cost);
    this.ctx.storage.kv.put("hits", hits);
    // Once the window has passed with no new hits the object holds nothing worth keeping.
    // Never earlier than an alarm already set: another isolate's clock may run a little behind.
    if (result.allowed) await this.ctx.storage.setAlarm(Math.max(now + windowMs, (await this.ctx.storage.getAlarm()) ?? 0));
    return result;
  }

  /** Takes back up to `count` of the units counted at `at`, for a reservation that used less than it held. */
  refund(count: number, at: number): void {
    const hits = this.ctx.storage.kv.get<number[]>("hits") ?? [];
    let left = count;
    const kept = hits.filter((time) => (time === at && left > 0 ? (left -= 1, false) : true));
    // Nothing matched (the window already passed and the alarm cleared it): leave storage empty.
    if (kept.length !== hits.length) this.ctx.storage.kv.put("hits", kept);
  }

  /** Reports whether the window has room, without counting an attempt. */
  peek(limit: number, windowMs: number, now: number = Date.now()): boolean {
    return (this.ctx.storage.kv.get<number[]>("hits") ?? []).filter((at) => at > now - windowMs).length < limit;
  }

  /** Forgets every counted attempt. */
  async clear(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

export type LimitSubject = { ip: string } | { email: string } | { user: string };

/**
 * The key a subject is counted under. An IPv6 client usually holds a whole /64, so it is counted
 * per /64; an email address is counted in its one normalized form; a user by their id.
 */
export function limitKey(subject: LimitSubject): string {
  if ("user" in subject) return `user:${subject.user}`;
  if ("email" in subject) return `email:${normalizeEmail(subject.email)}`;
  if (!subject.ip.includes(":")) return `ip:${subject.ip}`;
  const [head = "", tail = ""] = subject.ip.toLowerCase().split("::");
  const groups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const full = subject.ip.includes("::") ? [...groups, ...Array<string>(8 - groups.length - tailGroups.length).fill("0"), ...tailGroups] : groups;
  return `ip6:${full.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** The object that counts one subject. Names are keyed hashes, so they never hold an address in the clear. */
const limiterFor = async (env: Env, name: RateLimitName, subject: LimitSubject) =>
  env.LIMITER.getByName(`${name}:${await keyedHash(env.HASH_SECRET, limitKey(subject))}`) as DurableObjectStub<Limiter>;

/**
 * Counts one attempt against every subject (such as an IP and an email address). All subjects are
 * counted even after one refuses, so trying several addresses from one network still fills that
 * network's window.
 */
export async function rateLimit(env: Env, name: RateLimitName, subjects: LimitSubject[]): Promise<boolean> {
  const { limit, windowMs } = RATE_LIMITS[name];
  const pauseAfterLast = "pauseAfterLast" in RATE_LIMITS[name];
  const results = await Promise.all(
    subjects.map(async (subject) => (await limiterFor(env, name, subject)).hit(limit, windowMs, pauseAfterLast)),
  );
  return results.every((result) => result.allowed);
}

/**
 * Holds `cost` units of the subject's window at once, or none when they do not all fit. The caller
 * gives back what it did not use with refundLimit, using the returned time.
 */
export async function reserveLimit(env: Env, name: RateLimitName, subject: LimitSubject, cost: number): Promise<{ allowed: boolean; at: number }> {
  const { limit, windowMs } = RATE_LIMITS[name];
  const at = Date.now();
  const result = await (await limiterFor(env, name, subject)).hit(limit, windowMs, false, at, cost);
  return { allowed: result.allowed, at };
}

/** Gives back units a reservation held and did not use. */
export async function refundLimit(env: Env, name: RateLimitName, subject: LimitSubject, count: number, at: number): Promise<void> {
  if (count > 0) await (await limiterFor(env, name, subject)).refund(count, at);
}

/** True while the subject still has room under the limit; counts nothing. */
export async function underLimit(env: Env, name: RateLimitName, subject: LimitSubject): Promise<boolean> {
  const { limit, windowMs } = RATE_LIMITS[name];
  return (await limiterFor(env, name, subject)).peek(limit, windowMs);
}

/** Starts the subject's count afresh, for a person who lifts a block by hand. */
export async function clearLimit(env: Env, name: RateLimitName, subject: LimitSubject): Promise<void> {
  await (await limiterFor(env, name, subject)).clear();
}
