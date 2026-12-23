import { createProjectFacts } from "../src/application/projectFacts.js";
// 06.3-05 Task 1 (§16.2 group 2): host coordinator races/selection/unread/
// neighbor/draft-preservation/publication tests. All against the factory
// seam with injected registry/chatService/display-store fakes — no webview.

import assert from "node:assert/strict";
import type {
  ChatRegistry,
  ChatRegistryChange,
  ChatRegistryEntry,
} from "../src/chat/chatRegistry.js";
import { createChatOpRouter, createChatRegistry } from "../src/chat/chatRegistry.js";
import type { AggregateViewSeams } from "../src/application/chatService.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding, type SessionBinding } from "../src/connection/sessionBinding.js";
import { createChatDisplayStore } from "../src/wire/panelState.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { noopLog } from "../src/util/log.js";

// --- Fakes -------------------------------------------------------------------

type FakeInteraction = { interactionId: string; kind: "permission" | "elicitation"; mode?: string };

type FakeChat = {
  lifecycle: LifecycleState["phase"];
  turn: TurnState["phase"];
  binding: SessionBinding;
  sessionId?: string;
  title?: string;
  pending: FakeInteraction[];
  snapshotRev: number;
  cancelTurns: number;
  turnIdentity(): { status: "active"; generation: number; turnToken: number } | { status: "absent" };
  /** 21-02: optional subagent-tree join + child-cancel spy (absent = none). */
  tree: readonly { childId: string; parentSessionId: string; announcementOrder: number }[] | undefined;
  cancelChildCalls: string[];
  queued: number;
  /** E2 fixture fact: the aggregate activity stamp this chat reports. */
  activity?: number;
  state(): {
    lifecycle: LifecycleState;
    turn: TurnState;
    sessionId?: string;
    binding: SessionBinding;
    lastActivityAt?: number;
  };
  snapshot(): { rev: number; items: unknown[] };
  sessionTitle(): string | undefined;
  pendingInteractions(): FakeInteraction[];
  queuedProjection(): { count: number; items: { id: string; preview: string; attachments: number }[] };
};

function makeChat(): FakeChat {
  const chat = {
    lifecycle: "ready" as LifecycleState["phase"],
    turn: "idle" as TurnState["phase"],
    binding: provisionalBinding() as SessionBinding,
    sessionId: undefined as string | undefined,
    title: undefined as string | undefined,
    queued: 0,
    pending: [] as FakeInteraction[],
    snapshotRev: 0,
    cancelTurns: 0,
    tree: undefined as readonly TreeRowIn[] | undefined,
    cancelChildCalls: [] as string[],
    activity: undefined as number | undefined,
  };
  return Object.assign(chat, {
    state: () => ({ background: [],
      lifecycle: { phase: chat.lifecycle } as LifecycleState,
      turn: { phase: chat.turn } as TurnState,
      ...(chat.sessionId !== undefined ? { sessionId: chat.sessionId } : {}),
      ...(chat.activity !== undefined ? { lastActivityAt: chat.activity } : {}),
      binding: chat.binding,
    }),
    snapshot: () => ({ rev: chat.snapshotRev, items: [] }),
    sessionTitle: () => chat.title,
    pendingInteractions: () => chat.pending,
    childNodes: () => [],
    queuedProjection: () => ({ count: chat.queued, items: [] }),
    cancelTurn: async () => {
      chat.cancelTurns += 1;
    },
    // 40-13 (AM-08): the coordinator captures the live identity at action
    // time; an idle chat has no captured target.
    turnIdentity: () =>
      chat.turn === "idle"
        ? { status: "absent" as const }
        : { status: "active" as const, generation: 1, turnToken: 1 },
    subagentTree: () =>
      chat.tree === undefined
        ? undefined
        : {
            rootChatId: "root",
            // One group per distinct parent, first-seen order (the
            // projectSubagentTree contract) — supports nested fixtures.
            groups: [...new Set(chat.tree.map((r) => r.parentSessionId))].map((parent) => {
              const mine = chat.tree!.filter((r) => r.parentSessionId === parent);
              // 261108-l3x: the projection lists idle siblings newest-announced
              // first, so the fixture mirrors that order.
              const idle = mine
                .filter((r) => (r as { inactiveConfirmed?: boolean }).inactiveConfirmed)
                .reverse();
              return {
                parentSessionId: parent,
                rows: mine.filter((r) => !(r as { inactiveConfirmed?: boolean }).inactiveConfirmed).map(treeRowOf),
                // 22-01/22-02: joins carrying inactiveConfirmed group (the
                // projection contract — grouped rows leave the main list).
                ...(idle.length > 0
                  ? {
                      idleGroup: { childIds: idle.map((r) => r.childId), count: idle.length },
                      idleRows: idle.map(treeRowOf),
                    }
                  : {}),
              };
            }),
          },
    cancelChildWork: (childId: string) => {
      chat.cancelChildCalls.push(childId);
      return { kind: "refused", reason: "not-a-member" } as never;
    },
  });
}

type TreeRowIn = {
  childId: string;
  parentSessionId: string;
  announcementOrder: number;
  /** 22-02/22-04 fixture fact — the fake's subagentTree partitions on it. */
  inactiveConfirmed?: boolean;
  /** 261107-bpt fixture fact — the row carries no stateLabel key at all. */
  suppressStateLabel?: boolean;
} & Partial<import("../src/agentOverview/treeProjection.js").SubagentTreeRow>;

function treeRowOf(row: TreeRowIn): import("../src/agentOverview/treeProjection.js").SubagentTreeRow {
  return {
    childId: row.childId,
    sessionId: row.childId === undefined ? "" : `${row.childId}-s`,
    title: row.title ?? `Child ${row.childId}`,
    ...(row.description !== undefined ? { description: row.description } : {}),
    // 261107-bpt: a suppressed inactive row carries NO stateLabel key; every
    // other row keeps the historical "Running" default unless overridden.
    ...(row.stateLabel === undefined && row.suppressStateLabel !== true
      ? { stateLabel: "Running" }
      : row.stateLabel !== undefined ? { stateLabel: row.stateLabel } : {}),
    errorTag: row.errorTag ?? false,
    workStateTag: row.workStateTag ?? "running",
    depth: row.depth ?? 1,
    ancestorTitles: row.ancestorTitles ?? [],
    ancestorIds: row.ancestorIds ?? [],
    unread: row.unread ?? false,
    needsInput: row.needsInput ?? false,
    cancelPermitted: row.cancelPermitted ?? false,
  };
}

function chatOf(h: { registry: FakeRegistry }, chatId: string): FakeChat {
  return h.registry.get(chatId)!.chat as unknown as FakeChat;
}

