// The soak budget gate isolated from the parallel webview suite: its beforeAll
// deletes and rebuilds the dist bundles every other spec reads, so it must run
// alone at workers 1.
import { defineChromiumConfig } from "./playwrightBase";

export default defineChromiumConfig({
  testDir: "../test/browser",
  testMatch: /soakBudgets\.spec\.ts/,
  timeout: 30_000,
  workers: 1,
});
