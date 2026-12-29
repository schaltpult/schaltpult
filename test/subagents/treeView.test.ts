// 21-01 (Wave-0 suite per 21-VALIDATION.md): the subagent tree view — the
// pure work-state label vocabulary, the deterministic per-parent tree
// projection, the read-only subagentTree() aggregate seam, and the
// onSubagentsChange notification seam (RESEARCH Q8). Production path via
// sessionTreeHarness; pure rows in workState.test.ts table style.

import assert from "node:assert/strict";
import { workStateLabel } from "../../src/subagents/workStateLabels.js";
import { withCancelPending, type WorkStateView } from "../../src/subagents/workState.js";
import { makeTreeFixture, rowsOf, waitFor, type TreeFixture } from "../support/sessionTreeHarness.js";
import { CHILD_CHANGE_DEBOUNCE_MS, createChildChangeNotifier } from "../../src/subagents/childChangeNotifier.js";
import { createManualClock, manualWakeAfter } from "../support/manualClock.js";

// --- 21-01 Task 2: work-state label vocabulary (UI-SPEC Copywriting) -------

const RUNNING: WorkStateView = { kind: "running" };
const NEEDS_INPUT: WorkStateView = { kind: "requires_action" };
const UNCONFIRMED: WorkStateView = { kind: "unconfirmed" };
const UNKNOWN: WorkStateView = { kind: "unknown" };
const UNRECOGNIZED: WorkStateView = { kind: "unrecognized", raw: { kind: "state", tag: "mystery", payload: {} } };
const idle = (stopReason: string | null | undefined, outcome: "normal" | "error" | "unrecognized"): WorkStateView =>
  stopReason === undefined
    ? { kind: "idle", stopReason: undefined, outcome }
    : { kind: "idle", stopReason, outcome, ...(outcome === "unrecognized" ? { rawStopReason: stopReason } : {}) };

describe("subagents/treeView — work-state label vocabulary (OVER-01)", () => {

  it("each state carries a stable tag and no error flag except an idle error outcome", () => {
    assert.deepEqual(workStateLabel(RUNNING), { label: "Running", error: false, tag: "running" });
    assert.deepEqual(workStateLabel(NEEDS_INPUT), { label: "Needs input", error: false, tag: "needs-input" });
    assert.deepEqual(workStateLabel(idle("error", "error")), { label: "Idle · error", error: true, tag: "idle" });
    assert.deepEqual(workStateLabel(UNCONFIRMED), { label: "Unconfirmed", error: false, tag: "unconfirmed" });
    assert.deepEqual(workStateLabel(UNKNOWN), { label: "Unknown", error: false, tag: "unknown" });
    assert.deepEqual(workStateLabel(UNRECOGNIZED), { label: "Unrecognized", error: false, tag: "unrecognized" });
  });

  it("cancelPending overlays \"Cancelling…\" first for EVERY stored state and never mutates the stored view (SUB-08)", () => {
    const stored: WorkStateView[] = [RUNNING, NEEDS_INPUT, UNCONFIRMED, UNKNOWN, UNRECOGNIZED, idle("error", "error")];
    for (const view of stored) {
      const snapshot = structuredClone(view);
      const labeled = workStateLabel(withCancelPending(view, true));
      assert.deepEqual(labeled, { label: "Cancelling…", error: false, tag: "cancelling" });
      assert.deepEqual(view, snapshot, "the stored WorkStateView object is not mutated");
    }
  });

  it("idle outcome text maps every KNOWN_STOP_REASONS member; unknown reasons stay raw and bounded (D-WORK-02, E6)", () => {
    assert.equal(workStateLabel(idle("end_turn", "normal")).label, "Idle · finished");
    assert.equal(workStateLabel(idle("error", "error")).label, "Idle · error");
    assert.equal(workStateLabel(idle("cancelled", "normal")).label, "Idle · cancelled");
    assert.equal(workStateLabel(idle("refusal", "normal")).label, "Idle · refused");
    assert.equal(workStateLabel(idle("max_tokens", "normal")).label, "Idle · max tokens");
    assert.equal(workStateLabel(idle("max_turn_requests", "normal")).label, "Idle · turn limit reached");
    assert.equal(workStateLabel(idle(null, "normal")).label, "Idle · finished");
    // Unrecognized: the raw stop reason renders verbatim — never success, never failure.
    assert.equal(workStateLabel(idle("quantum-flux", "unrecognized")).label, "Idle · quantum-flux");
    assert.equal(workStateLabel(idle("quantum-flux", "unrecognized")).error, false);
    const long = "x".repeat(200);
    assert.equal(workStateLabel(idle(long, "unrecognized")).label.length, "Idle · ".length + 60, "bounded");
  });
});

// --- 21-01 Task 1/3: production-path aggregate seams ------------------------

