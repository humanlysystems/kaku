// Facts about the incoming request that security checks rely on.

import { forbidden, HttpError } from "./respond";

/** The client's IP as Cloudflare saw it. Locally there is no header, so a fixed value stands in. */
export const clientIp = (request: Request): string => request.headers.get("CF-Connecting-IP") ?? "127.0.0.1";

/**
 * The /24 of an IPv4 address or the /48 of an IPv6 address. The audit log keeps only this, so it
 * can show where a sign-in came from without storing the full address.
 */
export function ipPrefix(ip: string): string {
  if (ip.includes(":")) return `${ip.split(":").slice(0, 3).join(":")}::/48`;
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : "";
}

export const userAgent = (request: Request): string => (request.headers.get("User-Agent") ?? "").slice(0, 300);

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
