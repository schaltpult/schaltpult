// Extracted from ./agentProtocolSetting.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V4 P: the `protocol` setting is validated at every definition boundary and
// survives paths that cannot express it (edit forms, store saves).

import assert from "node:assert/strict";
import { mergeAgentDefinitionSource, preserveStoredProtocol } from "../src/server/agentDefinitionStoreSupport.js";

describe("agent protocol setting (V4)", () => {

  it("preserveStoredProtocol only fills a missing valid value", () => {
    assert.deepEqual(preserveStoredProtocol({ protocol: "v2" }, { command: "a" }), { command: "a", protocol: "v2" });
    assert.deepEqual(preserveStoredProtocol({ protocol: "v2" }, { command: "a", protocol: "v1" }), { command: "a", protocol: "v1" });
    assert.deepEqual(preserveStoredProtocol({ protocol: "junk" }, { command: "a" }), { command: "a" });
    assert.deepEqual(
      mergeAgentDefinitionSource({ command: "a", protocol: "v2", custom: 1 }, { command: "b", protocol: "v2" }),
      { command: "b", protocol: "v2", custom: 1 },
    );
  });
});
