// 47-05: a structural runtime double for the browser root-navigation channel
// tests. It serves exactly the facts/registry/titles/stop surface the channel
// reads, records every effect (title writes, stops, spawns) and lets a test
// drive membership/stopping events without spawning a real agent.

import { createServer } from "node:http";
import { completeChat } from "./fakeChat.js";
import { createFrameClient, openSocket } from "./wsClient.js";
import { captureStop, createStopGuard } from "../../src/application/stopGuard.js";
import { createRuntimeAuthorization } from "../../src/server/auth.js";
import { createViewChannel } from "../../src/server/channel.js";
import type { SettingsChannelDeps } from "../../src/server/channelDeps.js";
import { createProjectEvents } from "../../src/server/projectEvents.js";
import { createStandalonePorts } from "../../src/server/standalonePorts.js";
import type { ProjectRuntimes } from "../../src/server/projects.js";
import type {
  FailedRetryRequest,
  FailedRetryResult,
  ProjectRuntime,
  StopOutcome,
  StopRequest,
} from "../../src/server/projectTypes.js";
import { createTabContextStore } from "../../src/server/tabContext.js";
import { createSharedReadStates } from "../../src/server/sharedReadStates.js";
import { createProjectMessageCenters, type ProjectMessageCenters } from "../../src/server/messageCenters.js";
import { createMemoryDismissalStore } from "./memoryDismissals.js";
import { createByteOwnership } from "../../src/application/byteOwnership.js";
import type { RetainedDraft, StoppedWorkRecord } from "../../src/application/stoppedWork.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import type { SessionBinding } from "../../src/connection/sessionBinding.js";
import type { CatalogEntry, EffectiveAgentDefinition } from "../../src/discovery/catalog.js";
import type { AgentDefinitionRemoveRequest } from "../../src/server/agentDefinitions.js";
import type { MutationResult } from "../../src/server/agentDefinitionStoreSupport.js";
import type { ChatTitles, StartOutcome } from "../../src/application/chatService.js";
import type {
  ActionIdMint,
  SubmissionAcceptanceRecord,
  SubmissionIdentity,
  SubmissionTombstone,
} from "../../src/application/submissionAcceptance.js";
import type { TabContextStore } from "../../src/server/tabContext.js";
import type { HistoryEntry } from "../../src/chat/historyStore.js";
import type { SessionOptionsView } from "../../src/domain/acpProjection.js";
import type { CancelActivation } from "../../src/subagents/cancellation.js";
import type { LifecycleState } from "../../src/connection/lifecycle.js";
import type { TurnState } from "../../src/domain/turn.js";
import type { StandaloneAuthFlow, StandaloneFlowState } from "../../src/server/standaloneAuth.js";
import type { PendingInteraction } from "../../src/wire/interactionTypes.js";
import { noopLog } from "../../src/util/log.js";

export type FakeRoot = {
  chatId: string;
  agentName?: string;
  cwd?: string;
  /** A pending root permission card makes the card needs-input. */
  pending?: boolean;
  /** Explicit root request identities (overrides `pending`). */
  requests?: readonly string[];
  turnPhase?: string;
  /** Active turn token; defaults to 1 for a non-idle phase. */
  turnToken?: number;
  /** Queued prompt identities still waiting (state undefined). */
  queued?: readonly string[];
  /** Connection generation the stop capture reports. */
  generation?: number;
  lifecyclePhase?: string;
  sessionTitle?: string;
  /** 8C: the session binding the recovery projection and resync gate read.
   * Absent keeps the 47-05 provisional first-send binding. */
  binding?: SessionBinding;
  /** 8E1: the root's timeline rows for the captured/tool dispatch paths. */
  items?: readonly TimelineItem[];
  /** 8E2: the advertised session options the option gates read. */
  sessionOptions?: SessionOptionsView;
  /** 8E2: the aggregate's dismissed-health fact after a dismissal. */
  healthDismissed?: boolean;
  /** 8E2: explicit aggregate interaction cards (overrides the derived set). */
  cards?: readonly PendingInteraction[];
  /** 8E3: the root session id the directed-message resolver reads; absent
   * keeps the old state shape (no sessionId property). */
  sessionId?: string;
  /** Host facts for the composer's Send now control. */
  sendNowOffered?: boolean;
  sendNowDefault?: boolean;
};

