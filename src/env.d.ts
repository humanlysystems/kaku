// Worker secrets. `wrangler types` lists only bindings and vars from wrangler.jsonc, so the secrets
// that `wrangler secret put` adds are declared here. Each one is optional: Kaku runs without it and
// turns the matching feature off.

declare namespace Cloudflare {
  interface Env {
    TURNSTILE_SECRET?: string;
    AKISMET_KEY?: string;
    BUTTONDOWN_KEY?: string;
    AI_API_KEY?: string;
  }
}
