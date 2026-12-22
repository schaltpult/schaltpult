// Website demo video generators (scripts/videos/*.video.ts): they record
// WebM clips into website/src/assets/videos, they assert nothing visual.
// Not part of any test suite; run via `npm run videos:*`.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../scripts/videos",
  outputDir: "../test-results",
  testMatch: "*.video.ts",
  timeout: 300_000,
  workers: 1,
  retries: 1,
  reporter: [["list"]],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