export type FakeProjectEffects = {
  titleWrites: Array<{ chatId: string; title: string | undefined }>;
  stops: Array<{ kind: string; chatId: string; outcome?: string }>;
  spawns: number;
  agentFrames: number;
  /** 8C: every startConversation call in order. */
  launches: Array<{ agentName: string; cwd: string; outcome: string }>;
  /** 8E1: every tool-row Stop the aggregate accepted. */
  cancels: string[];
  /** 8E2: every sign-in cancellation the fake flow accepted. */
  authCancels: string[];
  /** 8E2: every health dismissal the fake aggregate accepted. */
  healthDismissals: string[];
};

/** 8B: one stop call the channel made; `outcome` settles when it resolves. */
export type FakeStopCall = {
  readonly kind: "request" | "confirm";
  readonly chatId: string;
  readonly request: StopRequest;
  outcome?: string;
  deferred: boolean;
};

export type FakeProjectOptions = {
  /** `guarded` uses the REAL retained-policy stop guard and the close
   * pipeline; the default `immediate` keeps the 47-05 harness contract. */
  stop?: "immediate" | "guarded";
  /** Guarded only: hold a closing stop until `resolveStop` (a live close). */
  deferStops?: boolean;
  /** 8C: serve `facts.chat(chatId).state`; the default facts omit it. */
  stateFacts?: boolean;
  /** 8C: run before the channel reads a tab context during a resume bind, so
   * a test can publish a fact in the same turn as a supersede. */
  beforeGet?: () => void;
  /** 8E1: the durable consent flush; the default resolves. */
  consentFlush?: () => Promise<void>;
  /** 8E2: the guarded reconnect seam; absent keeps the 47-05 contract. */
  reconnect?: () => Promise<void>;
  /** 8E2: the launch pre-check's live catalog; default none (same as before). */
  catalog?: CatalogEntry[];
  /** 8E2: whether the runtime reports the launch tuple as consented. */
  consentGranted?: boolean;
  /** 8E2: one live sign-in flow description for the focused chat. */
  auth?: { state: StandaloneFlowState; methodIds: string[] };
  /** 8E2: the client action-id source for a chat/send counter test. */
  mintActionId?: () => ActionIdMint;
  /** 8E3: the failed-work Retry seam; absent keeps the old "not implemented"
   * contract (the runtime cast has no retryFailed method). */
  retryFailed?: (request: FailedRetryRequest) => Promise<FailedRetryResult>;
  /** 8E3: opt-in acceptance facts; absent keeps the old empty store. */
  acceptance?: {
    record?(identity: SubmissionIdentity, actionId: string): SubmissionAcceptanceRecord | undefined;
    tombstone?(identity: SubmissionIdentity, actionId: string): SubmissionTombstone | undefined;
    ack?(identity: SubmissionIdentity, actionId: string): void;
  };
  /** 8E3: opt-in child-cancel activation; absent keeps the old "not
   * implemented" contract (the fake chat has no cancelChildWork method). */
  cancelChildWork?: (chatId: string, childId: string) => CancelActivation;
};

/** 8C: one fake startConversation outcome. `register` publishes the new root
 * as a registered fact before the call resolves (the real launch order). */
export type FakeLaunchOutcome =
  | { readonly kind: "started"; readonly chatId: string; readonly register?: boolean }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "consent-required" }
  | { readonly kind: "unknown-agent" }
  | { readonly kind: "cancelled" };

export type FakeProject = {
  projectId: string;
  runtime: ProjectRuntime;
  effects: FakeProjectEffects;
  roots(): string[];
  titles: Map<string, string>;
  /** Guarded mode: every stop call in wire order. */
  stopCalls(): readonly FakeStopCall[];
  /** Replace a root's live state (an agent-side change, no wire frame). */
  setRootState(chatId: string, patch: Partial<FakeRoot>): boolean;
  /** Register a new root and publish the `registered` fact. */
  addRoot(root: FakeRoot, at?: number): void;
  /** Retire a root out of band (another tab/agent), with stopping+membership. */
  removeRoot(chatId: string): boolean;
  /** Make the next guarded stop answer `unknown-chat` (the registry race the
   * command authority cannot observe: the entry vanished before stop()). */
  forceNextStop(): void;
  /** Resolve the first deferred close for a chat; no-op when none is held. */
  resolveStop(chatId: string, outcome: "stopped" | "unconfirmed"): boolean;
  /** Mark a tab context as page-hidden (the HTTP beacon's store effect). */
  markPagehide(token: string): boolean;
  /** True while a context has no attached owner (the socket close ran). */
  detached(token: string): boolean;
  /** 8C: publish one aggregate onStateChange fact for a root. */
  emitStateChange(chatId: string): boolean;
  /** 8C: fire the runtime store-change seam every bound connection subscribed. */
  emitStoresChange(): void;
  /** Emit one root timeline append fact; the shared read state marks it unseen. */
  emitAppend(chatId: string, revision: number, itemId: string): void;
  /** Emit one child timeline append fact; the shared child read state marks it unseen. */
  emitChildAppend(chatId: string, childId: string, revision: number, itemId: string): void;
  /** 8C: the outcome of the next startConversation (undefined = not configured). */
  setLaunchOutcome(outcome: FakeLaunchOutcome | undefined): void;
  /** 8C: replace the runtime history store rows (read by the agents snapshot). */
  setHistory(entries: readonly HistoryEntry[]): void;
  /** Timeline notices appended to a root's aggregate. */
  notices(chatId: string): readonly { readonly text: string; readonly tone?: "error" | "warning" }[];
};