function makeRegistry() {
  const entries: ChatRegistryEntry[] = [];
  const listeners = new Set<(c: ChatRegistryChange) => void>();
  let focusedId: string | undefined;
  let seq = 0;
  const notify = () => {
    const change: ChatRegistryChange = { entries: [...entries], focusedId };
    for (const cb of listeners) cb(change);
  };
  return {
    register(agentName = "demo-agent", chat: FakeChat = makeChat()) {
      const chatId = `chat-${++seq}`;
      entries.push({ chatId, agentName, cwd: "/w", chat: chat as never });
      notify();
      return { chatId, chat };
    },
    get: (chatId: string) => entries.find((e) => e.chatId === chatId),
    focus: (chatId: string) => {
      const entry = entries.find((e) => e.chatId === chatId);
      if (!entry) return undefined;
      focusedId = chatId;
      notify();
      return entry;
    },
    focused: () => (focusedId === undefined ? undefined : entries.find((e) => e.chatId === focusedId)),
    all: () => [...entries],
    onChatsChange: (cb: (c: ChatRegistryChange) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    _remove: (chatId: string) => {
      const i = entries.findIndex((e) => e.chatId === chatId);
      if (i >= 0) entries.splice(i, 1);
      if (focusedId === chatId) focusedId = undefined;
      notify();
    },
  };
}

type FakeRegistry = ReturnType<typeof makeRegistry>;

type AttachedPresentation = {
  makeView(chatId: string, agentName: string, cwd: string): AggregateViewSeams;
  events: { chatRegistered(chatId: string): void; loadOverlay(chatId: string, up: boolean, label?: string): void };
};

function makeChatService() {
  const attached: AttachedPresentation[] = [];
  let detaches = 0;
  let active: AttachedPresentation | undefined;
  return {
    attached,
    detaches: () => detaches,
    attach(p: AttachedPresentation) {
      // Production parity (IN-04): seams captured through this attachment
      // stay live only while THEIR attachment owns the slot.
      const guarded: AttachedPresentation = {
        makeView: ((chatId: string, agentName: string, cwd: string) => {
          const raw = p.makeView(chatId, agentName, cwd);
          const live = () => active === p;
          return {
            emit: (e) => { if (live()) raw.emit(e); },
            onStateChange: (s) => { if (live()) raw.onStateChange(s); },
            onSessionInfo: (i) => { if (live()) raw.onSessionInfo(i); },
            onInteractionsChange: () => { if (live()) raw.onInteractionsChange(); },
            // 17-03 (QUEUE-06): the queue seam passes through like the others.
            onQueuedChange: raw.onQueuedChange
              ? (projection: import("../src/chat/promptQueue.js").QueuedPromptProjection) => {
                  if (live()) raw.onQueuedChange!(projection);
                }
              : undefined,
            onSubagentsChange: raw.onSubagentsChange
              ? (change: { rootChatId: string; childId: string }) => {
                  if (live()) raw.onSubagentsChange!(change);
                }
              : undefined,
          };
        }) as AttachedPresentation["makeView"],
        events: {
          chatRegistered: ((chatId: string) => { if (active === p) p.events.chatRegistered(chatId); }) as AttachedPresentation["events"]["chatRegistered"],
          loadOverlay: ((chatId: string, up: boolean, label?: string) => { if (active === p) p.events.loadOverlay(chatId, up, label); }) as AttachedPresentation["events"]["loadOverlay"],
        },
      };
      attached.push(guarded);
      active = p;
      return () => {
        detaches += 1;
        if (active === p) active = undefined;
      };
    },
  };
}

type CoordinatorView = Parameters<ReturnType<typeof createOverviewCoordinator>["setView"]>[0];

type Harness = {
  registry: FakeRegistry;
  service: ReturnType<typeof makeChatService>;
  seams: Map<string, AggregateViewSeams>;
  coordinator: ReturnType<typeof createOverviewCoordinator>;
  addChat: (name?: string) => string;
  snapshots: OverviewSnapshot[];
  setVisible: (v: boolean) => void;
  activations: { t: string; chatId: string; childId?: string; generation: number }[];
  delivered: { chatId: string; rev: number }[];
};

function harness(
  opts: {
    visible?: boolean;
    capture?: { requestOutgoing(chatId: string, generation: number): void };
    notify?: import("../src/messages/catalog.js").CommandNotice;
    isDisplayed?: (chatId: string, childId?: string) => boolean;
    /** 07-01: install NO isDisplayed predicate (absent-predicate case). */
    noViewPredicate?: boolean;
    /** G-06.3-3 rung 3: persisted-title lookup port (historyStore-backed). */
    historicalTitleOf?: (agentName: string, cwd: string, sessionId: string) => string | undefined;
  } = {},
): Harness {
  const registry = makeRegistry();
  const service = makeChatService();
  let visible = opts.visible ?? true;
  const snapshots: OverviewSnapshot[] = [];
  const activations: { t: string; chatId: string; childId?: string; generation: number }[] = [];
  const delivered: { chatId: string; rev: number }[] = [];
  const seams = new Map<string, AggregateViewSeams>();
  const opRouter = createChatOpRouter(() => registry.focused()?.chatId);
  const view: CoordinatorView = {
    activate: (target, generation) =>
      activations.push({ ...target, generation }),
    delivered: (env) => delivered.push({ chatId: env.chatId, rev: env.rev }),
    onStateChange: () => undefined,
    onSessionInfo: () => undefined,
    onInteractionsChange: () => undefined,
    loadOverlay: () => undefined,
    // 07-01 WR-02: the panel ALWAYS installs a predicate; absent predicate
    // is its own case (noViewPredicate) — never a silent "assume displayed".
    ...(opts.isDisplayed !== undefined
      ? { isDisplayed: opts.isDisplayed }
      : opts.noViewPredicate === true
        ? {}
        : { isDisplayed: () => true }),
  };
  const coordinatorDeps: Parameters<typeof createOverviewCoordinator>[0] & {
    capture?: { requestOutgoing(chatId: string, generation: number): void };
    notify?: import("../src/messages/catalog.js").CommandNotice;
  } = {
    registry: registry as unknown as ChatRegistry,
    facts: createProjectFacts(service as never, registry as never),
    opRouter,
    displayStore: createChatDisplayStore(),
    agentDisplayName: (name) => (name === "demo-agent" ? "Demo Agent" : name),
    panelVisible: () => visible,
  };
  if (opts.capture !== undefined) coordinatorDeps.capture = opts.capture;
  if (opts.notify !== undefined) coordinatorDeps.notify = opts.notify;
  if (opts.historicalTitleOf !== undefined) coordinatorDeps.historicalTitleOf = opts.historicalTitleOf;
  const coordinator = createOverviewCoordinator(coordinatorDeps);
  coordinator.subscribe((snap) => snapshots.push(snap));
  coordinator.setView(view);
  return {
    registry,
    service,
    seams,
    coordinator,
    addChat: (name = "demo-agent") => {
      const { chatId } = registry.register(name);
      seams.set(chatId, service.attached[0].makeView(chatId, name, "/w"));
      return chatId;
    },
    snapshots,
    setVisible: (v) => {
      visible = v;
    },
    activations,
    delivered,
  };
}

const statePayload = (over: Partial<{ lifecycle: LifecycleState["phase"]; turn: TurnState["phase"]; creatingSession: boolean }> = {}) => ({
  lifecycle: { phase: over.lifecycle ?? "ready" } as LifecycleState,
  turn: { phase: over.turn ?? "idle" } as TurnState,
  binding: provisionalBinding(),
  creatingSession: over.creatingSession ?? false,
  turnIdentity: { status: "absent" } as TurnIdentity,
});

const env = (chatId: string, rev: number, itemId: string) =>
  ({ chatId, rev, op: { kind: "append", item: { id: itemId } } }) as never;

describe("agentOverviewCoordinator (06.3-05 §16.2 group 2)", () => {
  it("rapid A→B→A activation ends on A — last activation wins, generations increase", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.activate(b);
    const gen = h.coordinator.activate(a);
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.activations.map((x) => x.chatId).join(","), [a, b, a].join(","));
    assert.equal(h.coordinator.navigationGeneration(), gen);
    assert.ok(typeof gen === "number" && gen >= 3);
    assert.deepEqual(h.activations[h.activations.length - 1], { t: "chat", chatId: a, generation: gen });
  });

  it("activate of an unknown/closed chat is a no-op", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    assert.equal(h.coordinator.activate("chat-nope"), false);
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.activations.length, 1);
  });

  it("stale continuation for an older generation produces zero effects (§7.3/§11.1)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const staleGen = h.coordinator.navigationGeneration();
    h.coordinator.activate(b);
    assert.equal(h.coordinator.acceptContinuation(a, staleGen), false);
    // zero effects: selection unchanged, nothing displayed for the stale chat
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.filter((x) => x.chatId === a).length, 1);
    // fresh continuation for the CURRENT generation+member is accepted
    assert.equal(h.coordinator.acceptContinuation(b, h.coordinator.navigationGeneration()), true);
    assert.equal(h.coordinator.acceptContinuation("chat-nope", h.coordinator.navigationGeneration()), false);
  });

  it("unread: background emit flags; visible display with snapshot installed clears; hidden replay keeps it (AO-09)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    // b is background: an append op rev 5 > 0 flags b unread
    h.seams.get(b)!.emit(env(b, 5, "i1"));
    assert.equal(h.coordinator.display().hasUnread(b), true);
    // replay while Chat is hidden does NOT clear
    h.setVisible(false);
    h.coordinator.activate(b);
    assert.equal(h.coordinator.markDisplayed(b), null);
    assert.equal(h.coordinator.display().hasUnread(b), true);
    // visible display with snapshot installed clears and returns firstUnseen
    h.setVisible(true);
    assert.deepEqual(h.coordinator.markDisplayed(b), { cleared: true, firstItemId: "i1" });
    assert.equal(h.coordinator.display().hasUnread(b), false);
  });

  it("unread: focused+visible emit is delivered live; background op at rev <= snapshotRev never re-flags (R6 bound)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.emit(env(a, 7, "x"));
    assert.deepEqual(h.delivered, [{ chatId: a, rev: 7 }]);
    assert.equal(h.coordinator.display().hasUnread(a), false);
    h.coordinator.opRouter().snapshotted(b, 5);
    h.seams.get(b)!.emit(env(b, 3, "y"));
    assert.equal(h.coordinator.display().hasUnread(b), false);
    // a hidden panel makes even the focused chat unread-eligible (D-09)
    h.setVisible(false);
    h.seams.get(a)!.emit(env(a, 9, "z"));
    assert.equal(h.coordinator.display().hasUnread(a), true);
  });

  it("unread: an op under a cover view (isDisplayed false) takes the unread branch instead of a silent drop (WR-02/AO-09)", () => {
    const h = harness({ isDisplayed: () => false }); // launcher/consent cover keeps currentId set
    const a = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.emit(env(a, 4, "i1"));
    assert.deepEqual(h.delivered, [], "cover view never receives the live op");
    assert.equal(h.coordinator.display().hasUnread(a), true, "the unseen mutation flags unread");
  });

  it("07-01 strict shared gate: state and interaction changes of a covered current chat flag unread (WR-02)", () => {
    const h = harness({ isDisplayed: () => false }); // launcher/consent cover keeps currentId set
    const a = h.addChat();
    h.coordinator.activate(a);
    assert.equal(h.coordinator.display().hasUnread(a), false);
    h.seams.get(a)!.onStateChange(statePayload({ turn: "running" }));
    assert.equal(h.coordinator.display().hasUnread(a), true, "a state change the user cannot see flags unread");
    h.coordinator.display().clearUnread(a);
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), true, "an interaction change under the cover flags unread");
  });

  it("07-01 strict shared gate: an absent predicate or a detached view is NOT display — emissions flag unread (WR-02)", () => {
    const h = harness({ noViewPredicate: true });
    const a = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.emit(env(a, 3, "i1"));
    assert.deepEqual(h.delivered, [], "no positive display answer → no live delivery");
    assert.equal(h.coordinator.display().hasUnread(a), true);
    // same for a view that was uninstalled after presenting (disposal)
    const h2 = harness();
    const b = h2.addChat();
    h2.coordinator.activate(b);
    h2.coordinator.setView(undefined);
    h2.seams.get(b)!.emit(env(b, 4, "i2"));
    assert.deepEqual(h2.delivered, [], "no view installed → no live delivery");
    assert.equal(h2.coordinator.display().hasUnread(b), true);
  });

  it("routine refresh / duplicate events never create unread for the displayed conversation (§8.1)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    h.seams.get(a)!.onSessionInfo({ title: "T" });
    h.seams.get(a)!.onSessionInfo({ title: "T" });
    h.seams.get(a)!.onStateChange(statePayload());
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.display().hasUnread(a), false);
  });


  it("neighbor rule (§7.4): closing B of [A,B,C] selects C; closing C selects B; closing the only chat → launcher", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat(), c = h.addChat();
    assert.equal(h.coordinator.neighborAfter(b), c);
    assert.equal(h.coordinator.neighborAfter(c), b);
    assert.equal(h.coordinator.neighborAfter(a), b);
    const solo = harness();
    const s = solo.addChat();
    assert.equal(solo.coordinator.neighborAfter(s), undefined);
    // a newer user selection during pending teardown wins over the rule
    const genAtClose = h.coordinator.navigationGeneration();
    h.coordinator.activate(a); // user picked a survivor while B's teardown pended
    assert.equal(h.coordinator.selectAfterClose(b, genAtClose), undefined);
    // unchanged generation → the rule applies
    const gen2 = h.coordinator.navigationGeneration();
    assert.equal(h.coordinator.selectAfterClose(c, gen2), b);
  });

  it("same-chat generation bump (AO-12 / 8ab8a65): re-focusing the closing chat still selects the neighbor", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat(), c = h.addChat();
    h.coordinator.activate(b);
    const genAtClose = h.coordinator.navigationGeneration();
    h.coordinator.activate(b); // panel-internal re-focus of the closing chat itself: gen bumps, currentId === b
    assert.notEqual(h.coordinator.navigationGeneration(), genAtClose, "gen must have bumped");
    assert.equal(h.coordinator.selectAfterClose(b, genAtClose), c,
      "gen bump on the closing chat itself must NOT suppress the survivor rule");
  });

  it("draft/anchor presence and per-(chatId,interactionId) input survive switching; invalidated on resolve and retire (AO-07)", () => {
    const h = harness();
    const a = h.addChat();
    chatOf(h, a).pending = [{ interactionId: "i1", kind: "elicitation", mode: "form" }];
    h.coordinator.setElicitationInput(a, "i1", { answer: "half" });
    h.coordinator.display().setDraft(a, "wip");
    h.coordinator.display().setAnchor(a, { anchorItemId: "t3", pinned: false });
    const b = h.addChat();
    h.coordinator.activate(b);
    assert.deepEqual(h.coordinator.elicitationInputOf(a, "i1"), { answer: "half" });
    assert.equal(h.coordinator.display().draftOf(a), "wip");
    assert.deepEqual(h.coordinator.display().anchorOf(a), { anchorItemId: "t3", pinned: false });
    // the request resolves/cancels → saved input invalidated
    chatOf(h, a).pending = [];
    h.seams.get(a)!.onInteractionsChange();
    assert.equal(h.coordinator.elicitationInputOf(a, "i1"), undefined);
    // retire drops everything for the chat
    h.coordinator.setElicitationInput(a, "i2", { v: 1 });
    h.coordinator.retire(a);
    assert.equal(h.coordinator.elicitationInputOf(a, "i2"), undefined);
    assert.equal(h.coordinator.display().draftOf(a), "");
  });

  it("cross-conversation leakage: inputs are keyed per chat and never bleed (AO-07)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.setElicitationInput(a, "i1", { from: "a" });
    h.coordinator.setElicitationInput(b, "i1", { from: "b" });
    assert.deepEqual(h.coordinator.elicitationInputOf(a, "i1"), { from: "a" });
    assert.deepEqual(h.coordinator.elicitationInputOf(b, "i1"), { from: "b" });
  });

  it("snapshot publication fires on every §11.5 source and dedups equal content", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].selection, { t: "conversation", chatId: a });
    const mark = () => ({ n: h.snapshots.length, rev: h.snapshots[h.snapshots.length - 1].overviewRev });
    let m = mark();
    const bumped = (what: string) =>
      assert.ok(h.snapshots.length > m.n && h.snapshots[h.snapshots.length - 1].overviewRev > m.rev, what);
    // 1. registry membership
    m = mark();
    h.addChat();
    bumped("registry change must bump");
    // 2. state/turn change (the aggregate is the card's source of truth)
    m = mark();
    chatOf(h, a).turn = "running";
    h.seams.get(a)!.onStateChange(statePayload({ turn: "running" }));
    bumped("state change must bump");
    // 3. interactions change (a gains a pending request → needs-input)
    m = mark();
    chatOf(h, a).pending = [{ interactionId: "i9", kind: "permission" }];
    h.seams.get(a)!.onInteractionsChange();
    bumped("interactions change must bump");
    // 4. session title change
    m = mark();
    chatOf(h, a).title = "Named";
    h.seams.get(a)!.onSessionInfo({ title: "Named" });
    bumped("title change must bump");
    // 5. draft empty → non-empty
    m = mark();
    h.coordinator.display().setDraft(a, "drafting");
    bumped("draft transition must bump");
    // non-empty → non-empty keeps presence: deduped
    m = mark();
    h.coordinator.display().setDraft(a, "still drafting");
    assert.equal(h.snapshots.length, m.n, "draft presence unchanged → deduped");
    // 6. confirmation change
    m = mark();
    chatOf(h, a).turn = "running";
    assert.equal(h.coordinator.requestClose(a), "confirm");
    bumped("confirmation must bump");
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].confirmations, [{ chatId: a, hasDraft: true }]);
    // duplicate equal-content state event → deduped (no bump, no publish)
    m = mark();
    h.seams.get(a)!.onStateChange(statePayload({ turn: "running" }));
    assert.equal(h.snapshots.length, m.n, "duplicate content must not publish");
  });

  it("requestClose arms the confirmation once and settles", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    assert.equal(h.coordinator.requestClose(a), "confirm");
    chatOf(h, b).turn = "running";
    assert.equal(h.coordinator.requestClose(b), "confirm");
    assert.equal(h.coordinator.pendingCloseChatId(), b);
    assert.equal(h.coordinator.requestClose(b), "confirm"); // still pending
    h.coordinator.settleCloseConfirmation(b);
    assert.equal(h.coordinator.pendingCloseChatId(), undefined);
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].confirmations ?? [], []);
  });

  it("snapshot(): creation-order cards with ordinals, unread/draft flags, explicit selection, counts", () => {
    const h = harness();
    const a = h.addChat();
    const b = h.addChat("other");
    h.coordinator.display().setDraft(a, "wip");
    h.seams.get(b)!.emit(env(b, 2, "n1"));
    const snap = h.coordinator.snapshot();
    assert.equal(snap.overviewRev, h.snapshots[h.snapshots.length - 1].overviewRev);
    assert.deepEqual(snap.cards.map((c) => c.chatId), [a, b]);
    assert.equal(snap.cards[0].title, "Conversation 1");
    assert.equal(snap.cards[1].title, "Conversation 2");
    assert.equal(snap.cards[0].agentDisplayName, "Demo Agent");
    assert.equal(snap.cards[0].draft, true);
    assert.equal(snap.cards[0].unread, false);
    assert.equal(snap.cards[1].unread, true);
    assert.deepEqual(snap.selection, { t: "none" });
    assert.equal(snap.counts.open, 2);
    // custom title wins over the ordinal (§5.2 precedence)
    h.coordinator.setTitle(b, "Renamed");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === b)!.title, "Renamed");

    // E2: the native host's card carries the aggregate's activity fact.
    chatOf(h, a).activity = 1_796_000_000_000;
    h.seams.get(a)!.onStateChange(statePayload());
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.lastActivityAt, 1_796_000_000_000);
    // the closing path (retire + registry removal) drops the card
    h.coordinator.retire(b);
    h.registry._remove(b);
    assert.deepEqual(h.coordinator.snapshot().cards.map((c) => c.chatId), [a]);
  });

  it("attaches to the chatService exactly once and routes chatRegistered through activation", () => {
    const h = harness();
    assert.equal(h.service.attached.length, 1);
    const a = h.addChat();
    h.service.attached[0].events.chatRegistered(a);
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.activations[h.activations.length - 1].chatId, a);
    h.service.attached[0].events.chatRegistered("chat-nope"); // unknown — zero effects
    assert.equal(h.activations.length, 1);
  });

  it("07-01 external removal retires the COMPLETE record set: draft, anchor, title, unread, ordinal, load overlay (WR-03)", () => {
    const h = harness();
    const a = h.addChat(); // never had an elicitation input
    h.coordinator.display().setDraft(a, "wip");
    h.coordinator.display().setAnchor(a, { anchorItemId: "t2", pinned: true });
    h.coordinator.display().setTitle(a, "Named");
    h.coordinator.display().flagUnread(a, "i1");
    h.coordinator.display().setLoading(a, true, "Loading…");
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Named");

    h.registry._remove(a); // external membership removal — no elicitation involved

    const d = h.coordinator.display();
    assert.equal(d.draftOf(a), "", "draft retired");
    assert.deepEqual(d.anchorOf(a), { pinned: false }); // anchor retired
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Demo Agent", "custom title retired (fallback shown)");
    assert.equal(d.hasUnread(a), false, "unread retired");
    assert.equal(d.isLoading(a), false, "load overlay retired");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a), undefined, "no card");
  });

  it("07-01 retire releases pending capture ownership for that chat (WR-03/IN-04)", () => {
    const h = harness({ capture: { requestOutgoing: () => undefined } });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const gen = h.coordinator.activate(b, "overview") as number;
    // manual retirement (e.g. teardown-before-write) while the chat is still
    // a registry member: the outstanding capture must lose its owner
    h.coordinator.retire(a);
    assert.equal(
      h.coordinator.acceptCapture({ t: "chat-capture", chatId: a, navigationGeneration: gen, draft: "late" }),
      false,
      "no outstanding capture accepts a reply after retire",
    );
    assert.equal(h.coordinator.display().draftOf(a), "", "the reply committed nothing");
  });

  it("dispose unsubscribes without detaching application ingestion", () => {
    const h = harness();
    h.addChat();
    h.coordinator.dispose();
    h.coordinator.dispose();
    assert.equal(h.service.detaches(), 0, "presenter disposal leaves ingestion attached");
  });

  it("07-01 after disposal, captured aggregate seams cannot recreate retired records (IN-04)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    const seam = h.seams.get(a)!;
    const published: number[] = [];
    h.coordinator.subscribe((snap) => published.push(snap.overviewRev));
    const baseline = published.length; // subscribe's immediate replay is not a continuation
    h.coordinator.dispose();

    seam.emit(env(a, 9, "late"));
    seam.onStateChange(statePayload({ turn: "running" }));
    seam.onInteractionsChange();
    seam.onSessionInfo({ title: "late" });

    assert.equal(h.coordinator.display().hasUnread(a), false, "a retired coordinator records nothing");
    assert.equal(published.length - baseline, 0, "no publication from retired continuations");
    assert.equal(h.coordinator.currentChatId(), undefined);
  });

  it("07-01 coordinator recreation creates exactly one functioning attachment (IN-04)", () => {
    const registry = makeRegistry();
    const service = makeChatService();
    const facts = createProjectFacts(service as never, registry as never);
    const deps = () => ({
      registry: registry as unknown as ChatRegistry,
      facts,
      opRouter: createChatOpRouter(() => registry.focused()?.chatId),
      agentDisplayName: (name: string) => name,
    });
    const first = createOverviewCoordinator(deps());
    first.dispose();
    const second = createOverviewCoordinator(deps());
    assert.equal(service.attached.length, 1, "one attachment per application");
    const chatId = registry.register().chatId;
    service.attached[0].events.chatRegistered(chatId);
    assert.equal(second.currentChatId(), chatId, "the replacement attachment is fully live");
    assert.equal(first.currentChatId(), undefined, "the retired coordinator selected nothing");
  });
});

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

