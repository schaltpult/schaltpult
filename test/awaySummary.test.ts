// The summary since the last view.
import assert from "node:assert/strict";
import { awayParts, awaySummary, awayText, changesAwaySummary } from "../src/presentation/awaySummary.js";

const edit = (id: string, path: string, status = "done", more: Record<string, unknown> = {}) => ({
  type: "tool", id, toolCallId: id, title: "Edit", status,
  diffs: [{ path, oldText: "x\n", newText: "y\n" }], ...more,
});

describe("summary since the last view", () => {
  const example = [
    { id: "seen", type: "agent", text: "seen" },
    { id: "u1", type: "user", text: "go" },
    { id: "a1", type: "agent", text: "done" },
    { id: "f1", type: "tool", toolCallId: "f1", title: "Run", status: "failed", diffs: [{ path: "/w/failed.ts", oldText: "x\n", newText: "y\n" }] },
    { id: "u2", type: "user", text: "again" },
    { id: "a2", type: "agent", text: "done again" },
  ];

  it("words the example line and leaves out zero counts", () => {
    assert.equal(
      awayText(awaySummary(example, "u1", { questions: 1, permissions: 0 })),
      "Since you left: 2 turns finished, 1 tool failed, 1 question open",
    );
    assert.equal(
      awayText(awaySummary(example, "u1", { questions: 0, permissions: 1 })),
      "Since you left: 2 turns finished, 1 tool failed, 1 permission request open",
    );
    assert.equal(awayText(awaySummary(example, "a2", 0)), "Since you left: 1 turn finished");
  });

  it("counts open questions and permission requests as they are now", () => {
    const items = [
      { id: "u", type: "user", text: "q" },
      { id: "a", type: "agent", text: "done" },
    ];
    assert.equal(
      awayText(awaySummary(items, "a", { questions: 2, permissions: 1 })),
      "Since you left: 1 turn finished, 2 questions open, 1 permission request open",
    );
    // The earlier shape: a number counted questions only.
    assert.equal(awayText(awaySummary(items, "a", 1)), "Since you left: 1 turn finished, 1 question open");
  });

  it("does not count a turn that is still running", () => {
    assert.equal(
      awayText(awaySummary(example, "u1", { questions: 1 }, true)),
      "Since you left: 1 turn finished, 1 tool failed, 1 question open",
    );
    const ended = [
      { id: "a", type: "agent", text: "done", turnMs: 4_000 },
    ];
    assert.equal(awayText(awaySummary(ended, "a", {}, true)), "Since you left: 1 turn finished");
  });

  it("adds no file part for a tool with a reported diff", () => {
    const onlyDiff = awaySummary([edit("t1", "/w/same.ts")], "t1", 0)!;
    assert.equal("files" in onlyDiff, false);
    assert.deepEqual(awayParts(onlyDiff).map(part => part.kind), ["turns"], "a reported diff adds no file part");
    assert.equal(awayText(onlyDiff), "Since you left: 1 turn finished");

    const toolOnlyTurn = awaySummary([
      { id: "start", type: "user", text: "go" },
      edit("t2", "/w/first.ts"),
      edit("t3", "/w/second.ts"),
    ], "t2", 0)!;
    assert.equal(awayText(toolOnlyTurn), "Since you left: 1 turn finished", "tool rows make a turn active again");
  });

  it("counts failed tools", () => {
    const items = [
      { id: "start", type: "user", text: "go" },
      edit("t1", "/w/same.ts"),
      edit("t3", "/w/failed.ts", "failed"),
      { id: "t4", type: "tool", toolCallId: "t4", title: "Run", status: "failed" },
    ];
    const summary = awaySummary(items, "t1", 0)!;
    assert.equal(summary.failed, 2);
    assert.equal(awayText(summary), "Since you left: 1 turn finished, 2 tools failed");
  });

  it("stays the plain sentence when there is nothing to count or the row is gone", () => {
    assert.equal(awayText(awaySummary([{ id: "n", type: "notice" }], "n", 0)), "");
    assert.equal(awayText(awaySummary(example, "gone", 3)), "");
  });

  it("ignores streamed agent text and notices, but listens to tools, prompts and turn ends", () => {
    assert.equal(changesAwaySummary({ type: "agent", text: "more" }), false);
    assert.equal(changesAwaySummary({ type: "notice" }), false);
    assert.equal(changesAwaySummary({ type: "tool", status: "failed" }), true);
    assert.equal(changesAwaySummary({ type: "user", joined: true }), true);
    assert.equal(changesAwaySummary({ type: "agent", turnMs: 2_000 }), true);
    assert.equal(changesAwaySummary(undefined), true);
  });
});
