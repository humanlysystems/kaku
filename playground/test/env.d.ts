declare namespace Cloudflare {
  interface Env {
    COPIES: DurableObjectNamespace<import("../src/copy").PlaygroundCopy>;
    LIMITER: DurableObjectNamespace<import("../../src/limiter").Limiter>;
  }
}