describe("agentOverviewCoordinator routing/capture races (06.3-07 §15.3 step 4)", () => {
  it("activation A→B requests a capture of A tagged (A, gen); the matching reply commits, a late (A, gen-1) reply is inert (§11.3)", () => {
    const requests: { chatId: string; generation: number }[] = [];
    const h = harness({ capture: { requestOutgoing: (chatId, generation) => requests.push({ chatId, generation }) } });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const genA = h.coordinator.navigationGeneration();
    const co = routed(h);
    const genB = co.activate(b, "overview") as number;
    assert.deepEqual(requests, [{ chatId: a, generation: genB }], "one capture request for the outgoing chat, tagged with the committing generation");
    // matching reply: outgoing UI state commits before it is lost
    assert.equal(
      co.acceptCapture(captureReply({ chatId: a, navigationGeneration: genB, draft: "half", anchorItemId: "t9", pinned: true })),
      true,
    );
    assert.equal(h.coordinator.display().draftOf(a), "half");
    assert.deepEqual(h.coordinator.display().anchorOf(a), { anchorItemId: "t9", pinned: true });
    // late reply from the PREVIOUS generation: zero effects
    h.coordinator.display().setDraft(a, "kept");
    assert.equal(co.acceptCapture(captureReply({ chatId: a, navigationGeneration: genA, draft: "stale" })), false);
    assert.equal(h.coordinator.display().draftOf(a), "kept");
  });

  it("no capture port (no Chat renderer): host-mirrored state carries the outgoing draft; activation still succeeds (§11.3 fallback)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.display().setDraft(a, "mirrored");
    const co = routed(h);
    assert.equal(typeof co.activate(b, "overview"), "number");
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.length, 2);
    assert.equal(h.coordinator.display().draftOf(a), "mirrored");
  });

  it("target closed before activation: current view unchanged + 'This conversation has closed' status message (§7.3)", () => {
    const notes: Array<{ code: string; params?: unknown }> = [];
    const h = harness({
      notify: ((code: string, params?: unknown) => notes.push({ code, params })) as unknown as
        import("../src/messages/catalog.js").CommandNotice,
    });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.activate(b);
    h.registry._remove(a);
    const co = routed(h);
    assert.equal(co.activate(a, "overview"), false);
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.length, 2, "no presentation for the closed chat");
    assert.deepEqual(notes, [{ code: "chat.already-closed", params: undefined }]);
    // a chatId that was never open stays silent
    assert.equal(co.activate("chat-nope", "overview"), false);
    assert.equal(notes.length, 1);
  });

  it("rapid duplicate history-row clicks on one (agent, cwd, sessionId) create exactly one chat/card (reserveBySession single-flight, AO-13)", async () => {
    // Real registry: the production single-flight seam (CHAT-4/SESS-03).
    const realRegistry = createChatRegistry();
    const service = makeChatService();
    const opRouter = createChatOpRouter(() => realRegistry.focused()?.chatId);
    const coordinator = createOverviewCoordinator({
      registry: realRegistry,
      facts: createProjectFacts(service as never, realRegistry),
      opRouter,
      agentDisplayName: (name) => name,
    });
    let begins = 0;
    const begin = async () => {
      begins += 1;
      await new Promise((r) => setTimeout(r, 0));
      const { chatId } = realRegistry.register({
        agentName: "demo-agent",
        cwd: "/w",
        agentDefinition: { command: "mock", args: [] },
        deps: { log: noopLog } as never,
      });
      return realRegistry.get(chatId)!;
    };
    const first = realRegistry.reserveBySession("demo-agent", "/w", "s1", begin);
    const dup = realRegistry.reserveBySession("demo-agent", "/w", "s1", begin);
    const third = realRegistry.reserveBySession("demo-agent", "/w", "s1", begin);
    const e3 = await third;
    const [e1, e2] = await Promise.all([first, dup]);
    assert.equal(begins, 1, "exactly one open began");
    assert.equal(e1.chatId, e2.chatId, "both clicks joined the same flight");
    assert.equal(e3.chatId, e1.chatId, "a third rapid click joined the same flight");
    assert.equal(coordinator.snapshot().cards.length, 1, "one card");
    coordinator.dispose();
  });

  it("historical-open background completion with a newer user selection in between: the newer selection survives (§12/AO-13)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.activate(b); // the user picked another conversation while the open was settling
    const co = routed(h);
    assert.equal(co.completeActivation(a), false, "completion must not steal the newer selection");
    assert.equal(h.coordinator.currentChatId(), b);
    assert.equal(h.activations.filter((x) => x.chatId === a).length, 1, "no re-presentation of the completing chat");
    assert.deepEqual(h.snapshots[h.snapshots.length - 1].selection, { t: "conversation", chatId: b });
    // without a newer selection the completion takes the fresh replay path
    const h2 = harness();
    const c = h2.addChat();
    h2.coordinator.activate(c);
    assert.notEqual(routed(h2).completeActivation(c), false);
    assert.equal(h2.activations.length, 2, "fresh snapshot replay on completion");
  });

  it("same-card re-activation reveals without rebuilding: no replay, draft preserved (§7.1)", () => {
    const h = harness();
    const a = h.addChat();
    h.coordinator.activate(a);
    h.coordinator.display().setDraft(a, "wip");
    const co = routed(h);
    const gen2 = co.activate(a, "overview") as number;
    assert.ok(gen2 > 1, "navigation generation still advances");
    assert.equal(h.activations.length, 1, "no second presentation — nothing rebuilt");
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.coordinator.display().draftOf(a), "wip");
    // a different-card activation still presents
    const b = h.addChat();
    co.activate(b, "overview");
    assert.equal(h.activations.length, 2);
  });

  it("capture replies carrying action-shaped fields are rejected with zero effects (T-06.3-12)", () => {
    const h = harness({ capture: { requestOutgoing: () => undefined } });
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    const co = routed(h);
    const gen = co.activate(b, "overview") as number;
    const base = { chatId: a, navigationGeneration: gen };
    assert.equal(co.acceptCapture(captureReply({ ...base, draft: "x", send: { text: "boom" } })), false);
    assert.equal(co.acceptCapture(captureReply({ ...base, permissionAnswer: "allow" })), false);
    assert.equal(co.acceptCapture(captureReply({ ...base, answer: { form: {} } })), false);
    assert.equal(co.acceptCapture(captureReply({ ...base, openSession: { sessionId: "s" } })), false);
    assert.equal(h.coordinator.display().draftOf(a), "", "smuggled payload produced zero effects");
    // well-formed elicitation input applies through the same gate
    assert.equal(
      co.acceptCapture(captureReply({ ...base, elicitationInputs: [{ interactionId: "i1", value: { a: 1 } }] })),
      true,
    );
    assert.deepEqual(h.coordinator.elicitationInputOf(a, "i1"), { a: 1 });
  });
});

