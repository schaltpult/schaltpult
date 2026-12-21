// 19-02 (ASSOC-01/03/04, TREE-03/04): association lifecycle table tests over
// the PURE module — whole-field patch semantics, structural rejection matrix
// (state untouched on rejection), duplicate patching, retained identity, and
// the navigation-target projection.

import assert from "node:assert/strict";
import { adaptSubagentUpdate, type SubagentUpdateWire } from "../../src/protocol/subagentWire.js";
import {
  applyAssociation,
  bumpDiagnostic,
  commitRestoration,
  createTreeState,
  retireGeneration,
  type TreeState,
} from "../../src/subagents/associations.js";

function wire(childSessionId: string, fields: Record<string, unknown> = {}): SubagentUpdateWire {
  return { sessionUpdate: "subagent_update", sessionId: childSessionId, ...fields } as SubagentUpdateWire;
}

const ROOT = "root-s";
const CTX = { rootChatId: "chat-1", rootSessionId: ROOT, generation: 1 };

function announce(state: TreeState, child: string, parent: string, fields: Record<string, unknown> = {}) {
  return applyAssociation(state, adaptSubagentUpdate(wire(child, fields)), { ...CTX, enclosingSessionId: parent });
}

describe("subagents/associations (19-02)", () => {
  it("ASSOC-03 table: omitted preserves, null clears, concrete replaces — whole-field, never spread-merges", () => {
    let state = createTreeState();
    state = announce(state, "c1", ROOT, {
      title: "T1",
      description: "D1",
      capabilities: { cancel: {} },
      state: { state: "running" },
      _meta: { a: 1 },
    }).state;
    const first = state.children.get("c1")!;
    assert.equal(first.title, "T1");
    assert.deepEqual(first.capabilities, { cancel: {} });

    // omitted → preserved
    state = announce(state, "c1", ROOT).state;
    assert.equal(state.children.get("c1")!.title, "T1");
    assert.equal(state.children.get("c1")!.capabilities, first.capabilities);

    // concrete replaces whole (capabilities replaced, not merged)
    state = announce(state, "c1", ROOT, { capabilities: null }).state;
    assert.equal(state.children.get("c1")!.capabilities, undefined);
    state = announce(state, "c1", ROOT, { capabilities: { other: true }, _meta: { b: 2 } }).state;
    assert.deepEqual(state.children.get("c1")!.capabilities, { other: true });
    assert.deepEqual(state.children.get("c1")!.meta, { b: 2 }); // _meta whole replacement

    // null clears
    state = announce(state, "c1", ROOT, { title: null, description: null, _meta: null, state: null }).state;
    const cleared = state.children.get("c1")!;
    assert.equal(cleared.title, undefined);
    assert.equal(cleared.description, undefined);
    assert.equal(cleared.meta, undefined);
    assert.equal(cleared.stateView, undefined);

    // state whole-field replacement
    state = announce(state, "c1", ROOT, { state: { state: "idle", stopReason: "error" } }).state;
    assert.deepEqual(state.children.get("c1")!.stateView, { kind: "idle", stopReason: "error", usage: undefined });
  });

  it("ASSOC-04 matrix: self-parent, cycle, root-as-child and reparent are rejected with the tree untouched", () => {
    let state = createTreeState();
    state = announce(state, "a", ROOT).state;
    state = announce(state, "b", "a").state;
    const before = state;

    const selfParent = announce(state, "a", "a");
    assert.equal(selfParent.result.kind, "rejected");
    assert.equal(selfParent.result.kind === "rejected" && selfParent.result.reason, "self-parent");
    assert.equal(selfParent.state, before, "rejected op must not clone or mutate state");

    const rootAsChild = announce(state, ROOT, "a");
    assert.equal(rootAsChild.result.kind === "rejected" && rootAsChild.result.reason, "root-as-child");
    assert.equal(rootAsChild.state, before);

    const reparent = announce(state, "b", ROOT);
    assert.equal(reparent.result.kind === "rejected" && reparent.result.reason, "reparent");
    assert.equal(reparent.state, before);

    // cycle-creation attempt ("announce A under B, then B under A"): the
    // first hop is a reparent of an existing child — rejected before any
    // cycle could form; the iterative cycle walk is the defense-in-depth.
    const cycle = announce(state, "a", "b");
    assert.equal(cycle.result.kind === "rejected" && cycle.result.reason, "reparent");
    assert.equal(cycle.state, before);

    // unknown parent for a fresh child
    const unknown = announce(state, "z", "ghost");
    assert.equal(unknown.result.kind === "rejected" && unknown.result.reason, "unknown-parent");

    // tree byte-identical after every rejection
    assert.deepEqual([...state.children.keys()], ["a", "b"]);
    assert.equal(state.children.get("a")!.parentSessionId, ROOT);
    assert.equal(state.children.get("b")!.parentSessionId, "a");
  });

  it("ASSOC-01: duplicate announcement patches; distinct children get distinct childIds and lifetime numbers", () => {
    let state = createTreeState();
    const r1 = announce(state, "a", ROOT, { title: "one" });
    state = r1.state;
    assert.equal(r1.result.kind, "created");
    const first = (r1.result as { child: { childId: string; lifetime: number } }).child;
    assert.equal(first.childId, "c1");
    assert.equal(first.lifetime, 1);

    const r2 = announce(state, "a", ROOT, { title: "one-b" });
    assert.equal(r2.result.kind, "patched");
    assert.equal(r2.state.children.size, 1);
    assert.equal(r2.state.children.get("a")!.childId, "c1", "same childId on patch");
    assert.equal(r2.state.children.get("a")!.title, "one-b");

    const r3 = announce(state, "b", ROOT);
    state = r3.state;
    assert.equal((r3.result as { child: { childId: string; lifetime: number } }).child.childId, "c2");
    assert.equal(state.children.get("b")!.lifetime, 2);
  });

  it("TREE-04: chain-matching reannouncement after restore continues identity; fresh roots never merge; conflicting chains are protocol errors", () => {
    let state = createTreeState();
    state = announce(state, "a", ROOT, { title: "worker" }).state;
    const retired = retireGeneration(state, ROOT);
    assert.equal(retired.children.size, 0, "live table invalidated wholesale");
    assert.equal(retired.retained.length, 1);

    // restoring generation, same chain (a under the same root session):
    const cont = applyAssociation(
      retired,
      adaptSubagentUpdate(wire("a")),
      { rootChatId: CTX.rootChatId, rootSessionId: ROOT, generation: 2, restoring: true, enclosingSessionId: ROOT },
    );
    assert.equal(cont.result.kind, "retained-candidate");
    const child = (cont.result as { child: { childId: string; lifetime: number; restored?: string } }).child;
    assert.equal(child.childId, "c1", "retained identity continues (same childId)");
    assert.equal(child.lifetime, 1, "Subagent N lifetime survives reannouncement");
    assert.equal(child.restored, "pending");
    const committed = commitRestoration(cont.state);
    assert.equal(committed.children.get("a")!.restored, "committed");

    // coincident id on a fresh root (no restoring flag): a NEW identity, never a merge
    const fresh = announce(retired, "a", ROOT, { title: "other" });
    assert.equal(fresh.result.kind, "created");
    assert.equal(fresh.state.children.get("a")!.childId, "c2");
    assert.equal(fresh.state.children.get("a")!.title, "other");

    // conflicting ancestor chain under restoring → protocol error, tree unchanged
    let staged = retireGeneration(announce(createTreeState(), "a", ROOT).state, ROOT);
    staged = applyAssociation(
      staged,
      adaptSubagentUpdate(wire("x", {})),
      { rootChatId: CTX.rootChatId, rootSessionId: ROOT, generation: 3, restoring: true, enclosingSessionId: ROOT },
    ).state;
    const conflicting = applyAssociation(
      staged,
      adaptSubagentUpdate(wire("a")),
      { rootChatId: CTX.rootChatId, rootSessionId: ROOT, generation: 3, restoring: true, enclosingSessionId: "x" },
    );
    assert.equal(conflicting.result.kind, "rejected");
    assert.equal(conflicting.result.kind === "rejected" && conflicting.result.reason, "conflicting-ancestor-chain");
    assert.equal(conflicting.state, staged, "tree unchanged on conflicting chain");
  });

  it("diagnostics: count + lastMessage + kind, host-written messages only", () => {
    const state = createTreeState();
    bumpDiagnostic(state, "unannounced-traffic", "session/update for an unannounced session");
    bumpDiagnostic(state, "unannounced-traffic", "session/update for an unannounced session");
    const entry = state.diagnostics.get("unannounced-traffic")!;
    assert.equal(entry.count, 2);
    assert.equal(entry.lastMessage, "session/update for an unannounced session");
  });
});

// --- review-fix regression (19-REVIEW WR-01) -----------------------------------

describe("subagents/associations review-fix regressions", () => {
  it("WR-01: retireGeneration leaves the input state's retained list and diagnostics map untouched", () => {
    let state = createTreeState();
    state = announce(state, "a", ROOT).state;
    bumpDiagnostic(state, "unannounced-traffic", "seed");
    const retainedBefore = state.retained.length;
    const retired = retireGeneration(state, ROOT);
    assert.equal(state.retained.length, retainedBefore, "input retained array is not mutated");
    assert.equal(state.children.size, 1, "input live table is not mutated");
    assert.equal(retired.retained.length, 1, "derived state carries the retained candidate");
    // Diagnostics are per-state copies, not shared references.
    bumpDiagnostic(retired, "unannounced-traffic", "after");
    assert.notEqual(state.diagnostics.get("unannounced-traffic")!.lastMessage, "after");
  });
});
