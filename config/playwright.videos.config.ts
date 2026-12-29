// Website demo video generators (scripts/videos/*.video.ts): they record
// WebM clips into website/src/assets/videos, they assert nothing visual.
// Not part of any test suite; run via `npm run videos:*`.
import { defineChromiumConfig } from "./playwrightBase";

export default defineChromiumConfig({
  testDir: "../scripts/videos",
  testMatch: "*.video.ts",
  timeout: 300_000,
  // One at a time: two headless VS Code windows side by side have crashed the renderer.
  workers: 1,
  // Headless VS Code renderers occasionally crash ("Page crashed"); a rerun passes.
  retries: 1,
});
