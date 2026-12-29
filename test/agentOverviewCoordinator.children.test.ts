import { createProjectFacts } from "../src/application/projectFacts.js";
import { descendantAttentionFromRows } from "../src/agentOverview/childRows.js";
// 06.3-05 Task 1 (§16.2 group 2): host coordinator races/selection/unread/
// neighbor/draft-preservation/publication tests. All against the factory
// seam with injected registry/chatService/display-store fakes — no webview.

import assert from "node:assert/strict";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import { createChatOpRouter, createChatRegistry } from "../src/chat/chatRegistry.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import { anyUnread } from "../src/agentOverview/cardActions.js";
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

// 21-02 (OVER-01..04): nested child rows, host-owned expansion, and the
// additive subagents/rollup projection — all host-side, snapshot-truth only.
describe("agentOverviewCoordinator nested child rows + expansion (21-02)", () => {
  function chatWithTree(rows: TreeRowIn[]): FakeChat {
    const chat = makeChat();
    chat.tree = rows;
    return chat;
  }

  function addTreeChat(h: Harness, rows: TreeRowIn[]): string {
    const chat = chatWithTree(rows);
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  const rows2 = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    {
      childId: "c2", parentSessionId: "c1-s", announcementOrder: 2,
      title: "Deep worker", description: "does deep work",
      stateLabel: "Idle · error", errorTag: true, workStateTag: "idle",
      depth: 2, ancestorTitles: ["Child c1"], ancestorIds: ["c1"],
      unread: true, needsInput: true, cancelPermitted: true,
    },
  ];

  it("children project from subagentTree rows — announcement order, full facts (OVER-01/OVER-03)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)!;
    assert.ok(card.children, "children ride the card");
    assert.deepEqual(card.children!.map((r) => r.childId), ["c1", "c2"], "announcement order");
    const c2 = card.children![1];
    assert.equal(c2.title, "Deep worker");
    assert.equal(c2.stateLabel, "Idle · error");
    assert.ok(c2.errorTag, "error outcome flag");
    assert.ok(c2.unread && c2.needsInput && c2.cancelPermitted);
    assert.equal(c2.depth, 2);
    assert.deepEqual(c2.ancestorTitles, ["Child c1"]);
    assert.deepEqual(c2.ancestorIds, ["c1"]);
    assert.equal(c2.description, "does deep work");
    assert.equal(c2.sessionId, "c2-s");
    assert.equal(c2.hidden, false, "new branches start expanded");
  });

  it("childless root cards carry no children/descendantSummary at all (E1 empty)", () => {
    const h = harness();
    const a = h.addChat();
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)! as { children?: unknown; descendantSummary?: unknown };
    assert.equal(card.children, undefined);
    assert.equal(card.descendantSummary, undefined);
  });

  it("expansion: user collapse persists across child updates and never moves the selection (OVER-02)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    h.coordinator.activate(a, "overview");
    const before = h.snapshots.length;
    assert.equal(h.coordinator.toggleExpand(a, "c1"), true);
    let card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)!;
    assert.deepEqual(card.children!.map((r) => [r.childId, r.hidden]), [["c1", true], ["c2", true]],
      "collapsing a branch hides its own row and its descendants");
    // a child-change publish must NOT re-expand the collapsed branch
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)!;
    assert.equal(card.children![0].hidden, true, "user collapse survives incoming publishes");
    assert.equal(h.coordinator.currentChatId(), a, "selection unchanged");
    h.coordinator.toggleExpand(a, "c1");
    card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)!;
    assert.equal(card.children![0].hidden, false, "second toggle re-expands");
    assert.equal(h.snapshots.length, before + 2, "each toggle published exactly once");
  });

  it("toggleExpand is inert for non-members (no publish, no expansion change)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const before = h.snapshots.length;
    assert.equal(h.coordinator.toggleExpand(a, "cX"), false);
    assert.equal(h.coordinator.toggleExpand("chat-none", "c1"), false);
    assert.equal(h.snapshots.length, before, "zero publishes");
  });

  it("expansion state record drops on retire (OVER-02)", () => {
    const expansion = createExpansionStateForTest();
    expansion.toggle("r1", "c1");
    assert.equal(expansion.isCollapsed("r1", "c1"), true);
    expansion.retire("r1");
    assert.equal(expansion.isCollapsed("r1", "c1"), false, "retire drops the per-root record");
    assert.deepEqual(expansion.collapsedOf("r1"), []);
  });

  it("a chat with a waiting subagent needs input, once; the subagents segment is additive (OVER-04)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2()); // c2 needsInput + unread
    h.addChat();
    const snap = h.snapshots.at(-1)!;
    assert.equal(snap.counts.needsInput, 1, "\"Next input\" leads to the subagent, so it is offered");
    assert.equal(snap.counts.subagents, 2, "distinct additive segment counts each session once");
    const card = snap.cards.find((c) => c.chatId === a)!;
    // 22-06 (IDLE-02): c2 carries a reported error outcome (errorTag) —
    // the rollup exposes it alongside pending/unread.
    assert.equal(card.descendantSummary, "1 subagent needs input · 1 with new activity · 1 with a reported error");
  });

  it("descendantSummary: plural copy and omission at zero (E4)", () => {
    const h = harness();
    const a = addTreeChat(h, [
      { childId: "c1", parentSessionId: "root", announcementOrder: 1, needsInput: true },
      { childId: "c2", parentSessionId: "root", announcementOrder: 2, needsInput: true, unread: true },
    ]);
    let card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)!;
    assert.equal(card.descendantSummary, "2 subagents need input · 1 with new activity");
    // quiet tree → omitted
    const quiet = addTreeChat(h, [{ childId: "q1", parentSessionId: "root", announcementOrder: 1 }]);
    card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === quiet)!;
    assert.equal(card.descendantSummary, undefined, "no pending/unread omits the row entirely");
  });

  it("onSubagentsChange publishes once per change and never for identical child state (dedup)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const before = h.snapshots.length;
    const seam = h.seams.get(a)!.onSubagentsChange;
    assert.ok(seam, "the coordinator attaches the Plan-01 seam (mirrors onQueuedChange)");
    seam!({ rootChatId: a, childId: "c1" });
    assert.equal(h.snapshots.length, before, "identical child state publishes nothing");
    chatOf(h, a).tree = [...rows2(), { childId: "c3", parentSessionId: "root", announcementOrder: 3 }];
    seam!({ rootChatId: a, childId: "c3" });
    assert.equal(h.snapshots.length, before + 1, "a real child fact change publishes exactly once");
    seam!({ rootChatId: a, childId: "c3" });
    assert.equal(h.snapshots.length, before + 1, "repeat identical state stays deduped");
  });

  it("childIdsByChat maps announced children per root (validator input)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const bare = h.addChat();
    assert.deepEqual(h.coordinator.childIdsByChat(), { [a]: ["c1", "c2"], [bare]: [] });
  });

  it("cancelChildWork routes the aggregate chain for members only (fresh revalidation)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const chat = chatOf(h, a);
    assert.equal(h.coordinator.cancelChildWork(a, "c1"), true);
    assert.deepEqual(chat.cancelChildCalls, ["c1"]);
    assert.equal(h.coordinator.cancelChildWork(a, "cX"), false, "non-member child is inert");
    assert.equal(h.coordinator.cancelChildWork("chat-none", "c1"), false);
    assert.deepEqual(chat.cancelChildCalls, ["c1"], "no extra aggregate call");
  });

  it("cancelChildWorkActivation hands back the aggregate's activation for members only", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const chat = chatOf(h, a);
    assert.deepEqual(h.coordinator.cancelChildWorkActivation(a, "c1"), { kind: "refused", reason: "not-a-member" });
    assert.deepEqual(chat.cancelChildCalls, ["c1"]);
    assert.equal(h.coordinator.cancelChildWorkActivation(a, "cX"), undefined, "non-member child is inert");
    assert.equal(h.coordinator.cancelChildWorkActivation("chat-none", "c1"), undefined);
    assert.deepEqual(chat.cancelChildCalls, ["c1"], "no extra aggregate call");
  });
});

