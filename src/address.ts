// The site's address. Kaku has no setting for it: Cloudflare sends a request here only on an address the
// owner connected to the Worker, so a request is answered at the address it came to. Work without a
// request (publishing, mail, the Cron Trigger) and the full addresses inside stored pages use the one
// kept in site_state, which follows the domain the owner connects.

import { PUBLISH } from "./config";
import { ADDRESS_KEY, claimSiteState, readSiteState } from "./db/site-state";
import { livePointer, type LivePointer, siteKey } from "./publisher/pointer";
import { recordRedraw, sendJob } from "./publisher/ops";

const isLocal = (hostname: string): boolean => hostname === "localhost" || hostname.endsWith(".localhost") || hostname.startsWith("[") || /^[\d.]+$/.test(hostname);
/** Addresses a site has before its owner connects a domain. */
const isStarting = (hostname: string): boolean => isLocal(hostname) || hostname.endsWith(".workers.dev");
const hostOf = (origin: string): string => new URL(origin).hostname;

/** `env` with SITE_HOST and SITE_ORIGIN set to an address. */
export const atAddress = (env: Env, origin: string): Env => ({ ...env, SITE_HOST: hostOf(origin), SITE_ORIGIN: origin });

/**
 * `env` at the kept address, for work that no request started. A database restored to an earlier time can
 * lack it, and then the live site version still names it. A site nobody has opened has none yet.
 */
export async function atKeptAddress(env: Env): Promise<Env> {
  const origin = (await readSiteState(env.DB, ADDRESS_KEY)) ?? env.SITE_ORIGIN ?? (await livePointer(env)).origin;
  return origin ? atAddress(env, origin) : env;
}

/**
 * Whether a visit at `next` moves the site from `kept`. A connected domain replaces workers.dev, and the
 * domain itself replaces its www form. Between two domains a visit cannot tell which one the owner
 * means, so there the owner's sign-in decides (keepOwnersAddress).
 */
const visitMoves = (kept: string | null, next: string): boolean =>
  kept === null || (isStarting(hostOf(kept)) && !isStarting(hostOf(next))) || hostOf(kept) === `www.${hostOf(next)}`;

/**
 * Where a request goes instead of being answered: http to https, and www to the site's domain.
 * `kept` is the address of the live site version; without it only http is redirected.
 */
export function addressRedirect(url: URL, kept?: string): Response | null {
  const toHttps = url.protocol === "http:" && !isLocal(url.hostname);
  const toDomain = kept !== undefined && url.hostname === `www.${hostOf(kept)}`;
  if (!toHttps && !toDomain) return null;
  const target = new URL(url);
  if (toHttps) target.protocol = "https:";
  if (toDomain) target.hostname = hostOf(kept);
  // Not stored by browsers: the owner can connect another domain.
  return new Response(null, { status: 308, headers: { Location: target.href, "Cache-Control": "no-store" } });
}

/** Stored pages name the address in full, in link previews, feeds and the sitemap, so they are drawn again. */
async function drawAt(env: Env, origin: string, { versionId, activationId }: LivePointer): Promise<void> {
  if (versionId) await sendJob(env, await recordRedraw(env.DB, `address:${origin}:${activationId}`));
}

/** By site: the last address this isolate looked at and when, so visits at a second address do not each read the database. */
const looked = new Map<string, { at: number; seen: string }>();

/**
 * Keeps the address of a visit when it is the first or moves the site. `env` is the Worker's own:
 * its SITE_ORIGIN is set only where wrangler.jsonc still names the address, as it did up to 1.2. A database problem never reaches the visitor.
 */
export async function keepVisitedAddress(env: Env, origin: string, live: LivePointer): Promise<void> {
  const seen = `${live.activationId} ${origin}`;
  const last = looked.get(siteKey(env));
  if (last?.seen === seen && Date.now() - last.at < PUBLISH.redrawWindowMs) return;
  looked.set(siteKey(env), { at: Date.now(), seen });
  try {
    const stored = await readSiteState(env.DB, ADDRESS_KEY);
    const known = stored ?? env.SITE_ORIGIN ?? null;
    if (known !== origin && !visitMoves(known, origin)) return;
    if (stored !== origin && !(await claimSiteState(env.DB, ADDRESS_KEY, stored, origin))) return;
    // A version from before 1.3 does not say where it was drawn. The config can have changed since, so it is drawn once more.
    if (live.origin !== origin) await drawAt(env, origin, live);
  } catch (error) {
    looked.delete(siteKey(env));
    console.error(JSON.stringify({ event: "address_not_kept", error: error instanceof Error ? error.message : "unknown" }));
  }
}

/** An owner who signs in at another connected domain moves the site there. `env` is at the address of the request. */
export async function keepOwnersAddress(env: Env, userId: string): Promise<void> {
  const stored = await readSiteState(env.DB, ADDRESS_KEY);
  if (stored === null || stored === env.SITE_ORIGIN || isLocal(env.SITE_HOST)) return;
  const user = await env.DB.prepare("SELECT role FROM users WHERE id = ?").bind(userId).first<{ role: string }>();
  if (user?.role !== "owner" || !(await claimSiteState(env.DB, ADDRESS_KEY, stored, env.SITE_ORIGIN))) return;
  await drawAt(env, env.SITE_ORIGIN, await livePointer(env));
}

/** Drops what this isolate has looked at. Used by tests. */
export const forgetAddresses = (): void => looked.clear();
