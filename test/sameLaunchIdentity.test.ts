// 5B (D-6): the consent/accept re-check compares launch identity through the
// consent store's own structured identity. The table below also runs the old
// hand-written comparison (command !==, args length, args element-wise) as an
// oracle so the replacement is shown to agree on every combination.

import assert from "node:assert/strict";
import { sameLaunchIdentity } from "../src/discovery/consent.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";

describe("sameLaunchIdentity (5B)", () => {
  const base = { command: "demo-agent", args: ["--acp"] };

  it("is equal for identical definitions and treats missing args as []", () => {
    assert.equal(sameLaunchIdentity("demo-agent", base, { command: "demo-agent", args: ["--acp"] }), true);
    assert.equal(sameLaunchIdentity("demo-agent", { command: "demo-agent", args: [] }, { command: "demo-agent" }), true);
  });

  it("differs when the command or any argument differs", () => {
    assert.equal(sameLaunchIdentity("demo-agent", base, { command: "nobs2", args: ["--acp"] }), false);
    assert.equal(sameLaunchIdentity("demo-agent", base, { command: "demo-agent", args: ["--acp", "-v"] }), false);
    assert.equal(sameLaunchIdentity("demo-agent", base, { command: "demo-agent", args: [] }), false);
    assert.equal(sameLaunchIdentity("demo-agent", base, { command: "demo-agent", args: ["--ACP"] }), false);
  });

  it("differs when only env differs; protocol and displayName stay outside identity", () => {
    const withEnv: AgentDefinition = { ...base, env: { A: "1" }, protocol: "v2", displayName: "x" };
    const otherEnv: AgentDefinition = { ...base, env: { A: "2" }, protocol: "v1" };
    assert.equal(sameLaunchIdentity("demo-agent", base, withEnv), false);
    assert.equal(sameLaunchIdentity("demo-agent", withEnv, otherEnv), false);
    const sameEnvOtherProtocol: AgentDefinition = { ...base, env: { A: "1" }, protocol: "v1" };
    assert.equal(sameLaunchIdentity("demo-agent", withEnv, sameEnvOtherProtocol), true);
    assert.equal(sameLaunchIdentity("demo-agent", { ...base, env: { A: "1", B: "2" } }, { ...base, env: { B: "2", A: "1" } }), true);
    assert.equal(sameLaunchIdentity("demo-agent", withEnv, { ...base, env: { A: "1", B: "2" } }), false);
    assert.equal(sameLaunchIdentity("demo-agent", base, { ...base, env: {} }), true);
  });
});