/** 8C: channel-level seams the 47-05 fixture cannot express (they live in the
 * composition root, not in a project runtime). Defaults keep the old contract. */
export type FakeChannelOptions = {
  /** The effective catalog the launch/agents surfaces read; default: none. */
  catalogFor?: (projectId: string | undefined) => CatalogEntry[];
  /** Observable project event bus; default a fresh one. */
  projectEvents?: ReturnType<typeof createProjectEvents>;
  /** 4G: install real per-project message centers (in-memory dismissals), so a
   * test can read the frames the channel raises. Default: no center (no frames). */
  messages?: boolean;
  /** Effective definitions the removal plan reads; default: none (not-found). */
  snapshotFor?: (projectId: string) => Promise<EffectiveAgentDefinition[]>;
  /** The removal write; default: throws (the old startFakeChannel contract). */
  removeAgentDefinition?: (request: AgentDefinitionRemoveRequest) => Promise<MutationResult>;
  /** Settings surface wiring; absent keeps the old unwired behavior. */
  settings?: SettingsChannelDeps;
};

function entryOf(
  root: FakeRoot,
  cancelItem: (toolRowId: string) => Promise<void> = async () => {},
  dismissHealth: (chatId: string) => void = () => {},
  cancelChildWork?: (chatId: string, childId: string) => CancelActivation,
  onNotice?: (text: string, tone?: "error" | "warning") => void,
) {
  const requestIds = root.requests ?? (root.pending === true ? [`req-${root.chatId}`] : []);
  const derivedCards = requestIds.map(requestId => ({
    kind: "permission" as const,
    interactionId: requestId,
    requestId,
    title: "Permission request",
    toolKind: "other",
    rawInput: "",
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    locations: [],
  }));
  const cards = root.cards ?? derivedCards;
  const turnPhase = root.turnPhase ?? "idle";
  const activeTurn = turnPhase !== "idle";
  const turnToken = root.turnToken ?? 1;
  const turnIdentity = activeTurn
    ? { status: "active" as const, generation: root.generation ?? 1, turnToken }
    : { status: "absent" as const };
  const queued = root.queued ?? [];
  return {
    chatId: root.chatId,
    agentName: root.agentName ?? "agent",
    cwd: root.cwd ?? `/work/${root.chatId}`,
    chat: completeChat({
      state: () => ({ background: [],
        lifecycle: { phase: (root.lifecyclePhase ?? "ready") as LifecycleState["phase"] },
        turn: { phase: turnPhase } as TurnState,
        binding: root.binding ?? { state: "provisional", intent: { kind: "first-send" } },
        ...(root.sessionId !== undefined ? { sessionId: root.sessionId } : {}),
        sendNowOffered: root.sendNowOffered === true,
        sendNowDefault: root.sendNowDefault === true,
        turnIdentity,
      }),
      sendNowOffered: () => root.sendNowOffered === true,
      sendNowDefault: () => root.sendNowDefault === true,
      pendingInteractions: () => [...cards],
      autoApprove: () => false,
      latestUsage: () => undefined,
      promptCapabilities: () => null,
      queuedProjection: () => ({
        count: queued.length,
        items: queued.map(id => ({ id, preview: `queued-${id}`, truncated: false, attachments: 0, state: undefined })),
      }),
      queuedPromptText: (id: string) => (queued.includes(id)
        ? { found: true as const, text: `queued-${id}` }
        : { found: false as const }),
      snapshot: () => ({ rev: 0, items: [...(root.items ?? [])] }),
      appendNotice: (text: string, tone?: "error" | "warning") => { onNotice?.(text, tone); },
      childNodes: () => [],
      cancelItem: async (toolRowId: string) => {
        await cancelItem(toolRowId);
        return { ok: true as const };
      },
      connectionIdentity: () => ({ chatId: root.chatId, generation: root.generation ?? 1 }),
      turnIdentity: () => turnIdentity,
      sessionTitle: () => root.sessionTitle,
      agentDefinition: () => ({ command: "agent", args: [] }),
      subagentTree: () => ({ rootChatId: root.chatId, groups: [] }),
      sessionOptions: () => root.sessionOptions,
      healthDismissed: () => root.healthDismissed === true,
      dismissHealth: () => {
        root.healthDismissed = true;
        dismissHealth(root.chatId);
        return "dismissed" as const;
      },
      resolveInteraction: () => true,
      setAutoApprove: () => {},
      setOption: async () => ({ ok: true }),
      removeQueued: () => true,
      clearQueued: () => {},
      resumeQueue: () => false,
      cancelLoad: () => {},
      cancelTurn: async () => true,
      retryEstablishment: async () => {},
      ...(cancelChildWork !== undefined
        ? { cancelChildWork: (childId: string) => cancelChildWork(root.chatId, childId) }
        : {}),
    }),
  };
}

