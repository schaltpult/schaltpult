// Focused tests for the shared reducer-test fixtures.

import assert from "node:assert/strict";
import { set } from "../src/protocol/normalized.js";
import {
  agentTexts,
  FIXED_NOW,
  makeReducer,
  messageChunk,
  plansOf,
  text,
  textsOf,
  timelineItem,
  tool,
  toolsOf,
  v2Message,
} from "./support/reducerFixtures.js";

describe("support/reducerFixtures", () => {
  it("timelineItem builds a complete minimal row for every plain type", () => {
    for (const type of ["user", "agent", "thought", "tool", "plan", "crash", "stderr", "notice"] as const) {
      const item = timelineItem(type, "row-1");
      assert.equal(item.type, type);
      assert.equal(item.id, "row-1");
      assert.ok("text" in item ? typeof item.text === "string" : item.type === "tool" || item.type === "plan");
    }
    const toolRow = timelineItem("tool");
    assert.ok(toolRow.type === "tool" && toolRow.toolCallId === "t1" && toolRow.html === "");
  });

  it("builds keyed message chunks with and without a message id, and whole messages", () => {
    assert.deepEqual(messageChunk("agent", "hi", "m1"), {
      kind: "messageChunk", keyed: true, role: "agent", messageId: "m1", append: { type: "text", text: "hi" },
    });
    assert.deepEqual(messageChunk("user", "hi"), {
      kind: "messageChunk", keyed: true, role: "user", append: { type: "text", text: "hi" },
    });
    assert.deepEqual(v2Message("agent", "m2", set([text("whole")])), {
      kind: "message", role: "agent", messageId: "m2", content: { kind: "set", value: [{ type: "text", text: "whole" }] },
    });
  });

  it("makeReducer pins the clock and the projection helpers select rows by type", () => {
    const r = makeReducer({ chatId: "fixture-test" });
    r.apply(messageChunk("agent", "hello", "m1"));
    r.apply(v2Message("user", "u1", set([text("mine")])));
    r.apply(tool("t1", true, { title: set("Run") }));
    r.apply({ sessionUpdate: "plan", entries: [{ content: "a", status: "pending", priority: "high" }] });
    const snapshot = r.snapshot();
    assert.deepEqual(textsOf(snapshot, "agent"), ["hello"]);
    assert.deepEqual(textsOf(snapshot, "user"), ["mine"]);
    assert.deepEqual(agentTexts(snapshot), ["hello"]);
    assert.equal(toolsOf(snapshot).length, 1);
    assert.equal(toolsOf(snapshot)[0]!.title, "Run");
    assert.equal(plansOf(snapshot).length, 1);
    const thought = r.apply(messageChunk("thought", "hmm", "t1"));
    assert.ok(thought);
    const item = r.snapshot().find((row) => row.type === "thought") as { createdAt?: number } | undefined;
    assert.equal(item?.createdAt, FIXED_NOW);
  });
});
