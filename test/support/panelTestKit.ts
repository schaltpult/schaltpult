// Tracked host-panel loader: every harness it creates is cleaned up together
// (chats disposed, panel listeners dropped) by one afterEach.
import { loadHostPanel, type HostHarness } from "./panelHostHarness.js";

export type TrackedHostPanel = {
  harnesses: HostHarness[];
  load: typeof loadHostPanel;
  dispose(): Promise<void>;
};

export function trackedHostPanel(): TrackedHostPanel {
  const harnesses: HostHarness[] = [];
  const load: typeof loadHostPanel = (...args) => {
    const h = loadHostPanel(...args);
    harnesses.push(h);
    return h;
  };
  return {
    harnesses,
    load,
    async dispose() {
      const pending = harnesses.splice(0);
      await Promise.all(pending.map(async (h) => {
        await Promise.all(h.registry.all().map((entry) => entry.chat.dispose()));
        h.dispose();
      }));
    },
  };
}
