// Website screenshot generators (scripts/screenshots/*.shot.ts): they write
// gallery PNGs + manifests into website/src, they assert nothing visual.
// Not part of any test suite; run via `npm run screenshots`.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../scripts/screenshots",
  outputDir: "../test-results",
  testMatch: "*.shot.ts",
  timeout: 300_000,
  // One at a time: two headless VS Code windows side by side have crashed the renderer.
  workers: 1,
  // Headless VS Code renderers occasionally crash ("Page crashed"); a rerun passes.
  retries: 1,
  reporter: [["list"]],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
