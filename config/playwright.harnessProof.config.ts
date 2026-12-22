// 49.1 (WR-01): opt-in proof that the per-file harness fixture drains a failed
// spec's server in a second file of the same worker. Runs only through
// scripts/verify-harness-cleanup.mjs; both default configs ignore it.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../test/browser/harnessProof",
  outputDir: "../test-results",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
