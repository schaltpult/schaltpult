// Focused tests for the shared in-process channel fixture: it owns its temp
// root, serves a real authorized channel, and removes everything on dispose or
// when setup throws after creating the root.

import assert from "node:assert/strict";
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { startInProcessChannel, type InProcessChannel } from "./support/inProcessChannel.js";
import { connectClient } from "./support/wsClient.js";
import { catalogEntry } from "./support/agentFixtures.js";

describe("support/inProcessChannel", () => {
  it("serves an authorized channel with project dirs under its root and removes the root on dispose", async () => {
    const fx = await startInProcessChannel({
      runtimeId: "support-channel",
      entries: [catalogEntry("support")],
      createHostDeps: () => { throw new Error("unused"); },
    });
    const client = await connectClient(fx.origin, fx.cookie);
    try {
      assert.equal(client.frames[0]?.type, "session/status");
      assert.equal(client.frames[0]?.status, "authorized");
      const runtime = await fx.selectProject("project-");
      assert.equal(runtime.canonicalDir.startsWith(fx.root), true, "the project dir lives under the fixture root");
      assert.equal((await stat(fx.stateDir)).isDirectory(), true);
    } finally {
      client.terminate();
    }
    await fx.dispose();
    await assert.rejects(stat(fx.root), { code: "ENOENT" });
    await fx.dispose();
  });

  it("removes its temp root when setup throws before returning", async () => {
    const runtimeId = `support-fail-${process.pid}-${Date.now()}`;
    const prefix = `acp-${runtimeId}-`;
    const matching = async (): Promise<string[]> =>
      (await readdir(tmpdir())).filter(entry => entry.startsWith(prefix));
    assert.deepEqual(await matching(), [], "no root exists before the call");
    let started: InProcessChannel | undefined;
    try {
      // A throwing option read after the root is created exercises the cleanup path.
      const options = {
        runtimeId,
        entries: [catalogEntry("support")],
        createHostDeps: () => { throw new Error("unused"); },
      };
      Object.defineProperty(options, "support", { get() { throw new Error("boom"); } });
      await assert.rejects(async () => {
        started = await startInProcessChannel(options);
      }, /boom/);
      assert.equal(started, undefined, "no fixture was returned");
    } finally {
      await started?.dispose();
    }
    assert.deepEqual(await matching(), [], "a failed setup leaves no root behind");
  });
});
