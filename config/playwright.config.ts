// 06.2-04 T01: real-browser (Chromium) checks against the built production
// renderer. Unit coverage stays on the shared fake DOM (Mocha); these specs
// are excluded from test:unit via tsconfig.test.json (dist-test only feeds
// *.test.js compiled from test/, browser specs live under test/browser and
// are excluded there and discovered only by Playwright).
//
// soakBudgets.spec.ts is EXCLUDED here: its beforeAll deletes and rebuilds the
// dist bundles this suite reads, so it runs alone (workers 1) through
// playwright.soakBudgets.config.ts.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../test/browser",
  outputDir: "../test-results",
  // 48-02: the native-duplication proof runs only via playwright.proof.config.ts.
  // 49.1-05: the harness-cleanup proof runs only via playwright.harnessProof.config.ts.
  testIgnore: ["**/webapp/**", "**/proof/**", "**/harnessProof/**", "**/soakBudgets.spec.ts"],
  timeout: 30_000,
  fullyParallel: false,
  workers: 4,
  reporter: [["list"]],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
