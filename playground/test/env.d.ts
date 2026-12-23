declare namespace Cloudflare {
  interface Env {
    COPIES: DurableObjectNamespace<import("../src/copy").PlaygroundCopy>;
  }
}
