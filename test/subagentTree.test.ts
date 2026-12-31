// 8D1 (R-1): direct tests for the extracted subagent tree factory. A fake ctx
// drives the module's public surface without a ChatAggregate; the aggregate's
// own characterisation suites remain the behavioural safety net.

import assert from "node:assert/strict";
import { subagentOps } from "./support/v1Updates.js";
import type { GenerationOwner } from "../src/chat/chatTypes.js";
import type { NormalizedForegroundState } from "../src/protocol/normalized.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import { createRequestTracker } from "../src/chat/requestTracker.js";
import { createSessionRouter } from "../src/subagents/router.js";
import { createTreeState } from "../src/subagents/associations.js";
import { createSubagentTree, type SubagentTreeCtx } from "../src/subagents/subagentTree.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";
import { createRecordingLog, type RecordedLogLine } from "./support/recordingLog.js";
import { CHILD_CHANGE_DEBOUNCE_MS } from "../src/subagents/childChangeNotifier.js";
import { createManualClock, manualWakeAfter } from "./support/manualClock.js";

type Change = { rootChatId: string; childId: string; bulk?: true };

function makeOwner(chatId = "chat-1", generation = 1): GenerationOwner {
  const sessionId = "root-s";
  return {
    identity: Object.freeze({ chatId, generation }),
    tracker: createRequestTracker<unknown>(),
    cancellation: new AbortController(),
    retired: false,
    pendingUpdates: [],
    foregroundSeen: false,
    interactions: [],
    answered: [],
    answeredElicitations: [],
    router: createSessionRouter(() => sessionId),
    sessionId,
  };
}

type Harness = {
  tree: ReturnType<typeof createSubagentTree>;
  ctx: SubagentTreeCtx;
  owner: GenerationOwner;
  changes: Change[];
  logEntries: RecordedLogLine[];
  clearedReplayWindows: number;
  cancelledCards: string[];
  setCurrent(next: GenerationOwner | undefined): void;
  setDisposed(next: boolean): void;
  setProtocol(next: ProtocolVersion | undefined): void;
  setRestoreInFlight(next: boolean): void;
  /** Fire the trailing debounce timer deterministically. */
  advanceDebounce(): void;
};

function makeHarness(withChange = true): Harness {
  const owner = makeOwner();
  const changes: Change[] = [];
  const recorded = createRecordingLog();
  let current: GenerationOwner | undefined;
  let disposed = false;
  let protocol: ProtocolVersion | undefined = 1;
  let restoreInFlight = false;
  const cancelledCards: string[] = [];
  let clearedReplayWindows = 0;
  const clock = createManualClock();
  const deps = {
    log: recorded.log,
    onChildOp: () => {},
    wakeAfter: manualWakeAfter(clock),
    ...(withChange ? { onSubagentsChange: (change: Change) => { changes.push(change); } } : {}),
  };
  const ctx: SubagentTreeCtx = {
    chatId: "chat-1",
    cwd: "/ws",
    deps,
    sharedBudget: { current: () => 0, add: () => {} },
    watchdog: null,
    isDisposed: () => disposed,
    childrenChanged: () => {},
    current: () => current,
    isOwned: (candidate) => current === candidate && !candidate.retired && !disposed,
    turnToken: () => 0,
    protocolVersionOf: () => protocol,
    restoreInFlight: () => restoreInFlight,
    isReplaying: () => false,
    noteReplaying: () => {},
    isReplayCompleted: () => false,
    clearReplayWindows: () => { clearedReplayWindows += 1; },
    announcementValue: () => "signature",
    diagnostic: () => {},
    cancelCard: (_owner, card) => { cancelledCards.push(card.interactionId); },
    abandonedBy: () => [],
    reducer: { applyDirectedMessage: () => null, rows: () => [] },
    emitOp: () => {},
  };
  return {
    tree: createSubagentTree(ctx),
    advanceDebounce: () => clock.advance(CHILD_CHANGE_DEBOUNCE_MS),
    ctx,
    owner,
    changes,
    logEntries: recorded.entries,
    get clearedReplayWindows() { return clearedReplayWindows; },
    cancelledCards,
    setCurrent: (next) => { current = next; },
    setDisposed: (next) => { disposed = next; },
    setProtocol: (next) => { protocol = next; },
    setRestoreInFlight: (next) => { restoreInFlight = next; },
  };
}

