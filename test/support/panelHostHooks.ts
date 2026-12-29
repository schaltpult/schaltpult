// Mocha root hooks for automatic host-panel teardown. Loaded through `require`
// in config/mochaBase.cjs: support modules stay cached across parallel worker
// files, so the hook must be exported as mochaHooks rather than registered at
// module load.
import { disposeTrackedHosts, enableTrackedHosts } from "./panelHostLifecycle.js";

enableTrackedHosts();

export const mochaHooks = {
  async afterEach(): Promise<void> {
    await disposeTrackedHosts();
  },
};
