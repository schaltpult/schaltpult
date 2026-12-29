// 52 SUP-F8: the prompt-keyword contract of the v2 fake agent stays stable
// while scenario selection is an ordered table, so every documented keyword
// maps to its scenario and earlier rows keep precedence.
import assert from "node:assert/strict";
import { scenarioOf } from "./support/v2Agent.js";

describe("v2Agent scenario matching (SUP-F8)", () => {
  const documented: ReadonlyArray<[string, string]> = [
    ["please permission", "permission"],
    ["permission-command", "permission-command"],
    ["permission-none", "permission-none"],
    ['rule-request {"type":"command","command":"ls"}', 'rule-request {"type":"command","command":"ls"}'],
    ["tools", "tools"],
    ["toolchunks", "toolchunks"],
    ["plans", "plans"],
    ["diffs", "diffs"],
    ["two files", "diffs-two-files"],
    ["replace", "replace"],
    ["background", "background"],
    ["background-list", "background-list"],
    ["terminal", "terminal"],
    ["terminal-cancel", "terminal-cancel"],
    ["tool-cancel", "tool-cancel"],
    ["subagents", "subagents"],
    ["subagents-hold", "subagents-hold"],
    ["subagents-parent-cancel", "subagents-parent-cancel"],
    ["subagents-error", "subagents-error"],
    ["cancel-held", "cancel-held"],
    ["please hold", "cancel-held"],
    ["cancel", "cancel-inserted"],
    ["please stop", "cancel-inserted"],
    ["agent-work", "agent-work"],
    ["error-after", "error-after"],
    ["error-generic", "error-generic"],
    ["usage-limit", "usage-limit"],
    ["usage-limit-unknown", "usage-limit-unknown"],
    ["notice-update", "notice-update"],
    ["reject", "reject"],
    ["echo-before", "echo-before"],
    ["echo-after", "echo-after"],
    ["echo-chunks", "echo-chunks"],
    ["echo-rename-before", "echo-rename-before"],
    ["echo-rename-after", "echo-rename-after"],
    ["drop-response", "drop-response"],
    ["bad-response", "bad-response"],
    ["slow", "slow"],
    ["hello there", "echo-after"],
  ];

  it("maps every documented keyword to its scenario", () => {
    for (const [prompt, expected] of documented) {
      assert.equal(scenarioOf(prompt), expected, `prompt ${JSON.stringify(prompt)}`);
    }
  });

  it("is case-insensitive and keeps longer keywords ahead of their prefixes", () => {
    assert.equal(scenarioOf("PLEASE PERMISSION"), "permission");
    assert.equal(scenarioOf("permission-command now"), "permission-command");
    assert.equal(scenarioOf("terminal-cancel"), "terminal-cancel");
    assert.equal(scenarioOf("usage-limit-unknown"), "usage-limit-unknown");
    assert.equal(scenarioOf("subagents-error"), "subagents-error");
    assert.equal(scenarioOf("two files please"), "diffs-two-files");
    // rule-request keeps its JSON payload verbatim, even when it contains words.
    assert.equal(
      scenarioOf('rule-request {"toolCallId":"x","title":"cancel tools"}'),
      'rule-request {"toolCallId":"x","title":"cancel tools"}',
    );
  });
});
