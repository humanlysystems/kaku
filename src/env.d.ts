// Worker secrets. `wrangler types` lists only bindings and vars from wrangler.jsonc, so the secrets
// that `wrangler secret put` adds are declared here. The installer generates HASH_SECRET and asks
// for TURNSTILE_SECRET. Kaku refuses the features that need a missing secret rather than running
// them unprotected: no Turnstile secret means no code sign-in, contact form,
// comments or newsletter signup.

interface KakuSecrets {
  /** Keys the HMAC that hashes codes, email addresses and IPs, so the hashes cannot be reversed offline. */
  HASH_SECRET?: string;
  TURNSTILE_SECRET?: string;
}

/** Set only by the playground (playground/), where one Worker holds many sites; a normal install has one and leaves it out. */
interface KakuSiteCopy {
  SITE_COPY?: string;
}

/**
 * This site's Worker name, D1 database ID, R2 bucket and queue IDs as base64url JSON, which `npm run deploy` and
 * the installer pass with --var (bin/site-resources.mjs). The Dashboard's Cloudflare usage is filtered
 * to them (src/lib/cloudflare-usage.ts).
 */
interface KakuDeployVars {
  KAKU_RESOURCES?: string;
}

/** The address a request came to, or the kept one for work without a request. Filled in by src/address.ts, not by configuration. */
interface KakuAddress {
  SITE_HOST: string;
  SITE_ORIGIN: string;
}

interface Env extends KakuSecrets, KakuSiteCopy, KakuDeployVars, KakuAddress {}

declare namespace Cloudflare {
  interface Env extends KakuSecrets, KakuSiteCopy, KakuDeployVars, KakuAddress {}
}

