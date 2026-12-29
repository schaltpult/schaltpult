// 47 (NAV-01): many roots per project. The project runtime holds one in-flight
// launch guard per agent — a same-agent double click never spawns twice, while a
// second root may start a different agent concurrently. The old one-live-chat
// contract (40-A1) is replaced deliberately; stop/shutdown are untouched.

import assert from "node:assert/strict";
import { newProjectRuntimes } from "./support/projectRuntimeFixture.js";

describe("project launch guard", () => {

  it("admits two different agents concurrently in one project", async () => {
    const fx = await newProjectRuntimes();
    try {
      const runtime = await fx.selectRuntime("acp-project-launch-agents-");

      assert.equal(runtime.beginLaunch("agent-a"), true, "root A starts launching");
      assert.equal(runtime.beginLaunch("agent-b"), true, "root B may start while root A launches");
      // A second click on the still-in-flight root A is still refused.
      assert.equal(runtime.beginLaunch("agent-a"), false);
      runtime.endLaunch("agent-a");
      runtime.endLaunch("agent-b");
      assert.equal(runtime.beginLaunch("agent-a"), true, "both guards settled");
      assert.equal(runtime.beginLaunch("agent-b"), true);
      runtime.endLaunch("agent-a");
      runtime.endLaunch("agent-b");
    } finally {
      await fx.dispose();
    }
  });

  it("keeps the guard per project", async () => {
    const fx = await newProjectRuntimes();
    try {
      const first = await fx.selectRuntime("acp-project-launch-a-");
      const second = await fx.selectRuntime("acp-project-launch-b-");

      assert.equal(first.beginLaunch("agent-a"), true);
      assert.equal(second.beginLaunch("agent-a"), true, "another project is unaffected");
      first.endLaunch("agent-a");
      second.endLaunch("agent-a");
    } finally {
      await fx.dispose();
    }
  });
});
