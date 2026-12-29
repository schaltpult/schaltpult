// The line of new text in the terminal client.
import assert from "node:assert/strict";
import { createUnreadLine } from "../src/tui/unreadLine.js";
import { appendFrame, snapshotFrame, submissionStateFrame, unseenFrame, viewFrame } from "./support/frames.js";

describe("terminal client: the line of new text", () => {
  const view = (chatId: string) => viewFrame(chatId);
  const snapshot = (firstUnseenItemId: string | null) => snapshotFrame("c", [], { rev: 1, firstUnseenItemId });
  const append = (id: string) => appendFrame("c", { id, type: "agent", text: "" }, { rev: 2 });

  it("stays when the server takes its mark away, until the chat is left or answered", () => {
    const line = createUnreadLine();
    line.onFrame(view("c"), false);
    line.onFrame(snapshot("r5"), false);
    line.onFrame(unseenFrame("c", null), false);
    assert.equal(line.row(), "r5");
    line.onFrame(submissionStateFrame("c", "accepted"), false);
    assert.equal(line.row(), undefined);
    line.onFrame(snapshot("r6"), false);
    line.onFrame(view("other"), false);
    assert.equal(line.row(), undefined);
  });

  it("goes when the user marks all as read, and comes back with the next absence", () => {
    const line = createUnreadLine();
    line.onFrame(view("c"), false);
    line.onFrame(snapshot("r5"), false);
    line.clear();
    assert.equal(line.row(), undefined);
    line.onFrame(append("r6"), true);
    assert.equal(line.row(), "r6");
  });

  it("marks the first row of each absence, not what the user sees arrive", () => {
    const line = createUnreadLine();
    line.onFrame(view("c"), false);
    line.onFrame(snapshot(null), false);
    line.onFrame(append("r2"), false);
    assert.equal(line.row(), undefined);
    line.onFrame(append("r3"), true);
    line.onFrame(append("r4"), true);
    assert.equal(line.row(), "r3");
    line.onFrame(append("r5"), false);
    assert.equal(line.row(), "r3");
    line.onFrame(append("r6"), true);
    assert.equal(line.row(), "r6");
  });
});
