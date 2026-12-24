// Facts about the incoming request that security checks rely on.

import { forbidden, HttpError } from "./respond";

/** The client's IP as Cloudflare saw it. Locally there is no header, so a fixed value stands in. */
export const clientIp = (request: Request): string => request.headers.get("CF-Connecting-IP") ?? "127.0.0.1";

/**
 * The /24 of an IPv4 address or the /48 of an IPv6 address. The audit log keeps only this, so it
 * can show where a sign-in came from without storing the full address.
 */
export function ipPrefix(ip: string): string {
  if (ip.includes(":")) {
    const groups = expandIpv6(ip);
    return groups ? `${groups.slice(0, 3).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/48` : "";
  }
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : "";
}

/** Expands `::` so an IPv6 address has all eight groups, or returns null when it is not one. */
function expandIpv6(ip: string): string[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  return groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group)) ? groups.map((group) => group.toLowerCase()) : null;
}

export const userAgent = (request: Request): string => (request.headers.get("User-Agent") ?? "").slice(0, 300);

/** The most characters of a place kept, against an odd value from upstream. */
const PLACE_CHARS = 80;

/**
 * The approximate place Cloudflare puts the client in, "London, GB", or the country alone when the
 * city is unknown; empty locally, where there is no `cf`. Sign-ins record it for "Where" in Your
 * account › Security, as the privacy policy says (src/render/privacy.ts).
 */
export function approximatePlace(request: Request): string {
  const cf = request.cf as { city?: unknown; country?: unknown } | undefined;
  const city = typeof cf?.city === "string" ? cf.city.trim() : "";
  const country = typeof cf?.country === "string" && /^[A-Z]{2}$/.test(cf.country) ? cf.country : "";
  return [city, country].filter(Boolean).join(", ").slice(0, PLACE_CHARS);
}

const CHANGE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Requests that change data must carry an Origin header equal to the site's own origin, on top of the
 * SameSite=Strict cookie. A missing Origin is refused: every browser that can sign in sends it.
 */
export function assertSameOrigin(request: Request, siteOrigin: string): void {
  if (!CHANGE_METHODS.has(request.method)) throw new HttpError(405, "method_not_allowed", "Use POST, PUT or DELETE.");
  if (request.headers.get("Origin") !== siteOrigin) throw forbidden("This request did not come from the site.");
}

export const isChangeMethod = (method: string): boolean => CHANGE_METHODS.has(method);
