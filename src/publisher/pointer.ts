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
}

export const EMPTY_POINTER: LivePointer = { generation: 0, versionId: null, activationId: "", adminPath: DEFAULT_ADMIN_PATH };

interface Held {
  pointer: LivePointer;
  expiresAt: number;
}

let held: Held | null = null;

const CACHE_URL = "https://kaku.internal/site/live.json";

function isPointer(value: unknown): value is LivePointer {
  const pointer = value as LivePointer;
  return typeof pointer === "object" && pointer !== null && Number.isInteger(pointer.generation) && typeof pointer.activationId === "string" && typeof pointer.adminPath === "string" && (pointer.versionId === null || typeof pointer.versionId === "string");
}

function keepNewest(candidate: Held): LivePointer {
  if (!held || candidate.pointer.generation >= held.pointer.generation) held = candidate;
  else held = { pointer: held.pointer, expiresAt: candidate.expiresAt };
  return held.pointer;
}

async function refresh(env: Env, now: number): Promise<LivePointer> {
  const cache = caches.default;
  const cached = await cache.match(CACHE_URL);
  const cachedExpiry = Number(cached?.headers.get("X-Kaku-Expires") ?? "0");
  if (cached && cachedExpiry > now) {
    const pointer = (await cached.json()) as unknown;
    if (isPointer(pointer)) return keepNewest({ pointer, expiresAt: cachedExpiry });
  }
  const object = await env.MEDIA.get(POINTER_KEY);
  const parsed = object ? ((await object.json()) as unknown) : EMPTY_POINTER;
  const pointer = isPointer(parsed) ? parsed : EMPTY_POINTER;
  const expiresAt = now + PUBLISH.pointerTtlMs;
  const ttlSeconds = Math.ceil(PUBLISH.pointerTtlMs / 1000);
  await cache.put(CACHE_URL, new Response(JSON.stringify(pointer), { headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${ttlSeconds}`, "X-Kaku-Expires": String(expiresAt) } }));
  return keepNewest({ pointer, expiresAt });
}

export async function livePointer(env: Env, now: number = Date.now()): Promise<LivePointer> {
  if (held && held.expiresAt > now) return held.pointer;
  return refresh(env, now);
}

/**
 * Drops the copy in this isolate and in this location's cache, so the next read goes to R2. The
 * Publisher calls it after a switch; elsewhere the 30-second expiry applies.
 */
export async function forgetPointer(): Promise<void> {
  held = null;
  await caches.default.delete(CACHE_URL);
}
