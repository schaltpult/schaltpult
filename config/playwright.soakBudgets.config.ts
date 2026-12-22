// The soak budget gate isolated from the parallel webview suite: its beforeAll
// deletes and rebuilds the dist bundles every other spec reads, so it must run
// alone at workers 1.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../test/browser",
  outputDir: "../test-results",
  testMatch: /soakBudgets\.spec\.ts/,
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
