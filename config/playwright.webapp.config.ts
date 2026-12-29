// Each spec owns its state: mkdtemp config/state dirs, `--port 0` servers
// (serverHarness), per-test browser contexts — so 4 workers are safe.
import { defineSuiteConfig } from "./playwrightBase";
// 1200px width sits below the chat sidebar's 1236px default-open cutoff, so
// most specs exercise the closed right column; chatSidebar.spec opts into wide.
export default defineSuiteConfig("webapp", {
  workers: 4,
  viewport: { width: 1200, height: 720 },
});
