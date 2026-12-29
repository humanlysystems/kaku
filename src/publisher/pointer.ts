// The live pointer, `site/live.json`: which site version visitors see, plus the admin address, so
// routing a request never needs D1. It is held in memory and in the Cache API with one absolute
// expiry 30 seconds after it was fetched from R2. A copy taken from the cache keeps the cache's
// expiry. Each request that finds the copy expired does its own refresh, because I/O started by one
// request cannot be awaited safely by another; an older generation never replaces a newer one.

import { DEFAULT_ADMIN_PATH, PUBLISH } from "../config";

export const POINTER_KEY = "site/live.json";

export interface LivePointer {
  generation: number;
  versionId: string | null;
  activationId: string;
  adminPath: string;
  /** The Kaku version that drew this site version. Missing on pointers written before 1.2.0. */
  drawnBy?: string;
}

export const EMPTY_POINTER: LivePointer = { generation: 0, versionId: null, activationId: "", adminPath: DEFAULT_ADMIN_PATH };

interface Held {
  pointer: LivePointer;
  expiresAt: number;
  /** When it was read from R2; 0 for one that came from the location's cache. */
  readAt: number;
}

/** By site: one entry on a normal install, one per visitor's copy in the playground. */
const held = new Map<string, Held>();

type SiteOf = Pick<Env, "SITE_COPY">;
/** Names the site a value held in this isolate belongs to, so one copy never reads another's. */
export const siteKey = (env: SiteOf): string => env.SITE_COPY ?? "";

const cacheUrl = (env: SiteOf): string => `https://kaku.internal/${env.SITE_COPY ? `copies/${env.SITE_COPY}/` : ""}site/live.json`;

function isPointer(value: unknown): value is LivePointer {
  const pointer = value as LivePointer;
  return typeof pointer === "object" && pointer !== null && Number.isInteger(pointer.generation) && typeof pointer.activationId === "string" && typeof pointer.adminPath === "string" && (pointer.versionId === null || typeof pointer.versionId === "string");
}

function keepNewest(env: SiteOf, candidate: Held): LivePointer {
  const current = held.get(siteKey(env));
  const newest = !current || candidate.pointer.generation >= current.pointer.generation ? candidate : { ...current, expiresAt: candidate.expiresAt };
  held.set(siteKey(env), newest);
  return newest.pointer;
}

async function readPointer(env: Env): Promise<LivePointer> {
  const object = await env.MEDIA.get(POINTER_KEY);
  const parsed = object ? ((await object.json()) as unknown) : EMPTY_POINTER;
  return isPointer(parsed) ? parsed : EMPTY_POINTER;
}

async function refresh(env: Env, now: number): Promise<LivePointer> {
  // A copy lives in one Durable Object, so its memory is the only place a pointer is held.
  if (env.SITE_COPY) return keepNewest(env, { pointer: await readPointer(env), expiresAt: now + PUBLISH.pointerTtlMs, readAt: now });
  const cache = caches.default;
  const cached = await cache.match(cacheUrl(env));
  const cachedExpiry = Number(cached?.headers.get("X-Kaku-Expires") ?? "0");
  if (cached && cachedExpiry > now) {
    const pointer = (await cached.json()) as unknown;
    if (isPointer(pointer)) return keepNewest(env, { pointer, expiresAt: cachedExpiry, readAt: 0 });
  }
  const pointer = await readPointer(env);
  const expiresAt = now + PUBLISH.pointerTtlMs;
  const ttlSeconds = Math.ceil(PUBLISH.pointerTtlMs / 1000);
  await cache.put(cacheUrl(env), new Response(JSON.stringify(pointer), { headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${ttlSeconds}`, "X-Kaku-Expires": String(expiresAt) } }));
  return keepNewest(env, { pointer, expiresAt, readAt: now });
}

export async function livePointer(env: Env, now: number = Date.now()): Promise<LivePointer> {
  const current = held.get(siteKey(env));
  if (current && current.expiresAt > now) return current.pointer;
  return refresh(env, now);
}

/** The pointer as R2 has it now, unless this isolate read it there less than `atMostEveryMs` ago. */
export async function newestPointer(env: Env, atMostEveryMs = 0): Promise<LivePointer> {
  const now = Date.now();
  const current = held.get(siteKey(env));
  if (current && atMostEveryMs > 0 && now - current.readAt < atMostEveryMs) return current.pointer;
  return keepNewest(env, { pointer: await readPointer(env), expiresAt: now + PUBLISH.pointerTtlMs, readAt: now });
}

/**
 * Drops the copy in this isolate and in this location's cache, so the next read goes to R2. The
 * Publisher calls it after a switch; elsewhere the 30-second expiry applies.
 */
export async function forgetPointer(env: SiteOf = {}): Promise<void> {
  held.delete(siteKey(env));
  if (env.SITE_COPY) return;
  try {
    await caches.default.delete(cacheUrl(env));
  } catch (error) {
    // A site on a workers.dev address gets "Unable to delete cached response." The switch in R2 is already made, so
    // this must not count as a failed build: a copy still in the cache expires 30 seconds after it was read.
    console.warn(JSON.stringify({ message: "clearing the cached live pointer failed; it expires by itself", error: String(error) }));
  }
}
