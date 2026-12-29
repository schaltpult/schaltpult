// Host-side coordinator/provider fixtures shared by the coordinator, provider
// and removal suites: one fake chat shape, one registry, one attach-recording
// chat service (with the production IN-04 liveness guard) and the assembled
// coordinator host harness.
import type { ChatRegistry, ChatRegistryChange, ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import type { ChatAggregateArgs } from "../../src/chat/chatTypes.js";
import { createChatOpRouter } from "../../src/chat/chatRegistry.js";
import { createProjectFacts } from "../../src/application/projectFacts.js";
import type { AggregateViewSeams } from "../../src/application/chatService.js";
import type { LifecycleState } from "../../src/connection/lifecycle.js";
import { provisionalBinding, type SessionBinding } from "../../src/connection/sessionBinding.js";
import { createChatDisplayStore } from "../../src/wire/panelState.js";
import type { OverviewSnapshot } from "../../src/agentOverview/contract.js";
import { createOverviewCoordinator } from "../../src/agentOverview/coordinator.js";
import type { SubagentTreeRow, SubagentTreeView } from "../../src/agentOverview/treeProjection.js";
import type { TurnState } from "../../src/domain/turn.js";
import type { CommandNotice } from "../../src/messages/catalog.js";

export type FakeInteraction = { interactionId: string; kind: "permission" | "elicitation"; mode?: string };

export type TreeRowIn = {
  childId: string;
  parentSessionId: string;
  announcementOrder: number;
  /** 22-02/22-04 fixture fact — the fake's subagentTree partitions on it. */
  inactiveConfirmed?: boolean;
  /** 261107-bpt fixture fact — the row carries no stateLabel key at all. */
  suppressStateLabel?: boolean;
} & Partial<SubagentTreeRow>;

export function treeRowOf(row: TreeRowIn): SubagentTreeRow {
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

export type FakeChat = {
  lifecycle: LifecycleState["phase"];
  turn: TurnState["phase"];
  binding: SessionBinding;
  sessionId?: string;
  title?: string;
  pending: FakeInteraction[];
  snapshotRev: number;
  cancelTurns: number;
  /** 21-02: optional subagent-tree join + child-cancel spy (absent = none). */
  tree: readonly TreeRowIn[] | undefined;
  cancelChildCalls: string[];
  queued: number;
  scheduled: number;
  /** E2 fixture fact: the aggregate activity stamp this chat reports. */
  activity?: number;
  state(): {
    background: unknown[];
    lifecycle: LifecycleState;
    turn: TurnState;
    sessionId?: string;
    binding: SessionBinding;
    lastActivityAt?: number;
  };
  snapshot(): { rev: number; items: unknown[] };
  sessionTitle(): string | undefined;
  pendingInteractions(): FakeInteraction[];
  queuedProjection(): {
    count: number;
    items: { id: string; preview: string; attachments: number; state?: string; sendAt?: number }[];
  };
  childNodes: () => unknown[];
  turnIdentity(): { status: "active"; generation: number; turnToken: number } | { status: "absent" };
  subagentTree(): SubagentTreeView | undefined;
  cancelChildWork(childId: string): unknown;
  cancelTurn(): Promise<void>;
};

export function makeFakeChat(): FakeChat {
  const chat = {
    lifecycle: "ready" as LifecycleState["phase"],
    turn: "idle" as TurnState["phase"],
    binding: provisionalBinding() as SessionBinding,
    sessionId: undefined as string | undefined,
    title: undefined as string | undefined,
    queued: 0,
    scheduled: 0,
    pending: [] as FakeInteraction[],
    snapshotRev: 0,
    cancelTurns: 0,
    tree: undefined as readonly TreeRowIn[] | undefined,
    cancelChildCalls: [] as string[],
    activity: undefined as number | undefined,
  };
  return Object.assign(chat, {
    state: () => ({
      background: [],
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
    queuedProjection: () => ({
      count: chat.queued,
      items: Array.from({ length: chat.scheduled }, (_, i) => ({
        id: `scheduled-${i}`, preview: "later", attachments: 0, state: "scheduled", sendAt: 1,
      })),
    }),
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

export function makeFakeRegistry() {
  const entries: ChatRegistryEntry[] = [];
  const listeners = new Set<(c: ChatRegistryChange) => void>();
  let focusedId: string | undefined;
  let seq = 0;
  const notify = () => {
    const change: ChatRegistryChange = { entries: [...entries], focusedId };
    for (const cb of listeners) cb(change);
  };
  return {
    register(agentName = "demo-agent", chat: FakeChat = makeFakeChat()) {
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

export type FakeRegistry = ReturnType<typeof makeFakeRegistry>;

export function chatOf(h: { registry: FakeRegistry }, chatId: string): FakeChat {
  return h.registry.get(chatId)!.chat as unknown as FakeChat;
}

export type FakePresentation = {
  makeView(chatId: string, agentName: string, cwd: string): AggregateViewSeams;
  events: { chatRegistered(chatId: string): void; loadOverlay(chatId: string, up: boolean, label?: string): void };
};

/** Attach recorder. With the default guarded mode, every seam captured through
 *  an attachment stays live only while THAT attachment owns the slot (IN-04). */
export function makeFakeChatService(options: { guarded?: boolean } = {}) {
  const calls: string[] = [];
  const presentations: FakePresentation[] = [];
  const attached: FakePresentation[] = [];
  let detaches = 0;
  let active: FakePresentation | undefined;
  const guarded = options.guarded ?? true;
  const wrap = (p: FakePresentation): FakePresentation => {
    if (!guarded) return p;
    const live = () => active === p;
    return {
      makeView: ((chatId: string, agentName: string, cwd: string) => {
        const raw = p.makeView(chatId, agentName, cwd);
        return {
          emit: (e) => { if (live()) raw.emit(e); },
          onStateChange: (s) => { if (live()) raw.onStateChange(s); },
          onSessionInfo: (i) => { if (live()) raw.onSessionInfo(i); },
          onInteractionsChange: () => { if (live()) raw.onInteractionsChange(); },
          // 17-03 (QUEUE-06): the queue seam passes through like the others.
          onQueuedChange: raw.onQueuedChange
            ? (projection: import("../../src/chat/promptQueue.js").QueuedPromptProjection) => {
                if (live()) raw.onQueuedChange!(projection);
              }
            : undefined,
          onSubagentsChange: raw.onSubagentsChange
            ? (change: { rootChatId: string; childId: string }) => {
                if (live()) raw.onSubagentsChange!(change);
              }
            : undefined,
        };
      }) as FakePresentation["makeView"],
      events: {
        chatRegistered: ((chatId: string) => { if (active === p) p.events.chatRegistered(chatId); }) as FakePresentation["events"]["chatRegistered"],
        loadOverlay: ((chatId: string, up: boolean, label?: string) => { if (active === p) p.events.loadOverlay(chatId, up, label); }) as FakePresentation["events"]["loadOverlay"],
      },
    };
  };
  return {
    calls,
    presentations,
    attached,
    detaches: () => detaches,
    attach(p: FakePresentation) {
      presentations.push(p);
      attached.push(wrap(p));
      active = p;
      return () => {
        detaches += 1;
        if (active === p) active = undefined;
      };
    },
  };
}

export type FakeChatService = ReturnType<typeof makeFakeChatService>;

export type HostHarnessOptions = {
  visible?: boolean;
  capture?: { requestOutgoing(chatId: string, generation: number): void };
  notify?: CommandNotice;
  isDisplayed?: (chatId: string, childId?: string) => boolean;
  /** 07-01: install NO isDisplayed predicate (absent-predicate case). */
  noViewPredicate?: boolean;
  /** G-06.3-3 rung 3: persisted-title lookup port (historyStore-backed). */
  historicalTitleOf?: (agentName: string, cwd: string, sessionId: string) => string | undefined;
  agentDisplayName?: (agentName: string) => string;
};

export type CoordinatorView = Parameters<ReturnType<typeof createOverviewCoordinator>["setView"]>[0];

export function createHostHarness(opts: HostHarnessOptions = {}) {
  const registry = makeFakeRegistry();
  const service = makeFakeChatService({ guarded: true });
  let visible = opts.visible ?? true;
  const snapshots: OverviewSnapshot[] = [];
  const activations: { t: string; chatId: string; childId?: string; generation: number }[] = [];
  const delivered: { chatId: string; rev: number }[] = [];
  const chatViewCalls: string[] = [];
  const seams = new Map<string, AggregateViewSeams>();
  const opRouter = createChatOpRouter(() => registry.focused()?.chatId);
  const view: CoordinatorView = {
    activate: (target, generation) => activations.push({ ...target, generation }),
    delivered: (env) => delivered.push({ chatId: env.chatId, rev: env.rev }),
    onStateChange: () => chatViewCalls.push("onStateChange"),
    onSessionInfo: () => chatViewCalls.push("onSessionInfo"),
    onInteractionsChange: () => chatViewCalls.push("onInteractionsChange"),
    loadOverlay: () => chatViewCalls.push("loadOverlay"),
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
    notify?: CommandNotice;
  } = {
    registry: registry as unknown as ChatRegistry,
    facts: createProjectFacts(service as never, registry as never),
    opRouter,
    displayStore: createChatDisplayStore(),
    agentDisplayName: opts.agentDisplayName ?? ((name) => (name === "demo-agent" ? "Demo Agent" : name)),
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
    opRouter,
    addChat: (name = "demo-agent") => {
      const { chatId } = registry.register(name);
      seams.set(chatId, service.attached[0].makeView(chatId, name, "/w"));
      return chatId;
    },
    registerChat: () => registry.register().chatId,
    snapshots,
    setVisible: (v: boolean) => {
      visible = v;
    },
    activations,
    delivered,
    chatViewCalls,
  };
}

export type Host = ReturnType<typeof createHostHarness>;

/** Full ChatRegistry double for panel removal suites: registration, focus,
 *  ordered close (deleting before the chat's close settles) and the closing
 *  chat's onStateChange repro. `createChat` supplies the suite's chat double. */
export function fakeChatRegistry<C>(events: string[], createChat: () => C) {
  const entries = new Map<string, {
    chatId: string;
    agentName: string;
    cwd: string;
    chat: C;
    onStateChange?: ChatAggregateArgs["deps"]["onStateChange"];
  }>();
  let focusedId: string | undefined;
  let chatSeq = 0;
  const registry: ChatRegistry = {
    register(args: ChatAggregateArgs & { agentName: string }) {
      const chatId = args.chatId ?? `fake-chat-${++chatSeq}`;
      const chat = createChat();
      entries.set(chatId, {
        chatId,
        agentName: args.agentName,
        cwd: args.cwd,
        chat,
        onStateChange: args.deps.onStateChange,
      });
      return { chatId, chat: chat as never };
    },
    get: (chatId) => entries.get(chatId) as never,
    closedRecently: () => false,
    focus(chatId) {
      focusedId = chatId;
      return entries.get(chatId) as never;
    },
    focused() {
      return focusedId === undefined ? undefined : entries.get(focusedId) as never;
    },
    async close(chatId) {
      const entry = entries.get(chatId);
      entries.delete(chatId);
      if (focusedId === chatId) focusedId = undefined;
      events.push(`close:${chatId}`);
      await (entry?.chat as { close?: () => Promise<void> } | undefined)?.close?.();
      // WR-01 repro: a closing chat reports its final closed state, exactly
      // like the real aggregate's onStateChange seam.
      entry?.onStateChange?.({
        lifecycle: { phase: "closed" },
        turn: { phase: "idle" },
        creatingSession: false,
        turnIdentity: { status: "absent" },
      });
    },
    all: () => [...entries.values()] as never,
    onChatsChange: () => () => undefined,
    findBySession: () => undefined,
    reserveBySession: (() => Promise.reject(new Error("not used"))) as never,
    shutdownAll: async () => {},
  };
  return {
    registry,
    get(chatId: string) {
      return entries.get(chatId);
    },
    openIds: () => [...entries.keys()],
  };
}
