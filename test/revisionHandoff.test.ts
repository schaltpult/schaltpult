// Q-7: the pure core of the webapp's root/child revision handoff. No DOM, no
// transport: `accept` returns forward, drop or a resync request the caller posts.
import assert from "node:assert/strict";
import { createChildFrameClassifier } from "../src/webapp/childFrames.js";
import { createRevisionHandoff } from "../src/webapp/features/revisionHandoff.js";
import { createRevisionTracker } from "../src/webapp/resumeInstall.js";

const root = { chatId: "r1", childId: undefined };
const child = { chatId: "r1", childId: "c1" };
const frame = (t: string, rev: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t, chatId: "r1", rev, ...over,
});

function make() {
  return createRevisionHandoff({ revisions: createRevisionTracker(), childFrames: createChildFrameClassifier() });
}

describe("revision handoff core", () => {
  it("a root base installs and the next op forwards; a duplicate drops", () => {
    const handoff = make();
    assert.equal(handoff.accept(frame("snapshot", 3), root).kind, "forward");
    assert.equal(handoff.accept(frame("op", 4), root).kind, "forward");
    assert.equal(handoff.accept(frame("op", 4), root).kind, "drop");
    assert.equal(handoff.accept(frame("op", 2), root).kind, "drop");
  });

  it("a root gap asks for one resync, then drops until a base re-installs", () => {
    const handoff = make();
    handoff.accept(frame("snapshot", 1), root);
    const gap = handoff.accept(frame("op", 5), root);
    assert.deepEqual(gap, { kind: "resync", request: { command: "chat/resync", chatId: "r1" } });
    assert.equal(handoff.accept(frame("op", 6), root).kind, "drop");
    assert.equal(handoff.accept(frame("snapshot", 6), root).kind, "forward");
    assert.equal(handoff.accept(frame("op", 7), root).kind, "forward");
    assert.equal(handoff.accept(frame("op", 9), root).kind, "resync");
  });

  it("an op before any base is a gap; a frame for another chat passes untouched", () => {
    const handoff = make();
    assert.equal(handoff.accept(frame("op", 1), root).kind, "resync");
    assert.equal(handoff.accept(frame("op", 99, { chatId: "other" }), root).kind, "forward");
    assert.equal(handoff.accept({ t: "unseen", chatId: "r1" }, root).kind, "forward");
  });

  it("child frames keep their own revision space and ask for the same child", () => {
    const handoff = make();
    assert.equal(handoff.accept(frame("snapshot", 1, { childId: "c1" }), child).kind, "forward");
    assert.equal(handoff.accept(frame("op", 2, { childId: "c1" }), child).kind, "forward");
    assert.equal(handoff.accept(frame("op", 2, { childId: "c1" }), child).kind, "drop");
    assert.deepEqual(
      handoff.accept(frame("op", 5, { childId: "c1" }), child),
      { kind: "resync", request: { command: "child/select", chatId: "r1", childId: "c1" } },
    );
    assert.equal(handoff.accept(frame("op", 6, { childId: "c1" }), child).kind, "drop");
    // A foreign child, or any child while the root is displayed, never forwards.
    assert.equal(handoff.accept(frame("snapshot", 1, { childId: "c2" }), child).kind, "drop");
    assert.equal(handoff.accept(frame("snapshot", 1, { childId: "c1" }), root).kind, "drop");
    // The root space is untouched by the child frames.
    assert.equal(handoff.accept(frame("snapshot", 1), root).kind, "forward");
    // A re-install lets the child ask again.
    handoff.accept(frame("snapshot", 7, { childId: "c1" }), child);
    assert.equal(handoff.accept(frame("op", 10, { childId: "c1" }), child).kind, "resync");
  });
});
