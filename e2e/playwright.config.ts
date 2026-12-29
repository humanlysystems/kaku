// Browser tests of the whole of Kaku: the real admin, the real Worker and the pages a visitor gets. Each test starts
// a site of its own in a temporary folder, so tests never share content and never touch the development site.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "playwright/test";

// KAKU_E2E_WEBKIT names a WebKit that is already on the computer, in place of the one Playwright installs.

/** Each test runs a Worker beside its browser; more than three at once slows all of them on a laptop. */
const SITES_AT_ONCE = 3;

export default defineConfig({
  testDir: ".",
  outputDir: join(tmpdir(), "kaku-e2e"),
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: SITES_AT_ONCE,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: { actionTimeout: 10_000, viewport: { width: 1280, height: 900 }, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }, { name: "webkit", use: { browserName: "webkit", launchOptions: { executablePath: process.env.KAKU_E2E_WEBKIT } } }],
});