async function treeFixture(chatId: string, extraDeps: Parameters<typeof makeTreeFixture>[2] = {}): Promise<TreeFixture> {
  const f = makeTreeFixture(undefined, chatId, extraDeps);
  await f.chat.start();
  await f.chat.prompt("root turn"); // settles idle — root session id is "s1"
  return f;
}

const totalRows = (f: TreeFixture): number =>
  f.chat.subagentTree().groups.reduce((n, g) => n + g.rows.length, 0);

describe("subagents/treeView — subagentTree() rows over a 3-level tree (OVER-01)", () => {
  it("joins node + record into ordered rows with depth, ancestor titles and per-parent groups", async () => {
    const f = await treeFixture("tree-view-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Fetcher", state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => totalRows(f) === 1, "child-1 row");
      f.mock.announceSubagent("child-1", "child-1a", { title: "Deep Diver", state: { state: "running" } });
      await waitFor(() => totalRows(f) === 2, "child-1a row");

      const view = f.chat.subagentTree();
      assert.equal(view.rootChatId, "tree-view-1");
      assert.deepEqual(view.groups.map((g) => g.parentSessionId), ["s1", "child-1"], "per-parent partition (Phase-22 seam)");
      const [top, nested] = view.groups;
      assert.equal(top.rows.length, 1);
      const fetcher = top.rows[0]!;
      assert.deepEqual(
        { ...fetcher, ancestorTitles: [...fetcher.ancestorTitles], ancestorIds: [...(fetcher.ancestorIds ?? [])] },
        {
          childId: "c1",
          sessionId: "child-1",
          title: "Fetcher",
          stateLabel: "Running",
          errorTag: false,
          workStateTag: "running",
          depth: 1,
          ancestorTitles: [],
          ancestorIds: [],
          unread: false,
          needsInput: false,
          cancelPermitted: true,
        },
        "depth-1 row: no ancestors, cancel permitted under a fresh grant",
      );
      const deep = nested.rows[0]!;
      assert.equal(deep.depth, 2);
      assert.deepEqual([...deep.ancestorTitles], ["Fetcher"], "ancestor titles exclude the child itself and the root");
      assert.deepEqual([...(deep.ancestorIds ?? [])], ["c1"], "ancestor ids mirror the titles (21-02 collapse math)");
      assert.equal(deep.cancelPermitted, false, "no advertised cancel capability");
    } finally {
      await f.dispose();
    }
  });

  it("unread/needsInput facts: a requires_action child row flags needsInput; view state stays read-only", async () => {
    const f = await treeFixture("tree-view-5");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Ask", state: { state: "requires_action" } });
      await waitFor(() => totalRows(f) === 1, "child row");
      const row = f.chat.subagentTree().groups[0]!.rows[0]!;
      assert.equal(row.needsInput, true);
      assert.equal(row.stateLabel, workStateLabel(NEEDS_INPUT).label);
      assert.equal(row.unread, false, "no view slot has been touched — no phantom unread");
    } finally {
      await f.dispose();
    }
  });
});

// --- 22-05 Task 2: idle↔running reuse through the production join ---------

describe("subagents/treeView — idle↔running reuse lifecycle (22-05, IDLE-03)", () => {
  const mainRows = (f: TreeFixture) => f.chat.subagentTree().groups[0]!.rows;
  const grouped = (f: TreeFixture) => f.chat.subagentTree().groups[0]!.idleGroup?.childIds;
  const groupedLabel = (f: TreeFixture) => f.chat.subagentTree().groups[0]!.idleGroup?.count;

  it("a running patch flips inactiveConfirmed: the grouped child returns to the main partition and back (both directions)", async () => {
    const f = await treeFixture("reuse-lifecycle-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Steady", state: { state: "idle", stopReason: "end_turn" } });
      f.mock.announceSubagent("s1", "child-2", { title: "Worker", state: { state: "running" } });
      await waitFor(() => rowsOf(f.chat.subagentTree()).length === 2, "two children");
      assert.deepEqual(grouped(f), ["c1"], "c1 confirmed idle groups");
      assert.deepEqual(mainRows(f).map((r) => r.childId), ["c2"], "the running sibling stays main");
      // Reuse: the idle child receives a running patch — it leaves the group.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => mainRows(f).length === 2, "c1 back in the main partition");
      assert.equal(grouped(f), undefined, "the group emptied and vanished");
      assert.equal(mainRows(f).find((r) => r.childId === "c1")!.stateLabel, "Running", "the patch flipped the stored view");
      // And back to idle — the child regroups (same childId, same session).
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => grouped(f)?.join() === "c1", "c1 regroups");
      assert.equal(groupedLabel(f), 1, "the group count follows the membership");
      assert.deepEqual(mainRows(f).map((r) => r.childId), ["c2"], "main partition unchanged");
    } finally {
      await f.dispose();
    }
  });
});

// --- 21-01 Task 3: onSubagentsChange notification seam (RESEARCH Q8) -------

type ChildChange = { rootChatId: string; childId: string; bulk?: true };

