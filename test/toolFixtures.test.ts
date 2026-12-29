// Focused tests for the shared tool-call/action fixtures.

import assert from "node:assert/strict";
import { KEEP, set } from "../src/protocol/normalized.js";
import {
  terminalFieldsFixture,
  terminalUpdateFixture,
  toolActionsPorts,
  toolCall,
  toolCallUpdate,
  toolItemFixture,
} from "./support/toolFixtures.js";

describe("support/toolFixtures", () => {
  it("builds raw tool_call and tool_call_update payloads with overridable defaults", () => {
    assert.deepEqual(toolCall(), {
      sessionUpdate: "tool_call", toolCallId: "t1", title: "T",
    });
    assert.equal(toolCall({ toolCallId: "t9" }).toolCallId, "t9");
    assert.deepEqual(toolCallUpdate({ status: "completed" }), {
      sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed",
    });
  });

  it("toolItemFixture fills a complete tool row and merges overrides", () => {
    const row = toolItemFixture({ title: "Edit", toolCallId: "c1" });
    assert.equal(row.type, "tool");
    assert.equal(row.id, "tool-1");
    assert.equal(row.title, "Edit");
    assert.equal(row.toolCallId, "c1");
    assert.equal(row.status, "done");
  });

  it("terminal fixtures default every field to keep and merge overrides", () => {
    const fields = terminalFieldsFixture({ output: set("x") });
    assert.equal(fields.command, KEEP);
    assert.equal(fields.capabilities, undefined);
    assert.deepEqual(fields.output, set("x"));
    assert.deepEqual(terminalUpdateFixture("term-1"), {
      kind: "terminal", terminalId: "term-1", fields: terminalFieldsFixture(),
    });
    const second = terminalUpdateFixture("term-2", { exitStatus: set({ exitCode: 0, signal: null }) }) as { terminalId?: string };
    assert.equal(second.terminalId, "term-2");
  });

  it("toolActionsPorts records adapter calls and honours an explicit undefined adapter", async () => {
    const t = toolActionsPorts();
    const item = toolItemFixture({
      rawInput: "in",
      diffs: [{
        path: "a.ts", oldText: "o", newText: "n",
        oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "",
      }],
    });
    assert.equal((await t.actions.copyRaw(item, "input")).status, "copied");
    assert.deepEqual(t.copies, ["in"]);
    assert.equal((await t.actions.reviewDiff(item, 0)).status, "opened");
    assert.equal(t.diffs.length, 1);
    const bare = toolActionsPorts({ copyText: undefined });
    assert.equal((await bare.actions.copyRaw(item, "input")).status, "no-adapter");
  });
});