export function createFakeProject(
  projectId: string,
  seed: readonly FakeRoot[] = [],
  options: FakeProjectOptions = {},
): FakeProject {
  // The seed array and its objects are shared by callers; every project owns
  // independent roots so one scenario's state change never leaks into another.
  let roots: FakeRoot[] = seed.map(root => ({
    ...root,
    ...(root.requests !== undefined ? { requests: [...root.requests] } : {}),
    ...(root.queued !== undefined ? { queued: [...root.queued] } : {}),
  }));
  const titles = new Map<string, string>();
  const titleListeners = new Set<(chatId: string) => void>();
  const factSubscribers = new Set<(event: unknown) => void>();
  const storeListeners = new Set<() => void>();
  const effects: FakeProjectEffects = {
    titleWrites: [],
    stops: [],
    spawns: 0,
    agentFrames: 0,
    launches: [],
    cancels: [],
    authCancels: [],
    healthDismissals: [],
  };
  const guarded = options.stop === "guarded";
  const guard = createStopGuard({ draft: "retained" });
  const stopCalls: FakeStopCall[] = [];
  const stoppedRecords = new Map<string, StoppedWorkRecord>();
  const clearedQueues = new Map<string, number>();
  let forceUnknownChat = false;
  let recordSeq = 0;
  type PendingClose = {
    call: FakeStopCall;
    effect: FakeProjectEffects["stops"][number];
    cleared: number;
    resolve(outcome: StopOutcome): void;
  };
  const pendingCloses: PendingClose[] = [];
  const noticesByChat = new Map<string, { text: string; tone?: "error" | "warning" }[]>();
  const recordNotice = (chatId: string) => (text: string, tone?: "error" | "warning"): void => {
    const list = noticesByChat.get(chatId) ?? [];
    list.push({ text, ...(tone !== undefined ? { tone } : {}) });
    noticesByChat.set(chatId, list);
  };
  const entries = () => new Map(roots.map(root => [root.chatId, entryOf(
    root,
    async (toolRowId: string) => { effects.cancels.push(toolRowId); },
    (chatId: string) => { effects.healthDismissals.push(chatId); },
    options.cancelChildWork,
    recordNotice(root.chatId),
  )]));
  // 49-07: one tab-context store per fake runtime, exactly like the real one.
  const tabContexts = createTabContextStore({ projectId });
  const beforeGet = options.beforeGet;
  const tabContextsForChannel: TabContextStore = beforeGet === undefined
    ? tabContexts
    : { ...tabContexts, get: token => { beforeGet(); return tabContexts.get(token); } };
  // 55-07: the channel subscribes its context to the runtime byte store.
  const bytes = createByteOwnership({ runtimeTag: "fa4e0000" });
  const sharedReadStates = createSharedReadStates();
  const emit = (event: unknown): void => {
    sharedReadStates.noteEvent(event as Parameters<typeof sharedReadStates.noteEvent>[0]);
    for (const listener of factSubscribers) listener(event);
  };
  const factsOf = (root: FakeRoot) => ({
    chatId: root.chatId,
    agentName: root.agentName ?? "agent",
    cwd: root.cwd ?? `/work/${root.chatId}`,
    ordinal: roots.indexOf(root) + 1,
    pendingInteractions: entryOf(root).chat.pendingInteractions(),
    ...(root.sessionTitle !== undefined ? { sessionTitle: root.sessionTitle } : {}),
    // 8C: the recovery/resync gates read the binding; opt-in like the 8B guard.
    ...(options.stateFacts === true ? { state: entryOf(root).chat.state() } : {}),
  });

  const retain = (input: {
    tabId: string;
    chatId: string;
    draft: RetainedDraft;
  }): StoppedWorkRecord => {
    const record: StoppedWorkRecord = {
      recordId: `rec-${++recordSeq}`,
      projectId,
      chatId: input.chatId,
      tabId: input.tabId,
      agentName: entryOf(rootOf(input.chatId) ?? { chatId: input.chatId }).agentName,
      draft: input.draft,
      stoppedAt: recordSeq,
    };
    stoppedRecords.set(JSON.stringify([input.tabId, record.recordId]), record);
    return record;
  };

  const rootOf = (chatId: string): FakeRoot | undefined =>
    roots.find(candidate => candidate.chatId === chatId);

  const registerRoot = (root: FakeRoot, at?: number): void => {
    if (rootOf(root.chatId) !== undefined) return;
    const index = at === undefined ? roots.length : Math.max(0, Math.min(at, roots.length));
    roots.splice(index, 0, root);
    emit({ type: "registered", chatId: root.chatId, agentName: root.agentName ?? "agent" });
  };

  let launchOutcome: FakeLaunchOutcome | undefined;
  let historyEntries: readonly HistoryEntry[] = [];

  const captureOf = (chatId: string, entryChat: ReturnType<typeof entryOf>["chat"], draft: RetainedDraft) => {
    const state = entryChat.state();
    const identity = entryChat.turnIdentity();
    const connection = entryChat.connectionIdentity();
    return captureStop({
      chatId,
      generation: connection?.generation ?? 1,
      lifecycle: state.lifecycle.phase,
      turn: { phase: state.turn.phase, ...(identity.status === "active" ? { turnToken: identity.turnToken } : {}) },
      requests: entryChat.pendingInteractions().map(card => card.interactionId),
      queue: entryChat.queuedProjection().items.filter(item => item.state === undefined).map(item => item.id),
      draft: draft.kind === "present" ? { kind: "present", text: draft.text } : { kind: "absent" },
    });
  };

  const dropRoot = (chatId: string): boolean => {
    const root = rootOf(chatId);
    if (root === undefined) return false;
    roots = roots.filter(candidate => candidate.chatId !== chatId);
    emit({ type: "membership", chatIds: roots.map(candidate => candidate.chatId) });
    return true;
  };

  const finishClose = (request: StopRequest, cleared: number): StopOutcome => {
    try {
      dropRoot(request.chatId);
      return { kind: "stopped", clearedQueued: cleared };
    } finally {
      guard.settle(request.chatId);
    }
  };

  const runStop = (
    request: StopRequest,
    call: FakeStopCall,
    effect: FakeProjectEffects["stops"][number],
  ): Promise<StopOutcome> | StopOutcome => {
    const forcedUnknown = forceUnknownChat;
    forceUnknownChat = false;
    const entry = entries().get(request.chatId);
    if (forcedUnknown) {
      // The registry race the authority cannot see (projects.stop's entry
      // lookup happens one step later than facts.chatExists).
      call.outcome = "unknown-chat";
      return { kind: "unknown-chat" };
    }
    if (entry === undefined) {
      call.outcome = "unknown-chat";
      return { kind: "unknown-chat" };
    }
    const capture = captureOf(request.chatId, entry.chat, request.draft);
    const verdict = request.kind === "confirm" ? guard.confirm(capture) : guard.request(capture);
    switch (verdict.kind) {
      case "stale":
        call.outcome = "stale";
        return { kind: "stale" };
      case "closing":
        call.outcome = "closing";
        return { kind: "closing" };
      case "confirmation":
      case "duplicate":
      case "renewed": {
        call.outcome = "decision";
        return { kind: "decision", status: verdict.kind, capture: verdict.capture };
      }
      case "safe":
      case "confirmed":
        break;
    }
    guard.beginClosing(request.chatId);
    emit({ type: "stopping", chatId: request.chatId });
    const cleared = entry.chat.queuedProjection().items.filter(item => item.state === undefined).length;
    clearedQueues.set(request.chatId, cleared);
    // The owner's own request draft is retained even if no view event ran.
    if (![...stoppedRecords.values()].some(record => record.tabId === request.tabId && record.chatId === request.chatId)) {
      retain({ tabId: request.tabId, chatId: request.chatId, draft: request.draft });
    }
    if (!options.deferStops) {
      const outcome = finishClose(request, cleared);
      call.outcome = outcome.kind;
      return outcome;
    }
    call.outcome = "closing";
    call.deferred = true;
    return new Promise<StopOutcome>(resolve => {
      pendingCloses.push({ call, effect, cleared, resolve });
    });
  };

  // 8C: the launch/recovery seams the confirmation flows call. Absent config
  // keeps the 47-05 contract: startConversation fails without side effects.
  const launching = new Set<string>();
  // 8E2: one live sign-in flow, opt-in (absent keeps runtime.auth() undefined).
  const auth = options.auth;
  const authFlow: StandaloneAuthFlow | undefined = auth === undefined ? undefined : {
    notifyRpcError: () => {}, offer: () => undefined, withdrawOffer: () => undefined, connectionReplaced: () => undefined,
    pick: () => false,
    cancel: chatId => { effects.authCancels.push(chatId); },
    dismiss: () => {},
    open: () => {},
    retry: () => "no-flow",
    retire: () => {},
    describe: () => ({
      state: auth.state,
      methodIds: [...auth.methodIds],
      methods: auth.methodIds.map(id => ({ id, name: id, type: "agent" as const })),
      terminalMethods: [],
      retainedEstablishment: false,
    }),
    state: () => auth.state,
    subscribe: () => () => {},
    dispose: () => {},
  };
  const chatApplication = {
    // 49-11: the receipt barrier reads the acceptance store; the fake has
    // no records, so every read is absent.
    service: {
      acceptance: () => ({
        record: options.acceptance?.record ?? (() => undefined),
        tombstone: options.acceptance?.tombstone ?? (() => undefined),
        ack: options.acceptance?.ack ?? (() => {}),
        retireChat: () => {},
        ...(options.mintActionId !== undefined ? { mintActionId: options.mintActionId } : {}),
      }),
      noteDraft: () => {},
      claimDraft: () => {},
      ...(options.reconnect !== undefined ? { reconnect: options.reconnect } : {}),
      renameChat: (chatId: string, title: string, titles: ChatTitles) => titles.setTitle(chatId, title.trim()),
      startConversation: async (entry: CatalogEntry, launchOptions?: { cwdDir?: string }): Promise<StartOutcome> => {
        const outcome = launchOutcome;
        effects.launches.push({
          agentName: entry.name,
          cwd: launchOptions?.cwdDir ?? "",
          outcome: outcome?.kind ?? "unconfigured",
        });
        if (outcome === undefined) return { status: "failed", error: new Error("fake launch is not configured") };
        switch (outcome.kind) {
          case "started":
            if (outcome.register !== false) registerRoot({ chatId: outcome.chatId, agentName: entry.name });
            return { status: "started", chatId: outcome.chatId };
          case "failed":
            return { status: "failed", error: new Error(outcome.message) };
          case "consent-required":
            return { status: "consent-required", entry };
          case "unknown-agent":
            return { status: "unknown-agent" };
          case "cancelled":
            return { status: "cancelled" };
        }
      },
    },
    registry: {
      get: (chatId: string) => entries().get(chatId),
      all: () => [...entries().values()],
    },
    facts: {
      all: () => roots.map(factsOf),
      chat: (chatId: string) => {
        const root = roots.find(candidate => candidate.chatId === chatId);
        return root === undefined ? undefined : factsOf(root);
      },
      snapshot: () => ({ rev: 0, items: [] }),
      subscribe: (listener: (event: unknown) => void) => {
        factSubscribers.add(listener);
        return () => { factSubscribers.delete(listener); };
      },
    },
  };

  const runtime = {
    projectId,
    // 57-05: the channel projects a browser Agents snapshot from these host
    // facts on every bind; this structural double serves empty facts.
    canonicalDir: `/work/${projectId}`,
    displayName: projectId,
    catalog: () => options.catalog ?? [],
    consent: {
      has: () => options.consentGranted === true,
      grant: () => {},
      revoke: () => {},
      flush: options.consentFlush ?? (async () => {}),
      grants: () => [],
    },
    stores: () => ({
      projectId,
      recorder: {},
      history: {
        snapshot: () => historyEntries,
        entryFor: (agentName: string, cwd: string, sessionId: string) =>
          historyEntries.find(entry => entry.agentName === agentName && entry.cwd === cwd && entry.sessionId === sessionId),
      },
      capabilities: { get: () => undefined, snapshot: () => ({}) },
      options: { get: () => undefined, update: () => {}, flush: async () => {} },
      commands: { get: () => undefined, update: () => {}, flush: async () => {} },
      onChange: (listener: () => void) => {
        storeListeners.add(listener);
        return () => { storeListeners.delete(listener); };
      },
    }),
    hold: () => () => {},
    idle: () => false,
    tabContexts: () => tabContextsForChannel,
    bytes: () => bytes,
    sharedReadStates: () => sharedReadStates,
    application: () => chatApplication,
    activate: () => ({ application: chatApplication, created: false }),
    beginLaunch: (agentName: string) => {
      if (launching.has(agentName)) return false;
      launching.add(agentName);
      return true;
    },
    endLaunch: (agentName: string) => { launching.delete(agentName); },
    titles: () => ({
      titleOf: (chatId: string) => titles.get(chatId),
      setTitle: (chatId: string, title: string | undefined) => {
        effects.titleWrites.push({ chatId, title });
        if (title === undefined) titles.delete(chatId);
        else titles.set(chatId, title);
        for (const listener of titleListeners) listener(chatId);
      },
    }),
    onTitleChange: (listener: (chatId: string) => void) => {
      titleListeners.add(listener);
      return () => { titleListeners.delete(listener); };
    },
    // 51-04: chat-owned failed work and queued receipts are runtime seams.
    failedWorkRows: () => [],
    ...(options.retryFailed !== undefined ? { retryFailed: options.retryFailed } : {}),
    onFailedWorkChange: () => () => {},
    onQueuedReceipt: () => () => {},
    auth: () => authFlow,
    stoppedChats: {
      retireAgentChats: async (_name: string, chatIds: readonly string[]) => ({
        closed: [...chatIds],
        failed: [],
      }),
      stopClearedCount: (chatId: string) => clearedQueues.get(chatId) ?? 0,
      stop: async (request: StopRequest): Promise<StopOutcome> => {
        const effect: FakeProjectEffects["stops"][number] = { kind: request.kind, chatId: request.chatId };
        effects.stops.push(effect);
        if (guarded) {
          const call: FakeStopCall = {
            kind: request.kind,
            chatId: request.chatId,
            request,
            deferred: false,
          };
          stopCalls.push(call);
          const outcome = runStop(request, call, effect);
          if (outcome instanceof Promise) {
            const settled = await outcome;
            call.outcome = settled.kind;
            effect.outcome = settled.kind;
            return settled;
          }
          call.outcome = outcome.kind;
          effect.outcome = outcome.kind;
          return outcome;
        }
        const root = roots.find(candidate => candidate.chatId === request.chatId);
        if (root === undefined) return { kind: "unknown-chat" };
        emit({ type: "stopping", chatId: request.chatId });
        roots = roots.filter(candidate => candidate.chatId !== request.chatId);
        emit({ type: "membership", chatIds: roots.map(candidate => candidate.chatId) });
        return { kind: "stopped", clearedQueued: 0 };
      },
      cancelStop: (chatId: string) => (guarded ? guard.cancel(chatId) : true),
      pendingStopQuestion: (chatId: string) => (guarded ? guard.pendingQuestion(chatId) : undefined),
      retainStopped: (input: {
        tabId: string;
        chatId: string;
        draft: RetainedDraft;
      }) => {
        if (!guarded) return undefined;
        if (rootOf(input.chatId) === undefined) return undefined;
        return retain(input);
      },
      stoppedRecord: (tabId: string, recordId: string) =>
        guarded ? stoppedRecords.get(JSON.stringify([tabId, recordId])) : undefined,
    },
  } as unknown as ProjectRuntime;

  return {
    projectId,
    runtime,
    effects,
    roots: () => roots.map(root => root.chatId),
    titles,
    stopCalls: () => stopCalls,
    setRootState(chatId, patch) {
      const root = rootOf(chatId);
      if (root === undefined) return false;
      Object.assign(root, patch);
      return true;
    },
    addRoot(root, at) {
      registerRoot(root, at);
    },
    removeRoot(chatId) {
      if (rootOf(chatId) === undefined) return false;
      emit({ type: "stopping", chatId });
      return dropRoot(chatId);
    },
    forceNextStop() {
      forceUnknownChat = true;
    },
    resolveStop(chatId, outcome) {
      const index = pendingCloses.findIndex(pending => pending.call.chatId === chatId);
      if (index < 0) return false;
      const [pending] = pendingCloses.splice(index, 1);
      if (pending === undefined) return false;
      const settled: StopOutcome = outcome === "stopped"
        ? finishClose(pending.call.request, pending.cleared)
        : { kind: "unconfirmed", reason: "close failed" };
      if (outcome === "unconfirmed") guard.settle(chatId);
      pending.call.outcome = settled.kind;
      pending.effect.outcome = settled.kind;
      pending.resolve(settled);
      return true;
    },
    markPagehide(token) {
      return tabContexts.markPagehide(token);
    },
    detached(token) {
      return tabContexts.get(token)?.owner === undefined;
    },
    emitStateChange(chatId) {
      const root = rootOf(chatId);
      if (root === undefined) return false;
      emit({ type: "aggregate", chatId, seam: "onStateChange", args: [entryOf(root).chat.state()] });
      return true;
    },
    emitStoresChange() {
      for (const listener of [...storeListeners]) listener();
    },
    emitAppend(chatId, revision, itemId) {
      emit({ type: "aggregate", chatId, seam: "emit", args: [{ rev: revision, op: { kind: "append", item: { id: itemId } } }] });
    },
    emitChildAppend(chatId, childId, revision, itemId) {
      emit({
        type: "aggregate",
        chatId,
        seam: "onChildOp",
        args: [{ rootChatId: chatId, childId, rev: revision, op: { kind: "append", item: { id: itemId } } }],
      });
    },
    setLaunchOutcome(outcome) {
      launchOutcome = outcome;
    },
    setHistory(entries) {
      historyEntries = entries;
    },
    notices(chatId) {
      return noticesByChat.get(chatId) ?? [];
    },
  };
}