function announce(h: Harness, childSessionId: string, fields: Record<string, unknown> = {}): void {
  const wire = { sessionUpdate: "subagent_update", sessionId: childSessionId, ...fields };
  h.tree.handleSubagentAnnouncement(h.owner, "root-s", subagentOps(wire));
}

describe("subagentTree (8D1)", () => {
  it("coalesces a burst into one change per child and keeps the bulk flag", async () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    h.tree.scheduleChildChange("c1");
    h.tree.scheduleChildChange("c1");
    h.tree.scheduleChildChange("c2", { bulk: true });
    assert.equal(h.changes.length, 0, "nothing before the trailing debounce");
    h.advanceDebounce();
    assert.deepEqual(h.changes, [
      { rootChatId: "chat-1", childId: "c1" },
      { rootChatId: "chat-1", childId: "c2", bulk: true },
    ]);
  });

  it("a bulk mark survives a later non-bulk mark for the same child", async () => {
    const h = makeHarness();
    h.tree.scheduleChildChange("c1", { bulk: true });
    h.tree.scheduleChildChange("c1");
    h.advanceDebounce();
    assert.deepEqual(h.changes, [{ rootChatId: "chat-1", childId: "c1", bulk: true }]);
  });

  it("nothing fires after dispose", async () => {
    const h = makeHarness();
    h.tree.scheduleChildChange("c1");
    h.setDisposed(true);
    h.advanceDebounce();
    assert.deepEqual(h.changes, []);
  });

  it("nothing fires when onSubagentsChange is absent", async () => {
    const h = makeHarness(false);
    h.tree.scheduleChildChange("c1", { bulk: true });
    h.advanceDebounce();
    assert.deepEqual(h.changes, []);
  });

  it("announces a child into the node map, the association tree and the view", async () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { title: "Fetcher", state: { state: "running" }, capabilities: { cancel: {} } });

    const node = h.tree.childNodes()[0]!;
    assert.equal(h.tree.childNodes().length, 1);
    assert.equal(node.childId, "c1");
    assert.equal(h.tree.child("c1"), node);
    assert.equal(h.tree.tree().children.get("child-1")?.title, "Fetcher");
    assert.equal(h.owner.router.isAnnounced("child-1"), true);

    const view = h.tree.subagentTree();
    assert.equal(view.rootChatId, "chat-1");
    const rows = view.groups.flatMap((group) => [...group.rows, ...(group.idleRows ?? [])]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.childId, "c1");
    assert.equal(rows[0]!.title, "Fetcher");
    assert.equal(rows[0]!.cancelPermitted, true);

    h.advanceDebounce();
    assert.deepEqual(h.changes, [{ rootChatId: "chat-1", childId: "c1" }]);
  });

  it("joins child facts from the node and the live record; a plain-object cancel is the grant", () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });

    const { facts } = h.tree.childFactsFor("c1");
    assert.ok(facts);
    assert.equal(facts.member, true);
    assert.equal(facts.ownsGeneration, true);
    assert.equal(facts.restoreCommitted, true);
    assert.equal(facts.cancelCapability, true);
    assert.equal(facts.workState.kind, "running");
    assert.equal(facts.childSessionId, "child-1");
    assert.equal(h.tree.childCancelCapability("child-1"), true);
    assert.equal(h.tree.childFactsFor("missing").facts, undefined);

    announce(h, "child-1", { capabilities: null });
    assert.equal(h.tree.childCancelCapability("child-1"), false);
  });

  it("refuses child cancellation without an owning generation, a member, or a grant", () => {
    const h = makeHarness();
    assert.deepEqual(h.tree.cancelChildWork("c1"), { kind: "refused", reason: "stale-generation" });

    h.setCurrent(h.owner);
    assert.deepEqual(h.tree.cancelChildWork("c1"), { kind: "refused", reason: "not-a-member" });

    announce(h, "child-1", { state: { state: "running" } });
    assert.deepEqual(h.tree.cancelChildWork("c1"), { kind: "refused", reason: "capability-withdrawn" });
  });

  it("a granted cancel without a root connection reports the send failure and clears the flag", () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
    const node = h.tree.childNodes()[0]!;

    assert.deepEqual(h.tree.cancelChildWork("c1"), { kind: "send-failed", childSessionId: "child-1" });
    assert.equal(node.cancelPending(), false, "a failed send never leaves the pending flag armed");
    assert.equal(h.tree.treeDiagnostics()["protocol-error"]?.count, 1);
  });

  it("applies a v2 child idle, clears its pending flag and settles its cards", () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    h.setProtocol(2);
    announce(h, "child-1", { state: { state: "running" } });
    const node = h.tree.childNodes()[0]!;
    node.setCancelPending(true);
    const card: PendingInteraction = {
      kind: "permission",
      interactionId: "i1",
      requestId: "1",
      title: "Allow",
      toolKind: "run",
      rawInput: "",
      locations: [],
      options: [],
      child: {
        childId: "c1",
        childSessionId: "child-1",
        idKind: "string",
        label: "Kid",
        rootChatId: "chat-1",
        rootSessionId: "root-s",
        generation: 1,
      },
    };
    h.owner.interactions.push(card);

    const idle: NormalizedForegroundState = { kind: "foregroundState", state: "idle", stopReason: "cancelled" };
    assert.equal(h.tree.applyChildForegroundState(h.owner, node, idle), true);
    assert.equal(node.lastWorkState()?.kind, "idle");
    assert.equal(node.cancelPending(), false);
    assert.deepEqual(h.cancelledCards, ["i1"]);
    assert.ok(
      h.logEntries.some((entry) => entry.level === "debug" && entry.line.includes("settle child card i1")),
      "child-card settlement is a debug trace",
    );
  });

  it("does not apply child foreground state on v1 or while the child replay is open", () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { state: { state: "running" } });
    const node = h.tree.childNodes()[0]!;
    const running: NormalizedForegroundState = { kind: "foregroundState", state: "running" };
    assert.equal(h.tree.applyChildForegroundState(h.owner, node, running), false, "v1 is not a state source");
    h.setProtocol(2);
    h.ctx.isReplaying = () => true;
    assert.equal(h.tree.applyChildForegroundState(h.owner, node, running), false, "replayed child state is historical");
  });

  it("staging rollback marks the node historical and schedules a bulk re-present", async () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { state: { state: "running" } });
    const node = h.tree.childNodes()[0]!;
    h.tree.beginStaging(false);
    h.tree.trackChildFrame(node, "m1", () => {});
    h.tree.rollbackStaging(false);
    assert.equal(node.snapshot().historical, true);
    assert.equal(h.tree.tree().children.get("child-1")?.restored, "pending");
    h.advanceDebounce();
    assert.ok(h.changes.some((change) => change.childId === "c1" && change.bulk === true));
  });

  it("the invalidation sweep makes nodes historical, clears flags and empties the router", async () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { state: { state: "running" } });
    const node = h.tree.childNodes()[0]!;
    node.setCancelPending(true);

    h.tree.invalidateForRecovery(h.owner);
    assert.equal(node.snapshot().historical, true);
    assert.equal(node.cancelPending(), false);
    assert.equal(h.owner.router.isAnnounced("child-1"), false);
    assert.equal(h.clearedReplayWindows, 1);
    h.advanceDebounce();
    assert.ok(h.changes.some((change) => change.childId === "c1"));
  });

  it("disposeAll disposes every node", () => {
    const h = makeHarness();
    h.setCurrent(h.owner);
    announce(h, "child-1", { state: { state: "running" } });
    const node = h.tree.childNodes()[0]!;
    node.setCancelPending(true);
    h.tree.disposeAll();
    assert.equal(node.cancelPending(), false);
    assert.equal(node.snapshot().historical, true);
  });

  it("exposes the tree by reference and records diagnostics", () => {
    const h = makeHarness();
    const next = createTreeState();
    h.tree.setTree(next);
    assert.equal(h.tree.tree(), next);
    h.tree.bumpDiagnostic("protocol-error", "first");
    h.tree.bumpDiagnostic("protocol-error", "second");
    assert.deepEqual(h.tree.treeDiagnostics()["protocol-error"], { count: 2, lastMessage: "second" });
  });
});
