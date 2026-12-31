// The live pointer, `site/live.json`: which site version visitors see, plus the admin address, so
// routing a request never needs D1. Each request that depends on it reads it from R2 once and hands
// it on, so everything in one answer comes from one site version. R2 answers with the newest write
// wherever it is asked, and a copy kept anywhere else would let one location show an earlier version
// after the admin said the change was live. The files a version lists never change and are held for good.

import { DEFAULT_ADMIN_PATH } from "../config";

export const POINTER_KEY = "site/live.json";

export interface LivePointer {
  /** A content release or a direct reference to it from an appearance-only release. */
  contentId?: string;
  appliedSeq?: number;
  onDemand?: boolean;
  generation: number;
  versionId: string | null;
  activationId: string;
  adminPath: string;
  /** The address its pages name. Versions drawn by Kaku up to 1.2 leave it out. */
  origin?: string;
  /** What drew this site version: RENDERER_REVISION. Kaku 1.2.0 wrote its version number here, and earlier ones nothing. */
  drawnBy?: string;
}

export const EMPTY_POINTER: LivePointer = { generation: 0, versionId: null, activationId: "", adminPath: DEFAULT_ADMIN_PATH };

/** By site: the newest pointer this isolate has read. One entry on a normal install, one per visitor's copy in the playground. */
const newestRead = new Map<string, LivePointer>();

type SiteOf = Pick<Env, "SITE_COPY">;
/** Names the site a value held in this isolate belongs to, so one copy never reads another's. */
export const siteKey = (env: SiteOf): string => env.SITE_COPY ?? "";

function isPointer(value: unknown): value is LivePointer {
  const pointer = value as LivePointer;
  return typeof pointer === "object" && pointer !== null && Number.isInteger(pointer.generation) && typeof pointer.activationId === "string" && typeof pointer.adminPath === "string" && (pointer.versionId === null || typeof pointer.versionId === "string");
}

/** Of two reads under way at once, the one that ends last can carry the older pointer. */
function keepNewest(env: SiteOf, read: LivePointer): LivePointer {
  const current = newestRead.get(siteKey(env));
  if (current && current.generation > read.generation) return current;
  newestRead.set(siteKey(env), read);
  return read;
}

async function readPointer(env: Env): Promise<LivePointer> {
  const object = await env.MEDIA.get(POINTER_KEY);
  const parsed = object ? ((await object.json()) as unknown) : EMPTY_POINTER;
  return isPointer(parsed) ? parsed : EMPTY_POINTER;
}

/** The pointer could not be read, and this isolate has never read it. */
export class PointerUnavailable extends Error {}

/**
 * The pointer as R2 has it now. While R2 does not answer, the last one this isolate read stands in:
 * an earlier complete site is better than none. The log line is what tells the two apart.
 */
export async function livePointer(env: Env): Promise<LivePointer> {
  try {
    return keepNewest(env, await readPointer(env));
  } catch (error) {
    const last = lastPointer(env);
    console.error(JSON.stringify({ event: "live_pointer_read_failed", generationShown: last?.generation ?? null, error: String(error) }));
    if (last) return last;
    throw new PointerUnavailable("The live pointer could not be read.");
  }
}

/** The newest pointer this isolate has read, for files that are the same in every version. It can be an earlier one. */
export const lastPointer = (env: SiteOf): LivePointer | null => newestRead.get(siteKey(env)) ?? null;

/** Drops what this isolate has read: when a playground copy ends, and between tests. */
export const forgetPointer = (env: SiteOf = {}): void => void newestRead.delete(siteKey(env));