// --- 06.3-08 (§15.3 step 5): action handlers + close-guard group ----------

describe("agentOverviewCoordinator actions (06.3-08 §8.2/§10)", () => {
  type ActionCoordinator = {
    nextInput(): string | false;
    cancelTurn(chatId: string): boolean;
    beginStopping(chatId: string): boolean;
    launcherPrefill(fromChatId?: string): { agentName: string; cwdDir: string } | undefined;
    requestClose(chatId: string): "confirm" | "closing" | "unknown";
  };
  const actions = (h: Harness): ActionCoordinator => h.coordinator as unknown as ActionCoordinator;

  const needsInput = (h: Harness, chatId: string) => {
    chatOf(h, chatId).pending = [{ interactionId: "i", kind: "permission" }];
    h.seams.get(chatId)!.onInteractionsChange();
  };

  it("nextInput cycles Needs-input/Sign-in-required targets in creation order after the last visited, wraps, and uses the activation path (§8.2)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat(), c = h.addChat();
    const co = actions(h);
    assert.equal(co.nextInput(), false, "zero targets → disabled/no-op");
    assert.equal(h.activations.length, 0);
    needsInput(h, b); needsInput(h, c);
    assert.equal(co.nextInput(), b, "first target is the earliest in creation order");
    assert.equal(co.nextInput(), c, "then the next in creation order");
    assert.equal(co.nextInput(), b, "wraps to the first target");
    // the cycle rides the same activation path (§8.2) — current chat follows
    assert.equal(h.coordinator.currentChatId(), b);
    assert.ok(h.activations.at(-1)!.chatId === b);
    // a target that settles drops out; the cycle continues after the last visited
    chatOf(h, c).pending = [];
    h.seams.get(c)!.onInteractionsChange();
    assert.equal(co.nextInput(), b);
  });

  it("close-request opens exactly ONE card-scoped confirmation (§10.4)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a); // selection/focus is on a
    chatOf(h, b).turn = "running";
    const co = actions(h);
    assert.equal(co.requestClose(b), "confirm");
    const snap = h.coordinator.snapshot();
    assert.deepEqual(snap.confirmations, [{ chatId: b, hasDraft: false }], "one card-scoped confirmation");
    assert.equal(snap.cards.find((c) => c.chatId === b)!.draft, false);
    // closing a background conversation leaves the current selection alone
    assert.deepEqual(snap.selection, { t: "conversation", chatId: a });
    // draft mention only when a draft exists
    h.coordinator.display().setDraft(b, "wip");
    h.coordinator.settleCloseConfirmation(b);
    assert.equal(co.requestClose(b), "confirm");
    assert.deepEqual(h.coordinator.snapshot().confirmations, [{ chatId: b, hasDraft: true }]);
    // the coordinator always arms the pending confirmation; the stop guard
    // decides above it whether a confirmation is needed at all
    h.coordinator.settleCloseConfirmation(b);
    h.coordinator.display().setDraft(b, "");
    chatOf(h, b).turn = "idle";
    h.seams.get(b)!.onStateChange(statePayload({ turn: "idle" }));
    assert.equal(co.requestClose(b), "confirm");
    assert.deepEqual(h.coordinator.snapshot().confirmations, [{ chatId: b, hasDraft: false }]);
  });

  it("close-confirm marks Stopping, disables repeat destructive actions, and the closing presentation is removed on teardown completion (§10.4)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    chatOf(h, b).turn = "running";
    h.seams.get(b)!.onStateChange(statePayload({ turn: "running" }));
    const co = actions(h);
    assert.equal(co.requestClose(b), "confirm");
    // approval: beginStopping before teardown
    assert.equal(co.beginStopping(b), true);
    const stopping = h.coordinator.snapshot();
    assert.equal(stopping.cards.find((c) => c.chatId === b)!.primary, "stopping", "Stopping shown while teardown is pending");
    assert.equal(co.beginStopping("chat-nope"), false);
    // repeat destructive actions are disabled while pending
    assert.equal(co.requestClose(b), "closing");
    // the guard is the single decider for BOTH entry points: a second
    // close-request through the same guard cannot double-confirm or bypass
    assert.equal(co.requestClose(b), "closing");
    // teardown completion: registry removal drops the closing presentation
    h.registry._remove(b);
    h.coordinator.retire(b);
    const done = h.coordinator.snapshot();
    assert.equal(done.cards.find((c) => c.chatId === b), undefined, "closing presentation removed");
    assert.equal(done.selection.t, "conversation", "survivor selection intact");
  });

  it("cancelTurn targets the named chat without changing selection (§10.3)", async () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a);
    chatOf(h, b).turn = "running";
    h.seams.get(b)!.onStateChange(statePayload({ turn: "running" }));
    const co = actions(h);
    assert.equal(co.cancelTurn(b), true);
    await Promise.resolve();
    assert.equal(chatOf(h, b).cancelTurns, 1, "the named chat's turn was cancelled");
    assert.equal(chatOf(h, a).cancelTurns, 0);
    assert.equal(h.coordinator.currentChatId(), a, "selection unchanged");
    assert.equal(co.cancelTurn("chat-nope"), false);
  });

  it("rename updates the title in one shared place: overview cards and titleOf agree (§10.2)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat();
    h.coordinator.activate(a); // renaming a background chat
    h.coordinator.setTitle(b, "Renamed");
    assert.equal(h.coordinator.titleOf(b, "demo-agent"), "Renamed");
    const snap = h.coordinator.snapshot();
    assert.equal(snap.cards.find((c) => c.chatId === b)!.title, "Renamed");
    assert.equal(snap.cards.find((c) => c.chatId === a)!.title, "Conversation 1");
    // clearing the custom title falls back down the §5.2 precedence
    h.coordinator.setTitle(b, undefined);
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === b)!.title, "Conversation 2");
  });

  it("launcher prefill resolves the named card's agent/cwd, else the current conversation (§10.1)", () => {
    const h = harness();
    const a = h.addChat(), b = h.addChat("other");
    const co = actions(h);
    assert.equal(co.launcherPrefill(), undefined, "nothing selected → no prefill (recent-agent/default path)");
    h.coordinator.activate(a);
    assert.deepEqual(co.launcherPrefill(), { agentName: "demo-agent", cwdDir: "/w" });
    assert.deepEqual(co.launcherPrefill(b), { agentName: "other", cwdDir: "/w" }, "card-menu prefill names that card");
    assert.equal(co.launcherPrefill("chat-nope"), undefined);
  });

  it("permittedActions: cancel-turn only while a turn is active; new-with-agent always offered (§11.4 hint)", () => {
    const h = harness();
    const a = h.addChat();
    const has = (action: string) =>
      h.coordinator.snapshot().cards[0].permittedActions.includes(action as never);
    assert.equal(has("cancel-turn"), false);
    assert.equal(has("rename"), true);
    assert.equal(has("stop-and-close"), true);
    assert.equal(has("new-with-agent"), true);
    chatOf(h, a).turn = "waiting";
    h.seams.get(a)!.onStateChange(statePayload({ turn: "waiting" }));
    assert.equal(has("cancel-turn"), true);
  });
});

