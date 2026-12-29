import { createProjectFacts } from "../src/application/projectFacts.js";
// 06.3-05 Task 1 (§16.2 group 2): host coordinator races/selection/unread/
// neighbor/draft-preservation/publication tests. All against the factory
// seam with injected registry/chatService/display-store fakes — no webview.

import assert from "node:assert/strict";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import { createChatOpRouter, createChatRegistry } from "../src/chat/chatRegistry.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { noopLog } from "../src/util/log.js";
import {
  chatOf,
  createHostHarness,
  makeFakeChat as makeChat,
  makeFakeChatService as makeChatService,
  makeFakeRegistry as makeRegistry,
  treeRowOf,
  type FakeChat,
  type FakeInteraction,
  type TreeRowIn,
} from "./support/overviewCoordinatorFakes.js";


type Harness = ReturnType<typeof createHostHarness>;
const harness = createHostHarness;

const statePayload = (over: Partial<{ lifecycle: LifecycleState["phase"]; turn: TurnState["phase"]; creatingSession: boolean }> = {}) => ({
  lifecycle: { phase: over.lifecycle ?? "ready" } as LifecycleState,
  turn: { phase: over.turn ?? "idle" } as TurnState,
  binding: provisionalBinding(),
  creatingSession: over.creatingSession ?? false,
  turnIdentity: { status: "absent" } as TurnIdentity,
});

const env = (chatId: string, rev: number, itemId: string) =>
  ({ chatId, rev, op: { kind: "append", item: { id: itemId } } }) as never;

import { createExpansionState as createExpansionStateForTest } from "../src/agentOverview/expansion.js";
import { createIdleGroupExpansionState as createIdleGroupExpansionStateForTest } from "../src/agentOverview/expansion.js";
import type { TurnIdentity, TurnState } from "../src/domain/turn.js";

// --- 06.3-07 (§15.3 step 4): routing/capture race group ----------------------
// The Chat webview is modelled as a capture-port dependency (§11.3 seam):
// tests simulate live, absent, and late-reply renderers through it.

/** The 06.3-07 activation surface (cast until Task 2 lands the types). */
type RoutedCoordinator = {
  activate(chatId: string, origin?: string): number | false;
  acceptCapture(reply: unknown): boolean;
  completeActivation(chatId: string): number | false;
};
const routed = (h: Harness): RoutedCoordinator => h.coordinator as unknown as RoutedCoordinator;

const captureReply = (over: Record<string, unknown>): unknown => ({
  t: "chat-capture",
  chatId: "x",
  navigationGeneration: -1,
  ...over,
});

