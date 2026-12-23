// Worker secrets. `wrangler types` lists only bindings and vars from wrangler.jsonc, so the secrets
// that `wrangler secret put` adds are declared here. The installer generates HASH_SECRET and asks
// for TURNSTILE_SECRET. Kaku refuses the features that need a missing secret rather than running
// them unprotected: no Turnstile secret means no code sign-in, contact form or comments.

interface KakuSecrets {
  /** Keys the HMAC that hashes codes, email addresses and IPs, so the hashes cannot be reversed offline. */
  HASH_SECRET?: string;
  TURNSTILE_SECRET?: string;
  AKISMET_KEY?: string;
  BUTTONDOWN_KEY?: string;
  AI_API_KEY?: string;
}

/** Set only by the playground (playground/), where one Worker holds many sites; a normal install has one and leaves it out. */
interface KakuSiteCopy {
  SITE_COPY?: string;
}

interface Env extends KakuSecrets, KakuSiteCopy {}

declare namespace Cloudflare {
  interface Env extends KakuSecrets, KakuSiteCopy {}
}