async function changeFixture(chatId: string) {
  const emissions: ChildChange[] = [];
  const clock = createManualClock();
  const f = await treeFixture(chatId, {
    onSubagentsChange: (c) => emissions.push(c),
    wakeAfter: manualWakeAfter(clock),
  });
  return { f, emissions, flushChange: () => { clock.advance(CHILD_CHANGE_DEBOUNCE_MS); } };
}


describe("subagents/treeView — onSubagentsChange seam (RESEARCH Q8)", () => {
  it("emits host identifiers on announce, on a work-state patch, and on a child timeline op", async () => {
    const { f, emissions, flushChange } = await changeFixture("tree-change-1");
    try {
      f.mock.announceSubagent("s1", "child-1", { title: "Emit", state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "announce applied");
      flushChange();
      assert.equal(emissions.length, 1, "announce emission");
      assert.deepEqual(emissions[0], { rootChatId: "tree-change-1", childId: "c1" }, "identifiers only");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => rowsOf(f.chat.subagentTree())[0]?.workStateTag === "idle", "state patch applied");
      flushChange();
      assert.equal(emissions.length, 2, "state-patch emission");
      f.mock.sendChildUpdate("child-1", {
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "hi" },
      } as never);
      await waitFor(() => f.chat.childNodes()[0]!.snapshot().items.length > 0, "timeline op applied");
      flushChange();
      assert.equal(emissions.length, 3, "timeline-op emission");
      assert.ok(emissions.every((c) => Object.keys(c).length === 2), "never wire ops or timeline items");
    } finally {
      await f.dispose();
    }
  });

  it("coalesces a burst of child frames into ONE emission per child per turn", async () => {
    const { f, emissions, flushChange } = await changeFixture("tree-change-2");
    try {
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "announce applied");
      flushChange();
      assert.equal(emissions.length, 1, "announce emission");
      emissions.length = 0;
      // One host turn: a state patch + two child timeline ops in one burst.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "requires_action" } });
      f.mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "a" } } as never);
      f.mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: "m3", content: { type: "text", text: "b" } } as never);
      await waitFor(() => f.chat.childNodes()[0]!.snapshot().items.length === 2, "burst frames applied");
      flushChange();
      assert.equal(emissions.filter((c) => c.childId === "c1").length, 1, "N frames → 1 emission");
      // A LATER change still emits — coalescing never swallows a real change.
      f.mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: "m4", content: { type: "text", text: "c" } } as never);
      await waitFor(() => f.chat.childNodes()[0]!.snapshot().items.length === 3, "later frame applied");
      flushChange();
      assert.equal(emissions.length, 2, "later change emits again");
    } finally {
      await f.dispose();
    }
  });

  it("root-only chatService events never emit the seam", async () => {
    const { f, emissions, flushChange } = await changeFixture("tree-change-3");
    try {
      const rootItems = (): number => f.chat.snapshot().items.length;
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", messageId: "root-m1", content: { type: "text", text: "root" } } as never);
      await waitFor(() => rootItems() === 1, "first root update applied");
      flushChange();
      assert.equal(emissions.length, 0, "root-only updates emit nothing");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      flushChange();
      assert.equal(emissions.length, 1, "child emission only");
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", messageId: "root-m2", content: { type: "text", text: "root2" } } as never);
      await waitFor(() => rootItems() === 2, "second root update applied");
      flushChange();
      assert.equal(emissions.length, 1, "root-only updates emit nothing");
    } finally {
      await f.dispose();
    }
  });

  it("uses the injected wakeAfter timer seam, coalescing per child and preserving bulk", () => {
    const clock = createManualClock();
    const emitted: ChildChange[] = [];
    let childrenChanged = 0;
    const notifier = createChildChangeNotifier({
      chatId: "root",
      deps: { onSubagentsChange: (c) => emitted.push(c), wakeAfter: manualWakeAfter(clock) },
      isDisposed: () => false,
      childrenChanged: () => { childrenChanged += 1; },
    });
    notifier.schedule("c1");
    notifier.schedule("c2");
    notifier.schedule("c1", { bulk: true });
    assert.equal(clock.pending(), 1, "one trailing debounce timer is armed");
    assert.deepEqual(emitted, [], "nothing emitted before the debounce elapses");
    clock.advance(CHILD_CHANGE_DEBOUNCE_MS);
    assert.deepEqual(emitted, [
      { rootChatId: "root", childId: "c1", bulk: true },
      { rootChatId: "root", childId: "c2" },
    ]);
    assert.equal(childrenChanged, 1);
  });
});

describe("subagents/treeView — prototype-named idle stop reasons", () => {
  it("renders the raw reason verbatim instead of an inherited Object member", () => {
    for (const reason of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const labeled = workStateLabel(idle(reason, "unrecognized"));
      assert.equal(labeled.label, `Idle · ${reason}`);
      assert.equal(labeled.error, false);
    }
  });
});