describe("agentOverviewCoordinator child selection (21-03, INSP-01)", () => {
  const rows = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    {
      childId: "c2", parentSessionId: "c1-s", announcementOrder: 2,
      depth: 2, ancestorTitles: ["Child c1"], ancestorIds: ["c1"],
    },
  ];

  function addTreeChat(h: Harness): string {
    const chat = makeChat();
    chat.tree = rows();
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  it("activating an announced child keeps the ROOT as the owning chat and exposes the child target", () => {
    const h = harness();
    const a = addTreeChat(h);
    const genRoot = h.coordinator.activate(a, "panel");
    assert.ok(typeof genRoot === "number");
    const genChild = h.coordinator.activateChild(a, "c2");
    assert.ok(typeof genChild === "number" && genChild > (genRoot as number), "gen bumps on child activation");
    assert.equal(h.coordinator.currentChatId(), a, "the registry focus/chatId stays the owning ROOT");
    assert.equal(h.coordinator.currentChildId(), "c2");
    assert.deepEqual(h.coordinator.currentTarget(), { t: "child", chatId: a, childId: "c2" });
    assert.deepEqual(h.activations.at(-1), { t: "child", chatId: a, childId: "c2", generation: genChild });
    const snap = h.snapshots.at(-1)!;
    assert.deepEqual(snap.selection, { t: "child", chatId: a, childId: "c2" });
    // Unannounced/foreign children are inert — children never register as chats.
    const before = h.activations.length;
    assert.equal(h.coordinator.activateChild(a, "cX"), false);
    assert.equal(h.coordinator.activateChild("chat-none", "c1"), false);
    assert.equal(h.activations.length, before, "zero presentations for rejected activations");
    assert.equal(h.coordinator.currentChildId(), "c2", "rejected activation changes nothing");
    assert.equal(h.coordinator.navigationGeneration(), genChild, "rejected activation bumps no generation");
  });

  it("generation gating: a stale continuation for a superseded child/root target never presents (race row)", () => {
    const h = harness();
    const a = addTreeChat(h);
    const genRoot = h.coordinator.activate(a, "panel") as number;
    const genChild = h.coordinator.activateChild(a, "c2") as number;
    assert.equal(h.coordinator.acceptContinuation(a, genRoot), false, "root-shaped continuation is stale while the child is the target");
    assert.equal(h.coordinator.acceptContinuation(a, genChild), false, "childless continuation does not match a child target");
    assert.equal(h.coordinator.acceptContinuation(a, genChild, "c2"), true, "the exact child target at its generation accepts");
    assert.equal(h.coordinator.acceptContinuation(a, genChild, "c1"), false, "a different child target is stale");
    const genBack = h.coordinator.activate(a, "overview") as number;
    assert.equal(h.coordinator.acceptContinuation(a, genBack), true);
    assert.equal(h.coordinator.acceptContinuation(a, genBack, "c2"), false, "no child leg while the root is the target");
    assert.equal(h.coordinator.acceptContinuation(a, genChild, "c2"), false, "superseded generation is stale");
  });

  it("cross-view already-displayed skip compares FULL targets — root↔child replays both ways", () => {
    let displayedTarget: { chatId: string; childId?: string } | undefined;
    const h = harness({
      isDisplayed: (chatId, childId) =>
        displayedTarget !== undefined &&
        displayedTarget.chatId === chatId &&
        displayedTarget.childId === childId,
    });
    const a = addTreeChat(h);
    h.coordinator.activateChild(a, "c2");
    displayedTarget = { chatId: a, childId: "c2" };
    const presentations = h.activations.length;
    const gen = h.coordinator.activateChild(a, "c2"); // same child, cross-view
    assert.ok(typeof gen === "number");
    assert.equal(h.activations.length, presentations, "already-displayed child is revealed, not rebuilt");
    // Root card while the child is displayed → the root view replays.
    h.coordinator.activate(a, "overview");
    assert.equal(h.activations.at(-1)!.t, "chat", "root activation presents the root view");
    displayedTarget = { chatId: a };
    const presentations2 = h.activations.length;
    h.coordinator.activate(a, "overview");
    assert.equal(h.activations.length, presentations2, "already-displayed root is skipped cross-view");
    // Child again → distinct target, replay.
    h.coordinator.activateChild(a, "c2");
    assert.equal(h.activations.at(-1)!.t, "child", "child activation presents the child view");
  });

  it("retire drops the child selection with the chat's presentation record", () => {
    const h = harness();
    const a = addTreeChat(h);
    h.coordinator.activateChild(a, "c2");
    assert.equal(h.coordinator.currentChildId(), "c2");
    h.coordinator.retire(a);
    assert.equal(h.coordinator.currentChildId(), undefined);
    assert.equal(h.coordinator.currentTarget(), undefined);
    assert.deepEqual(h.snapshots.at(-1)!.selection, { t: "none" });
  });

  it("completion does not pull a selected child view back to the root chat", () => {
    const h = harness();
    const a = addTreeChat(h);
    h.coordinator.activate(a, "panel");
    h.coordinator.activateChild(a, "c2");
    const presentations = h.activations.length;
    const gen = h.coordinator.navigationGeneration();
    assert.equal(routed(h).completeActivation(a), false, "the child view survives the completion");
    assert.equal(h.coordinator.currentChildId(), "c2");
    assert.deepEqual(h.coordinator.currentTarget(), { t: "child", chatId: a, childId: "c2" });
    assert.equal(h.coordinator.navigationGeneration(), gen, "no new activation");
    assert.equal(h.activations.length, presentations, "no root re-presentation");
  });

  it("a retired child fails membership everywhere — snapshot, currentChildId and currentTarget agree (21-WR-04)", () => {
    const h = harness();
    const a = addTreeChat(h);
    assert.equal(h.coordinator.activateChild(a, "c2") as number > 0, true);
    assert.equal(h.coordinator.currentChildId(), "c2");
    assert.deepEqual(h.coordinator.currentTarget(), { t: "child", chatId: a, childId: "c2" });
    assert.deepEqual(h.snapshots.at(-1)!.selection, { t: "child", chatId: a, childId: "c2" });
    // The generation retires: the child drops out of the announced tree
    // while the root chat stays live. Every selection surface must agree.
    const chat = chatOf(h, a);
    chat.tree = [];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    assert.equal(h.coordinator.currentChildId(), undefined, "currentChildId fails the retired membership");
    assert.deepEqual(
      h.coordinator.currentTarget(),
      { t: "chat", chatId: a },
      "currentTarget falls back to the owning root",
    );
    assert.deepEqual(
      h.snapshots.at(-1)!.selection,
      { t: "conversation", chatId: a },
      "the snapshot projection says the same thing",
    );
    // Re-activating the retired child fails closed at the membership gate.
    assert.equal(h.coordinator.activateChild(a, "c2"), false);
  });
});