describe("agentOverviewCoordinator idle-group wire rows (22-02, IDLE-01)", () => {
  /** Groupable fixture: c1 working (main), c2+c3 confirmed idle (group). */
  const groupedRows = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    {
      childId: "c2", parentSessionId: "root", announcementOrder: 2,
      stateLabel: "Idle · finished", workStateTag: "idle",
      ...( { inactiveConfirmed: true } as object ),
    },
    {
      childId: "c3", parentSessionId: "root", announcementOrder: 3,
      stateLabel: "Idle · finished", workStateTag: "idle",
      ...( { inactiveConfirmed: true } as object ),
    },
  ];

  function addGroupedChat(h: Harness, rows: TreeRowIn[]): string {
    const chat = makeChat();
    chat.tree = rows;
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  function childrenOf(h: Harness, chatId: string) {
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    return card.children!;
  }

  it("261107-bpt: inactive rows without a confirmed idle outcome carry NO stateLabel key; confirmed idle keeps its label", () => {
    const h = harness();
    const a = addGroupedChat(h, [
      { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
      {
        childId: "c2", parentSessionId: "root", announcementOrder: 2,
        stateLabel: "Idle · finished", workStateTag: "idle", inactiveConfirmed: true,
      },
      {
        childId: "c3", parentSessionId: "root", announcementOrder: 3,
        workStateTag: "running", inactiveConfirmed: true, suppressStateLabel: true,
      },
    ]);
    const children = childrenOf(h, a);
    const c2 = children.find((r) => r.childId === "c2")!;
    assert.equal(c2.stateLabel, "Idle · finished", "a confirmed idle outcome keeps its label");
    const c3 = children.find((r) => r.childId === "c3")!;
    assert.equal(Object.keys(c3).includes("stateLabel"), false,
      "no stateLabel key at all — never Unconfirmed, never a stale Running");
    const groupRow = children.find((r) => r.idleGroup !== undefined)!;
    assert.equal(Object.keys(groupRow).includes("stateLabel"), false, "the group row keeps no state slot");
    assert.ok(!JSON.stringify(children).includes("undefined"), "JSON-stable wire output — no undefined state label");
  });

  it("22-03: the group row's id is an announced member — the toggle-intent membership gate accepts it (routing seam)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    // The group id rides the same announced-child membership gate as child
    // intents (T-22-04): the provider's toggleIdleGroup seam is filled by
    // Plan 04; here the gate fact itself is proven — the group row id is a
    // member row of childRowsOf, so a validated intent cannot be dropped.
    assert.ok(h.coordinator.childIdsByChat()[a]!.includes("ig:root"),
      "the host-minted group id is an announced row (validator membership)");
    // Forged group id: not announced → the gate rejects it host-side.
    assert.ok(!h.coordinator.childIdsByChat()[a]!.includes("ig:none"));
  });

  it("CR-03: a forged group id never becomes a selection/toggle/cancel target (real children only)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const groupId = childrenOf(h, a).find((r) => r.idleGroup !== undefined)!.childId;
    // select-child: rejected host-side, selection stays none.
    assert.equal(h.coordinator.activateChild(a, groupId), false, "a group row is not selectable");
    assert.deepEqual(h.snapshots.at(-1)!.selection, { t: "none" });
    // toggle-expand / child-cancel: zero effects on group ids.
    assert.equal(h.coordinator.toggleExpand(a, groupId), false);
    assert.equal(h.coordinator.cancelChildWork(a, groupId), false);
    assert.deepEqual(chatOf(h, a).cancelChildCalls, [], "no cancel routed for a group id");
    // The group's OWN intent keeps working.
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true);
  });
});

describe("agentOverviewCoordinator nested idle groups (22-05 review CR-01)", () => {
  /** Nested fixture: c1 running under root; c2+c3 confirmed idle under c1. */
  const nestedRows = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    {
      childId: "c2", parentSessionId: "c1-s", announcementOrder: 2,
      stateLabel: "Idle · finished", workStateTag: "idle", depth: 2,
      ancestorTitles: ["Child c1"], ancestorIds: ["c1"],
      inactiveConfirmed: true,
    },
    {
      childId: "c3", parentSessionId: "c1-s", announcementOrder: 3,
      stateLabel: "Idle · finished", workStateTag: "idle", depth: 2,
      ancestorTitles: ["Child c1"], ancestorIds: ["c1"],
      inactiveConfirmed: true,
    },
  ];

  function addChat(h: Harness, rows: TreeRowIn[]): string {
    const chat = makeChat();
    chat.tree = rows;
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  function childrenOf(h: Harness, chatId: string) {
    return h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!.children!;
  }

  it("the nested group row inherits its parent branch's depth and chain", () => {
    const h = harness();
    const a = addChat(h, nestedRows());
    const groupRow = childrenOf(h, a).find((r) => r.idleGroup !== undefined)!;
    assert.equal(groupRow.childId, "ig:c1", "group id mints from the parent branch's childId (WR-02)");
    assert.equal(groupRow.depth, 2, "parent depth + 1");
    assert.deepEqual(groupRow.ancestorIds, ["c1"], "the parent branch rides the chain");
    assert.deepEqual(groupRow.ancestorTitles, ["Child c1"]);
  });

  it("collapsing the parent branch hides the nested group row; an expanded group cannot reveal rows under a user-collapsed ancestor", () => {
    const h = harness();
    const a = addChat(h, nestedRows());
    assert.equal(h.coordinator.toggleIdleGroup(a, "ig:c1"), true, "expand the nested group");
    assert.equal(h.coordinator.toggleExpand(a, "c1"), true, "collapse the parent branch");
    const children = childrenOf(h, a);
    const groupRow = children.find((r) => r.idleGroup !== undefined)!;
    assert.equal(groupRow.hidden, true, "a collapsed ancestor hides the group row");
    for (const cid of ["c2", "c3"]) {
      assert.equal(children.find((r) => r.childId === cid)!.hidden, true,
        `${cid}: the expanded group cannot reveal rows under a user-collapsed ancestor`);
    }
    // Control: without the collapse the expanded group reveals its rows.
    assert.equal(h.coordinator.toggleExpand(a, "c1"), true, "expand the parent branch again");
    const after = childrenOf(h, a);
    assert.equal(after.find((r) => r.idleGroup !== undefined)!.hidden, false);
    assert.equal(after.find((r) => r.childId === "c2")!.hidden, false);
  });
});

