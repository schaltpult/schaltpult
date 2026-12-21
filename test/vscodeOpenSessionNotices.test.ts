// T-1: the VS Code adapters raise the shared saved-session refusal sentences
// through the panel notice path (stale gate refusal and unknown-agent refusal).
import assert from "node:assert/strict";
import { createSessionDiscoveryHarness } from "./support/sessionDiscoveryHarness.js";

async function activatedHarness(
  opts?: Parameters<typeof createSessionDiscoveryHarness>[0],
): Promise<ReturnType<typeof createSessionDiscoveryHarness>> {
  const h = createSessionDiscoveryHarness(opts);
  h.activate();
  return h;
}

describe("VS Code saved-session refusal notices (T-1)", () => {
  it("a stale open refused by the current-host gate raises agents.session-stale", async () => {
    const h = await activatedHarness({
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      await h.commands.get("schaltpult.openSession")!({
        agentName: h.agentName,
        cwd: "/other-folder",
        sessionId: "local-1",
      });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 0, "no open was attempted");
      assert.deepEqual(h.windowMessages, ["That session is no longer shown here."]);
    } finally {
      await h.deactivate();
    }
  });

  it("an unknown-agent refusal raises agents.open-unknown-agent", async () => {
    const h = await activatedHarness({
      localHistory: [{ agentName: "removed", sessionId: "local-1", title: "Removed agent row" }],
    });
    try {
      await h.chatInitialize("removed", {
        protocolVersion: 1,
        agentInfo: { name: "removed", version: "1.2.3" },
        capabilities: { loadSession: true, sessionList: true, sessionResume: false },
      });
      await h.commands.get("schaltpult.openSession")!({
        agentName: "removed",
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 0, "no open was attempted");
      assert.deepEqual(h.windowMessages, ["That agent is no longer configured."]);
    } finally {
      await h.deactivate();
    }
  });
});
