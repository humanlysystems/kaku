// The playground Worker's bindings and fixed values.

import type { Limiter } from "../../src/limiter";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../src/config";
import type { PlaygroundCopy } from "./copy";

export interface PlaygroundEnv {
  ASSETS: Fetcher;
  COPIES: DurableObjectNamespace<PlaygroundCopy>;
  LIMITER: DurableObjectNamespace<Limiter>;
  SITE_HOST: string;
  SITE_ORIGIN: string;
  HASH_SECRET: string;
  /** The public key of the Turnstile widget on the start page. */
  TURNSTILE_SITE_KEY?: string;
  /** A Worker secret. Without it no playground starts: the bot check fails closed. */
  TURNSTILE_SECRET?: string;
}

export const PLAYGROUND = {
  /** How long a copy lives, whatever happens in it. */
  lifeMs: 30 * MINUTE_MS,
  /** New copies per network (an IPv4 address or an IPv6 /64): one a day. */
  newCopies: { limit: 1, windowMs: DAY_MS },
  /** New copies from everyone together, which caps what someone with many addresses can start. */
  allCopies: { limit: 600, windowMs: HOUR_MS },
  /** A copy this large takes no more changes. The sample site is about 2 MB. */
  maxBytes: 50 * 1024 * 1024,
  getKakuUrl: "https://getkaku.org/#install",
  /** The Turnstile action the start page's widget names and the server checks. */
  startAction: "playground_start",
} as const;
