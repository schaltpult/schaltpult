// V8: closing a history branch while `auto` retires its v2 probe must not
// spawn the v1 fallback process, which nothing would own.

import assert from "node:assert/strict";
import { ProtocolVersionMismatchError } from "../src/connection/connection.js";
import { createDiscoveryListing, type DiscoveryDeps } from "../src/discovery/discoveryListing.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createRecordingLog } from "./support/recordingLog.js";

describe("discovery fallback ownership (V8)", () => {
  it("does not spawn the v1 fallback for a branch closed during the probe", async () => {
    const recorded = createRecordingLog();
    let spawns = 0;
    let kills = 0;
    let close: () => void = () => {};
    const listing = createDiscoveryListing({
      spawnAgent: () => {
        spawns += 1;
        return {
          child: {},
          exited: new Promise(() => {}),
          onStderrLine: () => {},
          onCrash: () => {},
          kill: async () => { kills += 1; close(); },
        } as unknown as SpawnedAgent;
      },
      connect: () => ({ peer: {}, close: () => {} }) as unknown as ReturnType<DiscoveryDeps["connect"]>,
      initialize: async () => { throw new ProtocolVersionMismatchError(1); },
      isTrusted: () => true,
      hasConsent: () => true,
      isAuthIntent: () => false,
      log: recorded.log,
      onEvent: () => {},
    });
    close = () => listing.closeBranch("agent", "/w");
    const outcome = await listing.expand(
      { agentName: "agent", cwd: "/w" } as Parameters<typeof listing.expand>[0],
      { command: "agent", args: [], protocol: "auto" } as unknown as AgentDefinition,
    );
    assert.equal(outcome.status, "cancelled");
    assert.equal(spawns, 1);
    assert.equal(kills, 1);
    assert.deepEqual(
      recorded.entries.filter((entry) => entry.level !== "debug" && entry.line.includes("discoveryListing[agent]")),
      [],
      "a cancelled listing writes no terminal error or auth line",
    );
    await listing.dispose();
  });
});
