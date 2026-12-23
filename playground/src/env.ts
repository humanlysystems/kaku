// The playground Worker's bindings and fixed values.

import type { Limiter } from "../../src/limiter";
import { HOUR_MS, MINUTE_MS } from "../../src/config";
import type { PlaygroundCopy } from "./copy";

export interface PlaygroundEnv {
  ASSETS: Fetcher;
  COPIES: DurableObjectNamespace<PlaygroundCopy>;
  LIMITER: DurableObjectNamespace<Limiter>;
  SITE_HOST: string;
  SITE_ORIGIN: string;
  HASH_SECRET: string;
}

export const PLAYGROUND = {
  /** How long a copy lives, whatever happens in it. */
  lifeMs: 30 * MINUTE_MS,
  /** New copies per network, so one visitor cannot fill the account; a shared office still gets in. */
  newCopies: { limit: 20, windowMs: HOUR_MS },
  /** New copies from everyone together, which caps what someone with many addresses can start. */
  allCopies: { limit: 600, windowMs: HOUR_MS },
  /** A copy this large takes no more changes. The sample site is about 2 MB. */
  maxBytes: 50 * 1024 * 1024,
  getKakuUrl: "https://getkaku.org/#install",
} as const;
