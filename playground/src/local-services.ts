// The rest of what Kaku expects around it, inside one Durable Object: the Publisher, the limits and
// the queues. No email leaves a copy and no other service is reached.

import { countHit } from "../../src/limiter";
import { Publisher } from "../../src/publisher/publisher";

/** The Publisher's own alarm. The copy has one real alarm and shares it out (copy.ts). */
export interface BuildAlarm {
  get(): number | null;
  set(at: number): Promise<void>;
  /** False while the copy is being made, when no alarm runs. */
  canRun(): boolean;
}

/** Kaku's Publisher, run inside the visitor's copy instead of in an object of its own. */
export class CopyPublisher extends Publisher {
  constructor(state: DurableObjectState, env: Env, private readonly buildAlarm: BuildAlarm) {
    super(state, env);
    const storage = { kv: state.storage.kv, sql: state.storage.sql, getAlarm: async () => buildAlarm.get(), setAlarm: (at: number) => buildAlarm.set(at) };
    // The Publisher reads only these from its context.
    this.ctx = { storage } as unknown as DurableObjectState<{}>;
  }

  /** The sample site's posts are published while no run can start, so nothing waits for one: begin() builds them together. */
  override async whenLive(jobId: string, waitMs: number): Promise<boolean> {
    return this.buildAlarm.canRun() && super.whenLive(jobId, waitMs);
  }
}

const LIMIT_PREFIX = "limit:";

/**
 * The Limiter's counts, kept in the copy: they pace one visitor, who is the only person there. Once
 * the copy has ended nothing is written, so a request still running then cannot bring storage back.
 */
const copyLimiter = (kv: SyncKvStorage, isOpen: () => boolean) => ({
  getByName: (name: string) => ({
    hit: async (limit: number, windowMs: number, pauseAfterLast = false) => {
      const { result, hits } = countHit(kv.get<number[]>(LIMIT_PREFIX + name) ?? [], limit, windowMs, pauseAfterLast, Date.now());
      if (isOpen()) kv.put(LIMIT_PREFIX + name, hits);
      return result;
    },
    peek: async (limit: number, windowMs: number) => (kv.get<number[]>(LIMIT_PREFIX + name) ?? []).filter((at) => at > Date.now() - windowMs).length < limit,
    clear: async () => void kv.delete(LIMIT_PREFIX + name),
  }),
});

/** Forgets every count, so what the sample content used up is not the visitor's. */
export function clearLimits(kv: SyncKvStorage): void {
  for (const [key] of [...kv.list({ prefix: LIMIT_PREFIX })]) kv.delete(key);
}

/** Drops every message: mail is never sent, and spam checks need a service the playground has none of. */
const silentQueue = { send: async () => undefined, sendBatch: async () => undefined };

export function localServices(kv: SyncKvStorage, publisher: () => Publisher, isOpen: () => boolean) {
  return {
    PUBLISHER: { idFromName: (name: string) => name, get: publisher },
    LIMITER: copyLimiter(kv, isOpen),
    PUBLISH_QUEUE: { send: () => publisher().wake() },
    MAIL_QUEUE: silentQueue,
    CHECKS_QUEUE: silentQueue,
    EMAIL: { send: () => Promise.reject(new Error("The playground sends no email.")) },
  };
}
