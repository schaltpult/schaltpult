// Extracted from ./processGuard.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { leakGuard } from "./support/processGuard.js";
import { spawnAgent } from "../src/connection/spawn.js";

const ROOT = resolve(__dirname, "../..");

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolveTick) => setTimeout(resolveTick, 20));
  }
  assert.fail(message);
}

describe("process guard", () => {
  it("patches the spawn seam in this process", () => {
    assert.equal(leakGuard.patched, true);
    assert.equal(leakGuard.isActive(), true);
  });

  it("fires a caller-supplied onRetired exactly once", async () => {
    let retired = 0;
    const spawned = spawnAgent(
      { command: process.execPath, args: ["-e", "setTimeout(() => {}, 60000)"] },
      process.cwd(),
      { baseEnv: process.env, onRetired: () => { retired += 1; } },
    );
    try {
      await spawned.kill();
      await waitFor(() => retired === 1, `onRetired fired ${retired} times`);
      assert.equal(retired, 1);
    } finally {
      spawned.forceKill();
    }
  });
});
