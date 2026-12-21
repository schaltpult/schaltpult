// 56-11 (SUB-03, AM-09, T-56-32): the captured-body owner tuple is the whole
// capability check. Phase 56 adds the displayed child id, so a handle minted
// for one child's call id never resolves for the root item with the same call
// id (or another child's), and the reverse. Pure store: no filesystem, no
// network, no renderer.

import assert from "node:assert/strict";
import {
  createCapturedBodyStore,
  type CapturedBodyOwner,
} from "../src/host/capturedBodyStore.js";

const ROOT_OWNER: CapturedBodyOwner = {
  tabId: "tab-1",
  chatId: "chat-1",
  toolCallId: "call-1",
  side: { kind: "raw", field: "input" },
};

// The child id is the additive Phase 56 owner member; a type assertion keeps
// the RED run a genuine behavior failure rather than a compile error.
const CHILD_OWNER = {
  ...ROOT_OWNER,
  childId: "k-researcher",
} as CapturedBodyOwner;

const RAW_BODY = { kind: "raw" as const, text: "captured text" };

function store(): ReturnType<typeof createCapturedBodyStore> {
  let counter = 0;
  return createCapturedBodyStore({ randomId: () => `handle-${++counter}` });
}

describe("child captured-body owners (56-11, SUB-03)", () => {
  it("resolves a child-bound handle for the exact owner including the child id", () => {
    const captured = store();
    const handle = captured.mint(CHILD_OWNER, RAW_BODY);
    assert.deepEqual(captured.resolve(handle, CHILD_OWNER), { ok: true, body: RAW_BODY });
  });

  it("never resolves a child handle for the root with the same call id, and never the reverse", () => {
    const captured = store();
    const childHandle = captured.mint(CHILD_OWNER, RAW_BODY);
    const rootHandle = captured.mint(ROOT_OWNER, RAW_BODY);
    assert.deepEqual(captured.resolve(childHandle, ROOT_OWNER), { ok: false, reason: "stale" });
    assert.deepEqual(captured.resolve(rootHandle, CHILD_OWNER), { ok: false, reason: "stale" });
  });

  it("keeps two children named by different ids distinct for the same call id and side", () => {
    const captured = store();
    const other = { ...CHILD_OWNER, childId: "k-reader" };
    const first = captured.mint(CHILD_OWNER, RAW_BODY);
    assert.deepEqual(captured.resolve(first, other), { ok: false, reason: "stale" });
    const withoutChild = { ...ROOT_OWNER };
    assert.deepEqual(captured.resolve(first, withoutChild), { ok: false, reason: "stale" });
  });

  it("still compares tab, chat, call id and side exactly", () => {
    const captured = store();
    const handle = captured.mint({ ...CHILD_OWNER, side: { kind: "diff", diffIndex: 0 } }, {
      kind: "diff",
      oldText: "old",
      newText: "new",
    });
    for (const wrong of [
      { ...CHILD_OWNER, tabId: "tab-2", side: { kind: "diff" as const, diffIndex: 0 } },
      { ...CHILD_OWNER, chatId: "chat-2", side: { kind: "diff" as const, diffIndex: 0 } },
      { ...CHILD_OWNER, toolCallId: "call-2", side: { kind: "diff" as const, diffIndex: 0 } },
      { ...CHILD_OWNER, side: { kind: "diff" as const, diffIndex: 1 } },
      { ...CHILD_OWNER, side: { kind: "raw" as const, field: "input" as const } },
    ]) {
      assert.deepEqual(captured.resolve(handle, wrong), { ok: false, reason: "stale" });
    }
  });

  it("drops a child-bound handle with its connection like any other", () => {
    const captured = store();
    const handle = captured.mint(CHILD_OWNER, RAW_BODY);
    captured.dropConnection("tab-1");
    assert.deepEqual(captured.resolve(handle, CHILD_OWNER), { ok: false, reason: "stale" });
  });
});
