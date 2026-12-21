type D1Migration = import("cloudflare:test").D1Migration;
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: D1Migration[];
  }
}