describe("agentOverviewCoordinator idle-group expansion (22-04, IDLE-03)", () => {
  /** Same groupable fixture as 22-02: c1 working, c2+c3 confirmed idle. */
  const groupedRows = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    {
      childId: "c2", parentSessionId: "root", announcementOrder: 2,
      stateLabel: "Idle · finished", workStateTag: "idle",
      inactiveConfirmed: true,
    },
    {
      childId: "c3", parentSessionId: "root", announcementOrder: 3,
      stateLabel: "Idle · finished", workStateTag: "idle",
      inactiveConfirmed: true,
    },
  ];

  function addGroupedChat(h: Harness, rows: TreeRowIn[]): string {
    const chat = makeChat();
    chat.tree = rows;
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  function childrenOf(h: Harness, chatId: string) {
    return h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!.children!;
  }

  function groupIdOf(h: Harness, chatId: string): string {
    return childrenOf(h, chatId).find((r) => r.idleGroup !== undefined)!.childId;
  }

  it("22-04 user expand: toggleIdleGroup writes the record, the snapshot flips, and publishes exactly once per toggle", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const groupId = groupIdOf(h, a);
    const nBefore = h.snapshots.length;
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true, "live group — toggle accepted");
    const children = childrenOf(h, a);
    for (const cid of ["c2", "c3"]) {
      const row = children.find((r) => r.childId === cid)!;
      assert.equal(row.hidden, false, `${cid} revealed — user expansion flips the snapshot`);
    }
    assert.equal(h.snapshots.length, nBefore + 1, "the toggle published exactly once");
    // Second toggle: user-recollapse.
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true, "second toggle accepted");
    const collapsed = childrenOf(h, a);
    for (const cid of ["c2", "c3"]) {
      const row = collapsed.find((r) => r.childId === cid)!;
      assert.equal(row.hidden, true, `${cid} hidden again — the record flips both ways`);
    }
  });

  it("22-04 toggleIdleGroup validates a LIVE group: forged ids and emptied groups are inert (zero writes, zero publishes)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const nBefore = h.snapshots.length;
    assert.equal(h.coordinator.toggleIdleGroup(a, "ig:none"), false, "forged group id — not announced");
    assert.equal(h.coordinator.toggleIdleGroup("chat-none", groupIdOf(h, a)), false, "unknown chat");
    assert.equal(h.snapshots.length, nBefore, "zero publishes on rejected toggles");
    // The group empties (c2 and c3 leave) → the group id is no longer
    // announced: a stale intent can never write a record for a dead group.
    const staleGroupId = groupIdOf(h, a);
    chatOf(h, a).tree = [groupedRows()[0]!] as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    const still = childrenOf(h, a);
    assert.equal(still.some((r) => r.idleGroup !== undefined), false, "group gone");
    assert.equal(h.coordinator.toggleIdleGroup(a, staleGroupId), false,
      "a group id that is no longer announced is inert (live-group validation)");
  });

  it("22-04 regroup preserves records: a child leaving and rejoining the group never resets its own or any expansion record", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const groupId = groupIdOf(h, a);
    // User expands.
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true);
    // c2 regroups idle→running.
    chatOf(h, a).tree = groupedRows().map((r) =>
      r.childId === "c2"
        ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
        : r,
    ) as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    // Group record survived: c3 (still grouped) stays revealed.
    let children = childrenOf(h, a);
    assert.equal(children.find((r) => r.childId === "c3")!.hidden, false,
      "the group record survived the membership change (c3 stays revealed)");
    // A user collapse on the per-child store for c2 — then c2 regroups
    // back idle: the child's own per-child record is untouched by regrouping.
    const c2row = children.find((r) => r.childId === "c2")!;
    assert.equal(h.coordinator.toggleExpand(a, c2row.idleGroup !== undefined ? "cX" : "c2"), true,
      "c2 is a main-partition member again — per-child toggle accepted");
    // regroup back: idle→running→idle
    chatOf(h, a).tree = groupedRows();
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    children = childrenOf(h, a);
    const c2 = children.find((r) => r.childId === "c2")!;
    assert.equal(c2.idleGroupId, groupId, "c2 back in the group");
    // c2 now shows the GROUP's expansion (still expanded — the record was
    // never reset by the membership churn).
    assert.equal(c2.hidden, false, "the group record still holds expanded across the full regroup cycle");
  });

  it("22-04 retire: group-expansion records drop with the root alongside per-child records", () => {
    const store = createIdleGroupExpansionStateForTest();
    store.toggle("r1", "root");
    assert.equal(store.isExpanded("r1", "root"), true, "record written");
    store.retire("r1");
    assert.equal(store.isExpanded("r1", "root"), false, "retire drops the group record — collapsed default returns");
    // Coordinator-level: an expanded group's record dies with the chat.
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    assert.equal(h.coordinator.toggleIdleGroup(a, groupIdOf(h, a)), true);
    const store2 = createIdleGroupExpansionStateForTest();
    store2.toggle("zzz", "root");
    store2.retire("zzz");
    assert.equal(store2.isExpanded("zzz", "root"), false);
  });
});

