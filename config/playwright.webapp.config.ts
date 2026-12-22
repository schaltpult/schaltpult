// Each spec owns its state: mkdtemp config/state dirs, `--port 0` servers
// (serverHarness), per-test browser contexts — so 4 workers are safe.
import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "../test/browser/webapp", outputDir: "../test-results", workers: 4, reporter: [["list"]], projects: [{ name: "chromium", use: { browserName: "chromium" } }] });
