// BH-9: host decoration of child-scope tool items/append ops with the
// receipt-time cwd, using the same fallback order as locateToolLocation:
// receipt context, then the child's effective dir, then the root cwd.

import assert from "node:assert/strict";
import {
  childToolReceiptCwd,
  decorateChildAppendOp,
  decorateChildSnapshotItems,
  type ChildReceiptDirs,
} from "../src/presentation/childToolReceipt.js";

function nodeOf(
  receipts: Record<string, { cwd?: string }>,
  effective: { cwd?: string },
): ChildReceiptDirs {
  return {
    receiptContext: id => receipts[id],
    effectiveDirs: () => effective,
  };
}

const tool = (id: string, toolCallId: string, extra: Record<string, unknown> = {}) =>
  ({ type: "tool", id, toolCallId, ...extra });

describe("child tool receipt cwd decoration (BH-9)", () => {
  it("decorates snapshot tool items from their own receipt, then effective dir, then root", () => {
    const node = nodeOf({ early: { cwd: "/ws/a" } }, { cwd: "/ws/b" });
    const items = [
      tool("i1", "early"),
      tool("i2", "no-receipt"),
      { type: "agent", id: "a1", text: "text" },
      { type: "tool", id: "i3" },
    ];
    const decorated = decorateChildSnapshotItems(items, node, "/ws/root");
    assert.deepEqual(decorated, [
      tool("i1", "early", { receiptCwd: "/ws/a" }),
      tool("i2", "no-receipt", { receiptCwd: "/ws/b" }),
      { type: "agent", id: "a1", text: "text" },
      { type: "tool", id: "i3" },
    ]);
    assert.equal("receiptCwd" in items[0]!, false, "source items are never mutated");
    assert.equal(decorated[2], items[2], "non-tool items pass through");

    const fallbackRoot = decorateChildSnapshotItems([tool("i4", "none")], nodeOf({}, {}), "/ws/root");
    assert.deepEqual(fallbackRoot, [tool("i4", "none", { receiptCwd: "/ws/root" })]);
  });

  it("ignores unusable cwds and leaves the field absent when nothing valid is in scope", () => {
    const node = nodeOf({ bad: { cwd: "x".repeat(4097) } }, { cwd: "" });
    assert.equal(childToolReceiptCwd(node, "bad", "/ws/root"), "/ws/root");
    assert.equal(childToolReceiptCwd(node, "bad", ""), undefined);
    assert.deepEqual(
      decorateChildSnapshotItems([tool("i1", "bad")], node, ""),
      [tool("i1", "bad")],
      "an absent cwd leaves the item without a receiptCwd field",
    );
  });

  it("decorates an append tool op from the receipt context without touching patches", () => {
    const node = nodeOf({ call: { cwd: "/ws/receipt" } }, { cwd: "/ws/effective" });
    const append = { kind: "append", item: tool("i1", "call") };
    const decorated = decorateChildAppendOp(append, node, "/ws/root");
    assert.equal(JSON.stringify(decorated), JSON.stringify({
      kind: "append",
      item: tool("i1", "call", { receiptCwd: "/ws/receipt" }),
    }));
    assert.equal("receiptCwd" in append.item, false, "the source op is not mutated");

    const patch = { kind: "patch", id: "i1", patch: { status: "done" } };
    assert.equal(decorateChildAppendOp(patch, node, "/ws/root"), patch);
    const agentAppend = { kind: "append", item: { type: "agent", id: "a1" } };
    assert.equal(decorateChildAppendOp(agentAppend, node, "/ws/root"), agentAppend);
  });

  it("decorates a whole-row tool patch with its receipt cwd", () => {
    const node = nodeOf({ call: { cwd: "/ws/receipt" } }, { cwd: "/ws/effective" });
    const patch = { kind: "patch", id: "i1", patch: tool("i1", "call") };
    const decorated = decorateChildAppendOp(patch, node, "/ws/root");
    assert.equal(JSON.stringify(decorated), JSON.stringify({
      kind: "patch",
      id: "i1",
      patch: tool("i1", "call", { receiptCwd: "/ws/receipt" }),
    }));
    assert.equal("receiptCwd" in patch.patch, false, "the source patch is not mutated");
    const agentPatch = { kind: "patch", id: "a1", patch: { type: "agent", id: "a1" } };
    assert.equal(decorateChildAppendOp(agentPatch, node, "/ws/root"), agentPatch);
  });
});