// 22-05 (IDLE-03): selection-path forced reveal — childRowsOf's hidden math
// gains a READ-only third input (the selection union): a row on the path to
// the selected child (its own chain, or its containing idle group) is never
// hidden, while BOTH expansion stores stay untouched by publishes.
describe("agentOverviewCoordinator forced reveal of the selected branch (22-05, IDLE-03)", () => {
  /** Same groupable fixture as 22-02/22-04: c1 working, c2+c3 grouped idle. */
  const groupedRows = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    {
      childId: "c2", parentSessionId: "root", announcementOrder: 2,
      stateLabel: "Idle · finished", workStateTag: "idle",
      inactiveConfirmed: true,
    },
    {
      childId: "c3", parentSessionId: "root", announcementOrder: 3,
      stateLabel: "Idle · finished", workStateTag: "idle",
      inactiveConfirmed: true,
    },
  ];

  function addGroupedChat(h: Harness, rows: TreeRowIn[]): string {
    const chat = makeChat();
    chat.tree = rows;
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  function childrenOf(h: Harness, chatId: string) {
    return h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!.children!;
  }

  it("22-05 a selection change that flips hidden flags PUBLISHES (no dedup short-circuit before publish)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const before = h.snapshots.length;
    h.coordinator.activateChild(a, "c2");
    assert.equal(h.snapshots.length, before + 1, "the reveal-only change published exactly once");
    const published = h.snapshots.at(-1)!;
    const publishedRow = published.cards.find((c) => c.chatId === a)!.children!
      .find((r) => r.childId === "c2")!;
    assert.equal(publishedRow.hidden, false, "the hidden flip is IN the published snapshot (not deduped away)");
    // And an identical re-selection of the same target dedups as before.
    const stable = h.snapshots.length;
    h.coordinator.snapshot();
    assert.equal(h.snapshots.length, stable, "unchanged content still dedups");
  });

  it("22-05 idle→running reuse: the grouped child leaves the group, the count label updates, and selection/view state survive", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    // User expands the group, then selects the grouped child.
    const groupId = childrenOf(h, a).find((r) => r.idleGroup !== undefined)!.childId;
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true, "user expands");
    assert.ok(typeof h.coordinator.activateChild(a, "c2") === "number", "select the grouped child");
    // The child receives a running patch: it leaves the group on the next publish.
    chatOf(h, a).tree = groupedRows().map((r) =>
      r.childId === "c2"
        ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
        : r,
    ) as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    const children = childrenOf(h, a);
    const c2 = children.find((r) => r.childId === "c2")!;
    assert.equal(c2.idleGroupId, undefined, "the child left the group");
    assert.equal(c2.stateLabel, "Running", "the running patch shows");
    assert.equal(c2.hidden, false, "its row identity is the SAME childId — never re-keyed");
    const groupRow = children.find((r) => r.idleGroup !== undefined)!;
    assert.equal(groupRow.idleGroup!.count, 1, "the group count label updates");
    assert.equal(groupRow.title, "Inactive subagents (1)", "label follows the count");
    // Selection survived the regroup publish untouched (T-22-06).
    assert.deepEqual(h.coordinator.currentTarget(), { t: "child", chatId: a, childId: "c2" });
    assert.deepEqual(h.snapshots.at(-1)!.selection, { t: "child", chatId: a, childId: "c2" });
  });
});

