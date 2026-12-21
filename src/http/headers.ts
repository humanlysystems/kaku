// Response headers from docs/design.md, "Headers on the site". The public policy allows the two video
// hosts; only pages that carry a comment or contact form also allow the Turnstile widget, so every
// other page runs no third-party script at all. The admin drops the video frames, adds blob: images
// for upload previews and never lets a response be stored.

const TURNSTILE = "https://challenges.cloudflare.com";

const VIDEO_FRAMES = "https://www.youtube-nocookie.com https://player.vimeo.com";

const publicCsp = (allowTurnstile: boolean): string =>
  [
    "default-src 'self'",
    allowTurnstile ? `script-src 'self' ${TURNSTILE}` : "script-src 'self'",
    allowTurnstile ? `frame-src ${TURNSTILE} ${VIDEO_FRAMES}` : `frame-src ${VIDEO_FRAMES}`,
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

export const PUBLIC_HEADERS: Readonly<Record<string, string>> = { ...COMMON, "Content-Security-Policy": publicCsp(false) };

/** For the pages a site version marks as carrying a form (see ListedObject.forms). */
export const PUBLIC_FORM_HEADERS: Readonly<Record<string, string>> = { ...COMMON, "Content-Security-Policy": publicCsp(true) };

export const ADMIN_HEADERS: Readonly<Record<string, string>> = {
  ...COMMON,
  "Content-Security-Policy": ADMIN_CSP,
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

/** Files a visitor downloads but the site never runs, such as PDFs. */
export const SANDBOX_CSP = "sandbox";

export function withHeaders(response: Response, headers: Readonly<Record<string, string>>): Response {
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) if (!copy.headers.has(name)) copy.headers.set(name, value);
  return copy;
}
