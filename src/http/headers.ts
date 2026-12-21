// Response headers from docs/design.md, "Headers on the site". The public policy allows the two video
// hosts; only pages that carry a form (comments, contact, newsletter signup) also allow the Turnstile
// widget, and only while Cloudflare Web Analytics is on do pages allow its beacon, so a site with
// neither runs no third-party script at all. The admin drops the video frames, adds blob: images for
// upload previews and never lets a response be stored.

const TURNSTILE = "https://challenges.cloudflare.com";

const VIDEO_FRAMES = "https://www.youtube-nocookie.com https://player.vimeo.com";

/** Where the Web Analytics beacon script comes from, and where it reports the visit. */
const WEB_ANALYTICS_SCRIPT = "https://static.cloudflareinsights.com";
const WEB_ANALYTICS_REPORT = "https://cloudflareinsights.com";

interface PublicPolicyOptions {
  turnstile: boolean;
  analytics: boolean;
}

const publicCsp = ({ turnstile, analytics }: PublicPolicyOptions): string =>
  [
    "default-src 'self'",
    ["script-src 'self'", turnstile ? TURNSTILE : "", analytics ? WEB_ANALYTICS_SCRIPT : ""].filter(Boolean).join(" "),
    turnstile ? `frame-src ${TURNSTILE} ${VIDEO_FRAMES}` : `frame-src ${VIDEO_FRAMES}`,
    // Without analytics, default-src 'self' already covers connections; the directive appears only to widen it.
    ...(analytics ? [`connect-src 'self' ${WEB_ANALYTICS_REPORT}`] : []),
    "img-src 'self' data:",
    "style-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

const ADMIN_CSP = [
  "default-src 'self'",
  `script-src 'self' ${TURNSTILE}`,
  `frame-src ${TURNSTILE}`,
  "img-src 'self' data: blob:",
  "style-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const COMMON = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
} as const;

export const PUBLIC_HEADERS: Readonly<Record<string, string>> = { ...COMMON, "Content-Security-Policy": publicCsp({ turnstile: false, analytics: false }) };

/**
 * The policy for one page of a site version, from what the site version marks it as carrying
 * (ListedObject.forms and ListedObject.analytics). An unmarked page gets PUBLIC_HEADERS' policy.
 */
export function publicPageHeaders(page: { forms?: boolean; analytics?: boolean }): Readonly<Record<string, string>> {
  return { ...COMMON, "Content-Security-Policy": publicCsp({ turnstile: page.forms === true, analytics: page.analytics === true }) };
}

export const ADMIN_HEADERS: Readonly<Record<string, string>> = {
  ...COMMON,
  "Content-Security-Policy": ADMIN_CSP,
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

/**
 * The draft preview under the admin path: the public policy, since it is a public page drawn by the
 * theme, with the admin's no-store and noindex, since it shows unpublished text to one signed-in person.
 */
export const PREVIEW_HEADERS: Readonly<Record<string, string>> = { ...PUBLIC_HEADERS, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

/** Files a visitor downloads but the site never runs, such as PDFs. */
export const SANDBOX_CSP = "sandbox";

export function withHeaders(response: Response, headers: Readonly<Record<string, string>>): Response {
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) if (!copy.headers.has(name)) copy.headers.set(name, value);
  return copy;
}
