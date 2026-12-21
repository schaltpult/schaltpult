// Extracted from ./agentOverviewCoordinator.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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
import { createChatOpRouter } from "../src/chat/chatRegistry.js";
import type { AggregateViewSeams } from "../src/application/chatService.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import type { TurnState } from "../src/chat/turnState.js";
import { provisionalBinding, type SessionBinding } from "../src/connection/sessionBinding.js";
import { createChatDisplayStore } from "../src/wire/panelState.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";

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
    state: () => ({
      lifecycle: { phase: chat.lifecycle } as LifecycleState,
      turn: { phase: chat.turn } as TurnState,
      ...(chat.sessionId !== undefined ? { sessionId: chat.sessionId } : {}),
      ...(chat.activity !== undefined ? { lastActivityAt: chat.activity } : {}),
      binding: chat.binding,
    }),
    snapshot: () => ({ rev: chat.snapshotRev, items: [] }),
    sessionTitle: () => chat.title,
    pendingInteractions: () => chat.pending,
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
    register(agentName = "nobs", chat: FakeChat = makeChat()) {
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
    agentDisplayName: (name) => (name === "nobs" ? "Nobs" : name),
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
    addChat: (name = "nobs") => {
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

const env = (chatId: string, rev: number, itemId: string) =>
  ({ chatId, rev, op: { kind: "append", item: { id: itemId } } }) as never;

describe("agentOverviewCoordinator (06.3-05 §16.2 group 2)", () => {

  it("externally-removed chats retire ALL per-chat state, not just elicitation inputs (WR-03)", () => {
    const h = harness();
    const a = h.addChat(); // no elicitation input ever opened for a
    h.coordinator.display().flagUnread(a, null);
    h.registry._remove(a); // external close via registry
    assert.equal(h.coordinator.display().hasUnread(a), false, "display-store record retired with the chat");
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
    const { chatId } = h.registry.register("nobs", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "nobs", "/w"));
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

  it("activateChild validates membership and activates the owning root (Plan 03 lands the view)", () => {
    const h = harness();
    const a = addTreeChat(h, rows2());
    const gen = h.coordinator.activateChild(a, "c2");
    assert.ok(typeof gen === "number", "member child activates");
    assert.equal(h.coordinator.currentChatId(), a);
    assert.equal(h.coordinator.activateChild(a, "cX"), false);
    assert.equal(h.coordinator.activateChild("chat-none", "c1"), false);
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
    const { chatId } = h.registry.register("nobs", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "nobs", "/w"));
    return chatId;
  }

  function childrenOf(h: Harness, chatId: string) {
    const card = h.snapshots.at(-1)!.cards.find((c) => c.chatId === chatId)!;
    return card.children!;
  }

  it("counts.subagents unchanged by grouping — children counted once, group row contributes nothing", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    assert.equal(h.snapshots.at(-1)!.counts.subagents, 3, "3 children, one group row, count stays 3");
    void a;
  });

  it("22-02 dedup (re-anchored by 22-04): a hidden-flag-only change still publishes — no short-circuit before publish", () => {
    const h = harness();
    const a = addGroupedChat(h, groupedRows());
    const before = h.snapshots.at(-1)!.overviewRev;
    // 22-04: a grouped row's hidden fact is governed by the GROUP record —
    // the group toggle is the hidden-only change (a per-child toggle on a
    // grouped child writes its preserved record but changes no wire fact).
    const groupId = childrenOf(h, a).find((r) => r.idleGroup !== undefined)!.childId;
    assert.equal(h.coordinator.toggleIdleGroup(a, groupId), true, "live group — toggle accepted");
    const snap = h.snapshots.at(-1)!;
    const children = snap.cards.find((c) => c.chatId === a)!.children!;
    const c2 = children.find((r) => r.childId === "c2")!;
    assert.equal(c2.hidden, false,
      "the hidden flag is the ONLY content change (collapsed default → user expand)");
    assert.ok(snap.overviewRev > before, "a hidden-only change publishes");
  });
});
