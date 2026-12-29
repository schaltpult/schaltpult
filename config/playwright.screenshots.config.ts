// Website screenshot generators (scripts/screenshots/*.shot.ts): they write
// gallery PNGs + manifests into website/src, they assert nothing visual.
// Not part of any test suite; run via `npm run screenshots`.
import { defineChromiumConfig } from "./playwrightBase";

export default defineChromiumConfig({
  testDir: "../scripts/screenshots",
  testMatch: "*.shot.ts",
  timeout: 300_000,
  // One at a time: two headless VS Code windows side by side have crashed the renderer.
  workers: 1,
  // Headless VS Code renderers occasionally crash ("Page crashed"); a rerun passes.
  retries: 1,
});