export function createFakeProjects(...projects: readonly FakeProject[]): ProjectRuntimes {
  const byId = new Map(projects.map(project => [project.projectId, project.runtime]));
  return {
    get: (projectId: string) => byId.get(projectId),
    all: () => [...byId.values()],
    onActivated: () => () => {},
  } as unknown as ProjectRuntimes;
}

export type Frame = Record<string, unknown>;

export type FakeClient = {
  frames: Frame[];
  send(message: Record<string, unknown>): void;
  waitFor(predicate: (frame: Frame) => boolean, label: string, from?: number): Promise<Frame>;
  settle(ms?: number): Promise<void>;
  close(): void;
};

export type FakeChannel = {
  origin: string;
  cookie: string;
  connect(): Promise<FakeClient>;
  close(): Promise<void>;
  /** 4G: the installed centers when the option asked for them. */
  messages?: ProjectMessageCenters;
};

export async function startFakeChannel(projects: ProjectRuntimes, options: FakeChannelOptions = {}): Promise<FakeChannel> {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const server = createServer();
  const projectEvents = options.projectEvents ?? createProjectEvents();
  const messages = options.messages === true
    ? createProjectMessageCenters({ projectEvents, dismissals: createMemoryDismissalStore() })
    : undefined;
  createViewChannel(server, auth, {
    projects,
    ports: createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" }),
    runtimeId: "fake-roots-runtime",
    catalogFor: options.catalogFor ?? (() => []),
    saveAgentDefinition: async () => { throw new Error("unused"); },
    removeAgentDefinition: options.removeAgentDefinition ?? (async () => { throw new Error("unused"); }),
    snapshotFor: options.snapshotFor ?? (async () => []),
    projectEvents,
    ...(messages === undefined ? {} : { messages }),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    log: noopLog,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const connect = async (): Promise<FakeClient> => {
    const ws = openSocket(origin, cookie);
    const client = createFrameClient<Frame>(ws);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      await client.waitFor(frame => frame.type === "session/status", "authorized frame");
    } catch (error) {
      client.terminate();
      throw error;
    }
    return {
      frames: client.frames,
      send: message => client.send(message),
      waitFor: (predicate, label, from) => client.waitFor(predicate, label, from),
      settle: (ms = 100) => new Promise(resolve => setTimeout(resolve, ms)),
      close: () => client.terminate(),
    };
  };

  return {
    origin,
    cookie,
    connect,
    ...(messages === undefined ? {} : { messages }),
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

/** Starts a fake channel for one test body and closes every client it opened
 *  plus the channel afterwards, even when the body throws. */
export async function withFakeChannel<T>(
  projects: ProjectRuntimes,
  run: (tools: { channel: FakeChannel; connect(): Promise<FakeClient> }) => Promise<T>,
  options: FakeChannelOptions = {},
): Promise<T> {
  const channel = await startFakeChannel(projects, options);
  const clients: FakeClient[] = [];
  const connect = async (): Promise<FakeClient> => {
    const client = await channel.connect();
    clients.push(client);
    return client;
  };
  try {
    return await run({ channel, connect });
  } finally {
    for (const client of clients) client.close();
    await channel.close();
  }
}