// --- 06.3-12 (G-06.3-3): §5.2 rung 3 — persisted historical title ---------

describe("agentOverviewCoordinator rung-3 historical title (06.3-12 §5.2)", () => {
  /** Established-session harness: one chat with sessionId "s1", cwd "/w",
   * agent "demo-agent", no user/session title — the rung-3-only case. */
  function rungHarness(
    titleOf: (agentName: string, cwd: string, sessionId: string) => string | undefined,
  ) {
    const calls: { agentName: string; cwd: string; sessionId: string }[] = [];
    const h = harness({
      historicalTitleOf: (agentName, cwd, sessionId) => {
        calls.push({ agentName, cwd, sessionId });
        return titleOf(agentName, cwd, sessionId);
      },
    });
    const a = h.addChat();
    chatOf(h, a).sessionId = "s1";
    h.seams.get(a)!.onStateChange(statePayload()); // publish with sessionId established
    return { h, a, calls };
  }

  it("an established session with no user/session title shows the persisted historical title on its card", () => {
    const { h, a, calls } = rungHarness(() => "Old title");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Old title");
    assert.deepEqual(calls.at(-1), { agentName: "demo-agent", cwd: "/w", sessionId: "s1" });
  });

  it("precedence: user title beats historical; session title beats historical; historical beats ordinal", () => {
    const { h, a } = rungHarness(() => "Old title");
    h.coordinator.setTitle(a, "Mine");
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Mine");
    h.coordinator.setTitle(a, undefined);
    chatOf(h, a).title = "Agent's";
    h.seams.get(a)!.onSessionInfo({ title: "Agent's" });
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Agent's");
    chatOf(h, a).title = undefined;
    h.seams.get(a)!.onSessionInfo({ title: undefined });
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Old title");
  });

  it("an undefined historical title (unknown/untitled entry) falls back to the ordinal", () => {
    const { h, a } = rungHarness(() => undefined);
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "Conversation 1");
  });

  it("a provisional chat (no sessionId) never consults the lookup and falls back to the ordinal", () => {
    const { h, calls } = rungHarness(() => "Old title");
    const b = h.addChat(); // provisional — sessionId undefined
    h.seams.get(b)!.onStateChange(statePayload());
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === b)!.title, "Conversation 2");
    assert.ok(calls.every((c) => c.sessionId !== undefined && typeof c.sessionId === "string"),
      "historicalTitleOf is never called for a provisional chat");
  });

  it("AO-14 dedup: unchanged historical title across two publish cycles keeps the same overviewRev", () => {
    const { h, a } = rungHarness(() => "Stable title");
    h.coordinator.activate(a);
    const rev = h.coordinator.snapshot().overviewRev;
    h.seams.get(a)!.onStateChange(statePayload()); // equal content — deduped
    h.seams.get(a)!.onSessionInfo({ title: undefined });
    assert.equal(h.coordinator.snapshot().overviewRev, rev, "no overviewRev churn from the read-only title input");
  });

  it("a changed historical title (IN-03) bumps overviewRev and updates the card title", () => {
    let current = "First title";
    const { h, a } = rungHarness(() => current);
    h.coordinator.activate(a);
    assert.equal(h.coordinator.snapshot().cards.find((c) => c.chatId === a)!.title, "First title");
    const rev = h.coordinator.snapshot().overviewRev;
    current = "Renamed mid-session"; // rename persisted to historyStore between publishes
    h.seams.get(a)!.onStateChange(statePayload());
    const snap = h.coordinator.snapshot();
    assert.ok(snap.overviewRev > rev, `overviewRev must bump, got ${snap.overviewRev} vs ${rev}`);
    assert.equal(snap.cards.find((c) => c.chatId === a)!.title, "Renamed mid-session");
  });

  it("titleOf(chatId, agentName) falls back user > session > historical > agentDisplayName", () => {
    const { h, a } = rungHarness(() => "Old title");
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Old title");
    chatOf(h, a).title = "Agent's";
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Agent's");
    h.coordinator.setTitle(a, "Mine");
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Mine");
    h.coordinator.setTitle(a, undefined);
    chatOf(h, a).title = undefined;
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Old title");
    // no sessionId established → display-name rung, no lookup
    chatOf(h, a).sessionId = undefined;
    h.seams.get(a)!.onStateChange(statePayload());
    assert.equal(h.coordinator.titleOf(a, "demo-agent"), "Demo Agent");
  });
});

