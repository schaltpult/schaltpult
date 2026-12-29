// S09-F17: the per-generation ended-tool memory is bounded, so a long
// generation cannot grow it with every finished tool call.

import assert from "node:assert/strict";
import { createTurnLog } from "../src/chat/chatDebug.js";
import { v1Update } from "./support/v1Updates.js";
import { createRecordingLog } from "./support/recordingLog.js";

const ident = { chatId: "c", generation: 1 };

describe("turn log ended-tool bound (S09-F17)", () => {
  it("evicts the oldest ended tool keys once the bound is exceeded", () => {
    const rec = createRecordingLog();
    let clock = 0;
    const turn = createTurnLog({ log: rec.log, now: () => clock++ });
    const lines = (): string[] => rec.lines().map((line) => line.replace(/^.*chatAggregate: /, ""));
    const tool = (toolCallId: string, over: Record<string, unknown> = {}) =>
      v1Update({ sessionUpdate: "tool_call_update", toolCallId, ...over });
    turn.start();
    // 1024 is the bound; 1200 cycles leave the first 176 keys evicted.
    for (let i = 0; i < 1200; i += 1) {
      const id = `t${i}`;
      turn.observe(ident, "s", false, tool(id, { sessionUpdate: "tool_call", kind: "read", status: "pending" }));
      turn.observe(ident, "s", false, tool(id, { status: "completed" }));
    }
    const baseline = lines().length;
    // The newest ended key is still remembered: its late patch is not a new call.
    turn.observe(ident, "s", false, tool("t1199", { status: "completed" }));
    assert.equal(lines().length, baseline, "a recent ended tool ignores a late patch");
    // The oldest key was evicted: its late patch is treated as a new tool call.
    turn.observe(ident, "s", false, tool("t0", { kind: "read", status: "completed" }));
    const added = lines().slice(baseline);
    assert.ok(added.some((line) => line.includes("tool call started (toolCallId=t0")), added.join("\n"));
    turn.end(ident, "end_turn");
  });

  it("still forgets ended tools on a generation change", () => {
    const rec = createRecordingLog();
    let clock = 0;
    const turn = createTurnLog({ log: rec.log, now: () => clock++ });
    const lines = (): string[] => rec.lines().map((line) => line.replace(/^.*chatAggregate: /, ""));
    const tool = (status: string) =>
      v1Update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status });
    turn.start();
    turn.observe(ident, "s", false, v1Update({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "read", status: "pending" }));
    turn.observe(ident, "s", false, tool("completed"));
    const baseline = lines().length;
    turn.observe({ chatId: "c", generation: 2 }, "s", false, v1Update({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "read", status: "pending" }));
    assert.equal(lines().length, baseline + 1, "new generation starts a fresh tool");
    turn.end({ chatId: "c", generation: 2 }, "end_turn");
  });
});