// 21-05 (ATTN-04, T-21-03): child unread flagging on the child-change seam
// and the strict displayed-child clearing predicate. The fake child node
// below carries ONLY the ChildViewState slots the coordinator touches.
describe("agentOverviewCoordinator child unread (21-05, ATTN-04)", () => {
  type FakeChildNode = {
    childId: string;
    viewState(): { unreadMarker?: string | null };
    setViewState(patch: Partial<{ unreadMarker?: string | null }>): void;
  };

  const rows = (): TreeRowIn[] => [
    { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
    { childId: "c2", parentSessionId: "root", announcementOrder: 2 },
  ];

  function addTreeChat(h: Harness, input: TreeRowIn[] = rows()): { chatId: string; nodes: FakeChildNode[] } {
    const chat = makeChat();
    chat.tree = input;
    const nodes: FakeChildNode[] = input.map((r) => {
      let view: { unreadMarker?: string | null } = {};
      return {
        childId: r.childId,
        viewState: () => view,
        setViewState: (patch) => { view = { ...view, ...patch }; },
      };
    });
    // Production parity: chatAggregate's tree join derives each row's unread
    // from the node's viewState slot — the fake mirrors that derivation so
    // the snapshot carries the flag.
    Object.assign(chat, {
      childNodes: () => nodes.map((n) => ({
        childId: n.childId,
        viewState: n.viewState,
        setViewState: n.setViewState,
      })),
      subagentTree: () => ({
        rootChatId: "root",
        groups: [{
          parentSessionId: "root",
          rows: chat.tree!.map((r) => ({
            ...treeRowOf(r),
            unread: nodes.find((n) => n.childId === r.childId)!.viewState().unreadMarker !== undefined,
          })),
        }],
      }),
    });
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return { chatId, nodes };
  }

  const change = (h: Harness, chatId: string, childId: string) =>
    h.seams.get(chatId)!.onSubagentsChange!({ rootChatId: chatId, childId });

  it("a child change while the child is NOT displayed flags unreadMarker on that child only; the row dot + descendantSummary count it exactly once", () => {
    const h = harness();
    const { chatId, nodes } = addTreeChat(h);
    change(h, chatId, "c1");
    assert.equal(nodes[0]!.viewState().unreadMarker, null, "flagged without an anchor item");
    assert.equal(nodes[1]!.viewState().unreadMarker, undefined, "the sibling is untouched");
    // The next snapshot rides the flag: unread row + exactly one summary unit.
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    assert.equal(card.children!.find((r) => r.childId === "c1")!.unread, true);
    assert.equal(card.children!.find((r) => r.childId === "c2")!.unread, false);
    assert.equal(card.descendantSummary, "1 with new activity", "no double count in the summary");
  });

  it("the same change while THAT child is the displayed target flags nothing (displayed children never re-flag)", () => {
    const h = harness({ isDisplayed: (chatId, childId) => childId === "c1" });
    const { chatId, nodes } = addTreeChat(h);
    h.coordinator.activateChild(chatId, "c1");
    change(h, chatId, "c1");
    assert.equal(nodes[0]!.viewState().unreadMarker, undefined, "no flag while displayed");
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    assert.equal(card.descendantSummary, undefined, "nothing to summarize");
  });

  it("mark all read clears every chat and subagent, displayed or not, until the next change", () => {
    const h = harness({ isDisplayed: () => false });
    const { chatId, nodes } = addTreeChat(h);
    const other = addTreeChat(h);
    change(h, chatId, "c1");
    change(h, other.chatId, "c2");
    h.coordinator.display().flagUnread(chatId, "i1");
    assert.deepEqual(h.coordinator.markAllRead(), [chatId], "only the root with a mark is named");
    assert.equal(anyUnread(h.snapshots.at(-1)!.cards), false);
    change(h, chatId, "c1");
    assert.equal(nodes[0]!.viewState().unreadMarker, null, "new activity flags again");
  });

  it("child unread clears ONLY under the strict displayed-child predicate — root viewing/expanding and markDisplayed never clear it (ATTN-04)", () => {
    let displayedChild: string | undefined;
    const h = harness({
      isDisplayed: (chatId, childId) => displayedChild !== undefined && childId === displayedChild,
    });
    const { chatId, nodes } = addTreeChat(h);
    change(h, chatId, "c1");
    change(h, chatId, "c2");
    // Viewing the root (activation + markDisplayed) clears NOTHING.
    h.coordinator.activate(chatId, "overview");
    const firstUnseen = h.coordinator.markDisplayed(chatId);
    assert.ok(firstUnseen !== null, "root unread clearing is a separate path");
    assert.equal(nodes[0]!.viewState().unreadMarker, null, "root display never clears child unread");
    assert.equal(nodes[1]!.viewState().unreadMarker, null);
    // Expansion toggling never clears either.
    h.coordinator.toggleExpand(chatId, "c1");
    assert.equal(nodes[0]!.viewState().unreadMarker, null);
    // Displaying c1 clears ONLY c1.
    displayedChild = "c1";
    h.coordinator.activateChild(chatId, "c1"); // the child becomes the displayed target
    h.coordinator.markChildDisplayed(chatId, "c1");
    assert.equal(nodes[0]!.viewState().unreadMarker, undefined, "c1's unread slot is deleted");
    assert.equal(nodes[1]!.viewState().unreadMarker, null, "the sibling keeps its unread");
    // The clear drops the row dot + summary on the next publish.
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    assert.equal(card.children!.find((r) => r.childId === "c1")!.unread, false);
    assert.equal(card.descendantSummary, "1 with new activity", "c2 still unread — one unit");
  });

  it("markChildDisplayed on a non-member child is inert; the coordinator never routes child clearing through markDisplayed", () => {
    const h = harness();
    const { chatId, nodes } = addTreeChat(h);
    change(h, chatId, "c1");
    assert.equal(h.coordinator.markChildDisplayed(chatId, "cX"), false, "unannounced child: zero effects");
    assert.equal(nodes[0]!.viewState().unreadMarker, null, "the unread flag survives");
  });

  it("markChildDisplayed clears a nested grandchild's unread and leaves its ancestor and sibling untouched", () => {
    let displayedChild: string | undefined;
    const h = harness({
      isDisplayed: (chatId, childId) => displayedChild !== undefined && childId === displayedChild,
    });
    const nested: TreeRowIn[] = [
      { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
      {
        childId: "c2", parentSessionId: "c1-s", announcementOrder: 2,
        depth: 2, ancestorTitles: ["Child c1"], ancestorIds: ["c1"],
      },
      { childId: "c3", parentSessionId: "root", announcementOrder: 3 },
    ];
    const { chatId, nodes } = addTreeChat(h, nested);
    change(h, chatId, "c1");
    change(h, chatId, "c2");
    change(h, chatId, "c3");
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    assert.deepEqual(
      descendantAttentionFromRows(card.children!).map((n) => [n.childId, (n.children ?? []).map((k) => k.childId)]),
      [["c1", ["c2"]], ["c3", []]],
      "the fixture produces nested descendant attention",
    );
    displayedChild = "c2";
    h.coordinator.activateChild(chatId, "c2");
    h.coordinator.markChildDisplayed(chatId, "c2");
    assert.equal(nodes[1]!.viewState().unreadMarker, undefined, "nested c2's unread slot is deleted");
    assert.equal(nodes[0]!.viewState().unreadMarker, null, "ancestor c1 keeps its unread");
    assert.equal(nodes[2]!.viewState().unreadMarker, null, "sibling c3 keeps its unread");
    const after = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    assert.equal(after.children!.find((r) => r.childId === "c2")!.unread, false);
    assert.equal(after.children!.find((r) => r.childId === "c1")!.unread, true);
    assert.equal(after.descendantSummary, "2 with new activity", "the cleared nested child drops out of the summary");
  });
});