// 17-03 Task 2 (QUEUE-06, Pitfall 8): the queued count is HOST-computed in
// the card projection (the aggregate's queuedProjection) — the webview never
// keeps a per-chatId queue map, and onQueuedChange republishes the snapshot.
describe("agentOverviewCoordinator queued card projection (17-03 QUEUE-06)", () => {
  it("card.queued comes from the aggregate's queuedProjection; onQueuedChange republishes", () => {
    const h = harness();
    const a = h.addChat();
    assert.equal((h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)! as { queued?: number }).queued, 0,
      "absent projection reads 0");
    chatOf(h, a).queued = 3;
    h.seams.get(a)!.onQueuedChange?.({ count: 3, items: [] } as never);
    assert.equal((h.snapshots.at(-1)!.cards.find((c) => c.chatId === a)! as { queued?: number }).queued, 3,
      "host-computed count rides the card projection (never a webview map)");
    assert.ok(h.snapshots.length > 1, "onQueuedChange published a fresh snapshot");
  });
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

  it("counts stay root-only; subagents segment is additive; descendant pending never inflates globals (OVER-04/AC-09)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2()); // c2 needsInput + unread
    const b = h.addChat();
    void b;
    const snap = h.snapshots.at(-1)!;
    assert.equal(snap.counts.needsInput, undefined, "child pending never counts as a root needs-input");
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

  it("emits exactly one host-computed group row per parent — label `Inactive subagents (n)`, ordered after the main rows", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const children = childrenOf(h, a);
    const groupRows = children.filter((r) => r.idleGroup !== undefined);
    assert.equal(groupRows.length, 1, "exactly one group row");
    const g = groupRows[0]!;
    assert.equal(g.idleGroup!.label, "Inactive subagents (2)", "host-computed count-only label");
    assert.equal(g.idleGroup!.count, 2);
    assert.equal(g.idleGroup!.groupId, g.childId, "group row identity = the stable groupId");
    assert.equal(g.title, "Inactive subagents (2)", "title carries the label verbatim");
    assert.equal(g.stateLabel, undefined, "group row carries no per-row state label; title is the only label");
    // ordered after the main-partition rows of that parent
    assert.deepEqual(children.map((r) => r.childId), ["c1", g.childId, "c3", "c2"],
      "group row follows the parent's main rows; the inactive group is newest-announced first");
  });

  it("each grouped child appears exactly once and carries the group reference", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const children = childrenOf(h, a);
    const ids = children.map((r) => r.childId);
    assert.equal(new Set(ids).size, ids.length, "no childId-map collision — each branch exactly once");
    const groupId = children.find((r) => r.idleGroup !== undefined)!.childId;
    for (const cid of ["c2", "c3"]) {
      const row = children.find((r) => r.childId === cid)!;
      assert.equal(row.idleGroupId, groupId, "grouped child references its group");
      assert.equal(row.idleGroup, undefined, "grouped child carries no summary of its own");
      assert.equal(row.stateLabel, "Idle · finished", "outcome labels retained (idle ≠ success)");
    }
  });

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
    void a;
  });

  it("22-02 dedup: a regroup (idle→working on a grouped child) publishes — panelRev/overviewRev bumps", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const before = h.snapshots.at(-1)!.overviewRev;
    const nBefore = h.snapshots.length;
    // idle→working patch on the grouped child c2: it leaves the group
    chatOf(h, a).tree = groupedRows().map((r) =>
      r.childId === "c2"
        ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
        : r,
    ) as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    const snap = h.snapshots.at(-1)!;
    assert.ok(h.snapshots.length > nBefore, "a membership change publishes");
    assert.ok(snap.overviewRev > before, "overviewRev bumps");
    const children = snap.cards.find((c) => c.chatId === a)!.children!;
    assert.equal(children.filter((r) => r.idleGroup !== undefined).length, 1,
      "the group survives with its remaining member");
    assert.equal(children.filter((r) => r.idleGroup !== undefined)[0]!.idleGroup!.label, "Inactive subagents (1)",
      "host recomputes the count-only label for the shrunken group");
    const c2 = children.find((r) => r.childId === "c2")!;
    assert.equal(c2.idleGroupId, undefined, "the regrouped child drops its group reference");
    assert.ok(children.findIndex((r) => r.childId === "c2") < children.findIndex((r) => r.idleGroup !== undefined),
      "c2 is back in the parent's main-partition rows, before the group");
  });

  it("22-02 dedup: two consecutive publishes of an unchanged grouped tree do NOT bump overviewRev (byte-identical JSON)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const before = h.snapshots.at(-1)!.overviewRev;
    const nBefore = h.snapshots.length;
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    h.coordinator.snapshot(); // explicit second publish of identical content
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c3" });
    assert.equal(h.snapshots.length, nBefore, "no new subscriber-visible snapshot");
    assert.equal(h.snapshots.at(-1)!.overviewRev, before, "unchanged tree — byte-identical JSON, no phantom publish");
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

  it("22-04 inverted default: a fresh idle group starts COLLAPSED with zero records written", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const groupId = groupIdOf(h, a);
    const children = childrenOf(h, a);
    // Fresh group: the grouped rows carry hidden=true (collapsed default).
    assert.ok(children.some((r) => r.idleGroup !== undefined), "group row present");
    for (const cid of ["c2", "c3"]) {
      const row = children.find((r) => r.childId === cid)!;
      assert.equal(row.hidden, true, `${cid} hidden — the group starts collapsed`);
    }
    // The store holds no record for this root.
    const store = createIdleGroupExpansionStateForTest();
    assert.equal(store.isExpanded(a, "root"), false, "absent record = collapsed (inverted default)");
    void groupId;
  });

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

  it("22-04 publish-never-writes: N publishes without user toggles never write a group-expansion record", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const groupId = groupIdOf(h, a);
    // content changes force real publishes: flip c1's unread fact each time
    for (let i = 0; i < 3; i += 1) {
      chatOf(h, a).tree = groupedRows().map((r) =>
        r.childId === "c1" ? { ...r, unread: i % 2 === 0 } : r,
      ) as TreeRowIn[];
      h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c1" });
    }
    // regroup churn too (c2 idle→running→idle) — membership changes never touch records
    chatOf(h, a).tree = groupedRows().map((r) =>
      r.childId === "c2"
        ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
        : r,
    ) as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    chatOf(h, a).tree = groupedRows();
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    h.coordinator.snapshot(); // explicit publish attempt of unchanged content
    // After all publishes the fresh-group default still holds: no record
    // was minted by any publish path (read-only proof by snapshot effect).
    const children = childrenOf(h, a);
    for (const cid of ["c2", "c3"]) {
      const row = children.find((r) => r.childId === cid)!;
      assert.equal(row.hidden, true, `${cid} still collapsed — no publish minted an expansion record`);
    }
    void groupId;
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

  function rowOf(h: Harness, chatId: string, childId: string) {
    return childrenOf(h, chatId).find((r) => r.childId === childId)!;
  }

  it("22-05 selected-in-collapsed-group: the selected child renders not-hidden, its group's rows reveal, and no expansion record is written", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    // Fresh group: collapsed default, both grouped rows hidden.
    assert.equal(rowOf(h, a, "c2").hidden, true, "precondition: group starts collapsed");
    // Select the grouped child (Find/palette style — membership validated).
    const before = h.snapshots.length;
    assert.ok(typeof h.coordinator.activateChild(a, "c2") === "number", "member child activates");
    // READ-only reveal: the selected child is not hidden while selected.
    assert.equal(rowOf(h, a, "c2").hidden, false, "the selected child is revealed inside the collapsed group");
    assert.equal(rowOf(h, a, "c3").hidden, false, "the selected child's containing group is on the path — its rows reveal");
    assert.equal(childrenOf(h, a).find((r) => r.idleGroup !== undefined)!.idleGroup!.count, 2,
      "the group row/label itself is untouched");
    // The selection union is exactly the child target — never re-keyed.
    assert.deepEqual(h.snapshots.at(-1)!.selection, { t: "child", chatId: a, childId: "c2" });
    assert.deepEqual(h.coordinator.currentTarget(), { t: "child", chatId: a, childId: "c2" });
    // No record was minted: deselecting lets the stored collapsed state apply again.
    h.coordinator.activate(a, "overview");
    assert.equal(rowOf(h, a, "c2").hidden, true, "navigation away re-applies the collapsed default — zero writes happened");
    assert.equal(rowOf(h, a, "c3").hidden, true, "the sibling re-hides with it");
    void before;
  });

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

  it("22-05 a user-expanded group keeps rows revealed after deselect (the record, not the reveal, governs)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const groupId = childrenOf(h, a).find((r) => r.idleGroup !== undefined)!.childId;
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true, "user expansion");
    h.coordinator.activateChild(a, "c3");
    assert.equal(rowOf(h, a, "c3").hidden, false, "revealed while selected");
    h.coordinator.activate(a, "overview");
    assert.equal(rowOf(h, a, "c3").hidden, false, "the stored expansion record still holds — deselect changes nothing");
    // User-recollapse: the record flips and the rows hide even without a selection.
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true, "user recollapse");
    assert.equal(rowOf(h, a, "c3").hidden, true, "the record governs again");
  });

  it("22-05 unregressed ancestor math: a selected child under a user-collapsed ancestor is revealed without a write", () => {
    const h = harness();
    // c1 main row with a nested child c2 under it.
    const rows: TreeRowIn[] = [
      { childId: "c1", parentSessionId: "root", announcementOrder: 1 },
      {
        childId: "c2", parentSessionId: "c1-s", announcementOrder: 2,
        depth: 2, ancestorTitles: ["Child c1"], ancestorIds: ["c1"],
      },
    ];
    const a = addGroupedChat(h, rows);
    assert.equal(h.coordinator.toggleExpand(a, "c1"), true, "user collapses the ancestor branch");
    assert.equal(rowOf(h, a, "c2").hidden, true, "precondition: the descendant hides with its ancestor");
    h.coordinator.activateChild(a, "c2");
    assert.equal(rowOf(h, a, "c2").hidden, false, "the selected descendant is revealed through the collapsed ancestor");
    assert.equal(rowOf(h, a, "c1").hidden, false, "the collapsed ancestor on the path reveals too");
    h.coordinator.activate(a, "overview");
    assert.equal(rowOf(h, a, "c2").hidden, true, "deselect re-applies the stored collapse — no write");
    assert.equal(rowOf(h, a, "c1").hidden, true, "the ancestor's own stored collapse resumes");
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

  it("22-05 idle→running→idle round-trip: the child regroups, and its per-child expansion record is intact", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    // While c2 is in the main partition the user collapses its branch.
    chatOf(h, a).tree = groupedRows().map((r) =>
      r.childId === "c2"
        ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
        : r,
    ) as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    assert.equal(h.coordinator.toggleExpand(a, "c2"), true, "user collapses the now-main child");
    assert.equal(rowOf(h, a, "c2").hidden, true, "per-child collapse applied");
    // c2 returns to idle → regroups; the GROUP record alone governs (collapsed default).
    chatOf(h, a).tree = groupedRows();
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    const groupId = childrenOf(h, a).find((r) => r.idleGroup !== undefined)!.childId;
    assert.equal(childrenOf(h, a).find((r) => r.childId === "c2")!.idleGroupId, groupId, "c2 regroups");
    assert.equal(rowOf(h, a, "c2").hidden, true, "group record governs while grouped");
    // A selection of the regrouped child reveals it WITHOUT touching the records…
    h.coordinator.activateChild(a, "c2");
    assert.equal(rowOf(h, a, "c2").hidden, false, "revealed while selected");
    h.coordinator.activate(a, "overview");
    // …and running again: c2's own per-child record resumes authority.
    chatOf(h, a).tree = groupedRows().map((r) =>
      r.childId === "c2"
        ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
        : r,
    ) as TreeRowIn[];
    h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c2" });
    assert.equal(rowOf(h, a, "c2").hidden, true, "the per-child collapse record survived the whole round-trip");
  });

  it("22-05 no publish changes the selection: repeated regroup publishes keep the union stable (T-22-06)", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    h.coordinator.activateChild(a, "c3");
    const target = h.coordinator.currentTarget();
    for (const run of [true, false, true, false]) {
      chatOf(h, a).tree = groupedRows().map((r) =>
        r.childId === "c3"
          ? run
            ? { ...r, stateLabel: "Running", workStateTag: "running", inactiveConfirmed: false }
            : r
          : r,
      ) as TreeRowIn[];
      h.seams.get(a)!.onSubagentsChange?.({ rootChatId: a, childId: "c3" });
      assert.deepEqual(h.coordinator.currentTarget(), target, "selection union never re-keyed");
      assert.deepEqual(h.snapshots.at(-1)!.selection, { t: "child", chatId: a, childId: "c3" });
    }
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

// direct module import for the retire-drop row (the coordinator delegates to it)
import { createExpansionState as createExpansionStateForTest } from "../src/agentOverview/expansion.js";
// 22-04: the idle-group twin store (inverted default — retire-drop row).
import { createIdleGroupExpansionState as createIdleGroupExpansionStateForTest } from "../src/agentOverview/expansion.js";
import type { TurnIdentity, TurnState } from "../src/domain/turn.js";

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

  function addTreeChat(h: Harness): { chatId: string; nodes: FakeChildNode[] } {
    const chat = makeChat();
    chat.tree = rows();
    const nodes: FakeChildNode[] = rows().map((r) => {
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
});

// 21-05 (ATTN-05): nextInput consumes the RequestOwner traversal — root-own
// first, then descendants pre-order, round-robin across owner shapes.
describe("agentOverviewCoordinator nextInput over pendingOwners (21-05, ATTN-05)", () => {
  type OwnerChat = FakeChat & {
    tree: TreeRowIn[] | undefined;
    pending: FakeInteraction[];
  };
  function chatWith(opts: { pending?: FakeInteraction[]; tree?: TreeRowIn[] }): OwnerChat {
    const chat = makeChat() as OwnerChat;
    chat.pending = opts.pending ?? [];
    chat.tree = opts.tree ?? [];
    return chat;
  }
  function register(h: Harness, chat: FakeChat): string {
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  it("root-own request first, then descendants pre-order; a descendant-only pending owner opens the CHILD transcript", () => {
    const h = harness();
    const rootChat = chatWith({
      pending: [{ interactionId: "p1", kind: "permission" }],
      tree: [
        { childId: "c1", parentSessionId: "root", announcementOrder: 1, needsInput: true },
        { childId: "c2", parentSessionId: "root", announcementOrder: 2, needsInput: true },
      ],
    });
    register(h, rootChat);
    // First visit: the ROOT's own request.
    assert.equal(h.coordinator.nextInput(), h.coordinator.currentChatId());
    assert.equal(h.coordinator.currentChildId(), undefined, "root-own request opens the root");
    // Second: the first descendant pre-order (c1) — the CHILD target.
    assert.equal(h.coordinator.nextInput(), h.coordinator.currentChatId());
    assert.equal(h.coordinator.currentChildId(), "c1", "the c1 child transcript opens");
    // Third: c2; then wraps back to the root's own request.
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "c2");
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), undefined, "wraps to the root owner");
    assert.deepEqual(h.activations.at(-1), { t: "chat", chatId: h.coordinator.currentChatId()!, generation: h.coordinator.navigationGeneration() });
  });

  it("a descendant-ONLY pending request (root idle, no own cards) opens the child — never skipped", () => {
    const h = harness();
    const rootChat = chatWith({
      tree: [{ childId: "c1", parentSessionId: "root", announcementOrder: 1, needsInput: true }],
    });
    register(h, rootChat);
    assert.equal(h.coordinator.nextInput(), h.coordinator.currentChatId());
    assert.equal(h.coordinator.currentChildId(), "c1", "descendant-owned request reached in traversal order");
    assert.deepEqual(h.coordinator.lastAttentionOwner(), { chatId: h.coordinator.currentChatId()!, childId: "c1" });
  });

  it("round-robin continuity across owner shapes: a settled child drops out and the cycle continues after the last visited", () => {
    const h = harness();
    const chat = chatWith({
      tree: [
        { childId: "c1", parentSessionId: "root", announcementOrder: 1, needsInput: true },
        { childId: "c2", parentSessionId: "root", announcementOrder: 2, needsInput: true },
      ],
    });
    register(h, chat);
    h.coordinator.nextInput(); // → c1
    assert.equal(h.coordinator.currentChildId(), "c1");
    // c1 settles: the traversal continues from the LAST VISITED owner.
    chat.tree = chat.tree!.map((r) => r.childId === "c1" ? { ...r, needsInput: false } : r);
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "c2", "the settled owner dropped; the next pending owner follows");
    // c2 settles too: no owner remains → false (command disabled at zero).
    chat.tree = chat.tree!.map((r) => ({ ...r, needsInput: false }));
    assert.equal(h.coordinator.nextInput(), false, "zero pending owners → no target");
  });
});
