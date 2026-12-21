// 56-04 (SUB-04, D-10): the browser's child-scoped revision handoff. Pure
// arithmetic — no DOM, storage, transport or timer — so the suite is P.
//
// A child snapshot installs the base in the child's own revision space; a
// child op applies only the next revision; a duplicate is dropped and a gap
// asks the caller for one silent re-presentation until a new snapshot arrives.
// Root frames pass through untouched, and a foreign child never touches the
// displayed child's base.
import assert from "node:assert/strict";
import { childKey, classifyChildFrame, createChildFrameClassifier } from "../src/webapp/childFrames.js";

const displayed = { chatId: "root-1", childId: "c1" };

const snapshot = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t: "snapshot",
  chatId: "root-1",
  childId: "c1",
  rev: 1,
  ...over,
});

const op = (rev: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t: "op",
  chatId: "root-1",
  childId: "c1",
  rev,
  op: { kind: "append" },
  ...over,
});

describe("webapp child frame classifier (56-04)", () => {
  it("installs a child snapshot base and applies only the next revision", () => {
    const frames = createChildFrameClassifier();
    assert.equal(classifyChildFrame(frames, displayed, snapshot()), "forward");
    assert.equal(classifyChildFrame(frames, displayed, op(2)), "forward");
    assert.equal(classifyChildFrame(frames, displayed, op(3)), "forward");
  });

  it("drops a duplicate or older op without moving the base", () => {
    const frames = createChildFrameClassifier();
    classifyChildFrame(frames, displayed, snapshot({ rev: 4 }));
    assert.equal(classifyChildFrame(frames, displayed, op(4)), "drop");
    assert.equal(classifyChildFrame(frames, displayed, op(3)), "drop");
    assert.equal(classifyChildFrame(frames, displayed, op(5)), "forward", "the duplicate never moved the base");
  });

  it("reports a skipped revision as gap exactly once until a new snapshot arrives", () => {
    const frames = createChildFrameClassifier();
    classifyChildFrame(frames, displayed, snapshot({ rev: 1 }));
    assert.equal(classifyChildFrame(frames, displayed, op(3)), "gap");
    assert.equal(classifyChildFrame(frames, displayed, op(4)), "drop", "one gap per gap, never a frame storm");
    assert.equal(classifyChildFrame(frames, displayed, snapshot({ rev: 4 })), "forward");
    assert.equal(classifyChildFrame(frames, displayed, op(5)), "forward", "the new snapshot restores the handoff");
  });

  it("drops a frame for another child and never touches the displayed child's base", () => {
    const frames = createChildFrameClassifier();
    classifyChildFrame(frames, displayed, snapshot({ rev: 1 }));
    assert.equal(classifyChildFrame(frames, displayed, snapshot({ childId: "c2", rev: 9 })), "drop");
    assert.equal(classifyChildFrame(frames, displayed, op(2, { childId: "c2" })), "drop");
    assert.equal(classifyChildFrame(frames, displayed, op(2)), "forward", "the foreign child moved nothing");
  });

  it("drops a frame for another chat id", () => {
    const frames = createChildFrameClassifier();
    classifyChildFrame(frames, displayed, snapshot({ rev: 1 }));
    assert.equal(classifyChildFrame(frames, displayed, op(2, { chatId: "root-2" })), "drop");
    assert.equal(classifyChildFrame(frames, displayed, op(2)), "forward");
  });

  it("drops any child frame when no child is displayed", () => {
    const frames = createChildFrameClassifier();
    assert.equal(classifyChildFrame(frames, undefined, snapshot()), "drop");
    assert.equal(classifyChildFrame(frames, undefined, op(2)), "drop");
  });

  it("passes a root snapshot or op through untouched", () => {
    const frames = createChildFrameClassifier();
    classifyChildFrame(frames, displayed, snapshot({ rev: 1 }));
    assert.equal(classifyChildFrame(frames, displayed, { t: "snapshot", chatId: "root-1", rev: 7 }), "root");
    assert.equal(classifyChildFrame(frames, displayed, { t: "op", chatId: "root-1", rev: 8, op: {} }), "root");
    assert.equal(classifyChildFrame(frames, displayed, op(2)), "forward", "root frames never touch a child base");
  });

  it("keeps independent bases for two children with the same revision values", () => {
    const frames = createChildFrameClassifier();
    const first = { chatId: "root-1", childId: "c1" };
    const second = { chatId: "root-1", childId: "c2" };
    classifyChildFrame(frames, first, snapshot({ childId: "c1", rev: 5 }));
    classifyChildFrame(frames, second, snapshot({ childId: "c2", rev: 2 }));
    assert.equal(classifyChildFrame(frames, first, op(6, { childId: "c1" })), "forward");
    assert.equal(classifyChildFrame(frames, second, op(3, { childId: "c2" })), "forward");
    assert.equal(classifyChildFrame(frames, first, op(3, { childId: "c1" })), "drop", "c2's rev never advanced c1");
  });

  it("forgets a child's base so the next op asks for a re-presentation", () => {
    const frames = createChildFrameClassifier();
    classifyChildFrame(frames, displayed, snapshot({ rev: 1 }));
    frames.forget(displayed);
    assert.equal(classifyChildFrame(frames, displayed, op(2)), "gap");
  });

  it("keys a child by both chat and child id", () => {
    assert.equal(childKey("root-1", "c1"), childKey("root-1", "c1"));
    assert.notEqual(childKey("root-1", "c1"), childKey("root-2", "c1"));
    assert.notEqual(childKey("root-1", "c1"), childKey("root-1", "c2"));
  });
});
