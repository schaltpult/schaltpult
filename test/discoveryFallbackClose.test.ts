// V8: closing a history branch while `auto` retires its v2 probe must not
// spawn the v1 fallback process, which nothing would own.

import assert from "node:assert/strict";
import { ProtocolVersionMismatchError } from "../src/connection/connection.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { discoveryTarget, fakeDiscoveryListingFixture } from "./support/discoveryListingFixture.js";

describe("discovery fallback ownership (V8)", () => {
  it("does not spawn the v1 fallback for a branch closed during the probe", async () => {
    let spawns = 0;
    let kills = 0;
    let close: () => void = () => {};
    const f = fakeDiscoveryListingFixture({
      spawnAgent: () => {
        spawns += 1;
        return fakeSpawned({ onKill: () => { kills += 1; close(); } });
      },
      connect: () => ({ peer: {}, close: () => {} }) as unknown as { peer: never; close(): void },
      initialize: async () => { throw new ProtocolVersionMismatchError(1); },
      isAuthIntent: () => false,
    });
    close = () => f.listing.closeBranch("agent", "/w");
    try {
      const outcome = await f.listing.expand(
        discoveryTarget("agent", { cwd: "/w" }),
        { command: "agent", args: [], protocol: "auto" } as unknown as Parameters<typeof f.listing.expand>[1],
      );
      assert.equal(outcome.status, "cancelled");
      assert.equal(spawns, 1);
      assert.equal(kills, 1);
      assert.deepEqual(
        f.terminalLines("agent").filter((entry) => entry.level !== "debug"),
        [],
        "a cancelled listing writes no terminal error or auth line",
      );
    } finally {
      await f.dispose();
    }
  });
});
