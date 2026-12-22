// Website tutorial generators (scripts/tutorials/*.tutorial.ts): they write
// step screenshots into website/src/assets/tutorials; the npm script then runs
// scripts/tutorials/generate.mjs to write the tutorial pages. Not part of any
// test suite; run via `npm run tutorials`.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../scripts/tutorials",
  outputDir: "../test-results",
  testMatch: "*.tutorial.ts",
  timeout: 300_000,
  // One at a time: two headless VS Code windows side by side have crashed the renderer.
  workers: 1,
  // Headless VS Code renderers occasionally crash ("Page crashed"); a rerun passes.
  retries: 1,
  reporter: [["list"]],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
