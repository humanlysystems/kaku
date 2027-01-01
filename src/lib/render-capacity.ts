import { MEMORY } from "../config";
import { beginWork } from "./workload";

// Per isolate. Keep only numeric deadlines, never a request, resolver or
// stream owned by another request. An abandoned invocation cannot strand a
// slot permanently. Cache hits and all editor writes bypass this gate.
export class RenderCapacity {
  private readonly slots: number[];
  constructor(size: number, private readonly metric: string) {
    this.slots = Array(size).fill(0);
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let delay = 2;
    for (;;) {
      signal?.throwIfAborted();
      const now = Date.now();
      const index = this.slots.findIndex(until => until <= now);
      if (index >= 0) {
        const lease = this.slots[index] = now + 30_000;
        const end = beginWork(this.metric);
        try {
          return await work();
        } finally {
          end?.();
          if (this.slots[index] === lease) this.slots[index] = 0;
        }
      }
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(25, delay * 2);
    }
  }
}

export const readers = new RenderCapacity(MEMORY.concurrentReaders, "readerSlots");
export const previews = new RenderCapacity(MEMORY.concurrentPreviews, "previewSlots");
