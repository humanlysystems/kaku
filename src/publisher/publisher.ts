// The Publisher Durable Object builds site versions one at a time and switches the live pointer.
// See docs/design.md, "Building a site version".

import { DurableObject } from "cloudflare:workers";

export class Publisher extends DurableObject<Env> {
  // Deferred: the build, switch and clean-up runner arrives with the publishing milestone. Until then
  // the object exists so its binding and storage migration are in place from the first install.
  async status(): Promise<{ phase: string }> {
    return { phase: this.ctx.storage.kv.get<string>("phase") ?? "idle" };
  }
}
