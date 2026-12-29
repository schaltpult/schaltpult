// The single shared host owner of open-
// conversation presentation/navigation state — selection, navigation
// generation, titles/fallback ordinals, unread markers, drafts/anchors
// presence, per-(chatId,interactionId) partial elicitation input, close
// confirmations, the §7.4 neighbor rule, and OverviewSnapshot publication
// at a host-monotonic overviewRev. The module composes ONLY existing seams
// (registry.onChatsChange + focus, chatService attach presentation seams,
// ChatDisplayStore) — no polling interval, no private field reads, no
// process enumeration. Pure module: no vscode imports.
//
// The snapshot/publication lives in overviewSnapshot.ts, selection and
// navigation in overviewNavigation.ts, attention/close state in
// overviewAttention.ts and the presentation seam + facts dispatch in
// overviewWiring.ts. This module owns the shared presentation state and the
// public facade.

import type {
  ChatOpRouter,
  ChatRegistry,
} from "../chat/chatRegistry.js";
import type { ChatPublishedState, OutEnvelope } from "../chat/chatTypes.js";
import type { ProjectFacts } from "../application/projectFacts.js";
import type { CommandNotice } from "../messages/catalog.js";
import type { ChatDisplayStore } from "../wire/panelState.js";
import { createChatDisplayStore } from "../wire/panelState.js";
import type { OverviewSnapshot, OverviewTurnHealth } from "./contract.js";
import { createExpansionState, createIdleGroupExpansionState } from "./expansion.js";
import type { CancelActivation } from "../subagents/cancellation.js";
import type { RequestOwner } from "../subagents/attention.js";
import { childIdsByChat, resolveOverviewTitle } from "./projection.js";
import { idleGroupParentKeyOf } from "./childRows.js";
import { createOverviewSnapshot, createOverviewDisplay } from "./overviewSnapshot.js";
import { createOverviewNavigation, setElicitationInput, type ActivationOrigin } from "./overviewNavigation.js";
import { createOverviewAttention } from "./overviewAttention.js";
import { createOverviewWiring } from "./overviewWiring.js";

export type { ActivationOrigin };

type CoordinatorRegistryPort = Pick<
  ChatRegistry,
  "get" | "focus" | "focused" | "all" | "onChatsChange"
>;

/** The onStateChange payload (creatingSession rides the seam). */
export type CoordinatorStatePayload = Pick<
  ChatPublishedState,
  "lifecycle" | "turn" | "binding" | "creatingSession" | "turnIdentity"
>;

/** Presentation surface the hosting webview controller (panel.ts) installs.
 * The coordinator owns selection/unread/publication decisions; the view
 * performs the actual webview posts on delegate callbacks. */
export type CoordinatorView = {
  /** §7.1 activation presentation: show-chat + snapshot replay (focusChat's
   * posting body — the coordinator already focused the registry entry).
   * Discriminated — the child leg presents the restricted child view. */
  activate(target: CoordinatorActivation, generation: number): void;
  /** A live op for the displayed, visible conversation was accepted (R6);
   * the view posts it to the webview. */
  delivered(env: OutEnvelope): void;
  onStateChange(chatId: string, state: CoordinatorStatePayload): void;
  onSessionInfo(chatId: string): void;
  onInteractionsChange(chatId: string): void;
  /** Queued-prompt projection changed (posting only). */
  onQueuedChange?(chatId: string): void;
  /** A queued item was rejected whole — restore draft/chips. */
  onQueuedDeliveryFailure?(chatId: string, failure: {
    text: string;
    attachments: readonly import("../attachments/attachmentDraft.js").AttachmentDraft[];
    reason: string;
  }): void;
  /** Child-derived facts changed (publish + nothing else here).
   * `bulk` is forwarded unchanged. */
  onSubagentsChange?(change: { rootChatId: string; childId: string; bulk?: true }): void;
  /** A child timeline op — pure forward, no unread branch
   * (the displayed-child gate lives at the view). */
  onChildOp?(env: {
    rootChatId: string;
    childId: string;
    rev: number;
    op: import("../timeline/types.js").TimelineOp;
  }): void;
  /** Inactivity health change (posting only — never unread/selection). */
  onTurnHealth?(chatId: string, health: import("../host/turnWatchdog.js").TurnHealth): void;
  /** The current stall was dismissed (true) or ended (false). */
  onHealthDismissal?(chatId: string, dismissed: boolean): void;
  /** A pre-session pick failed at send time (inline notice). */
  onOptionError?(chatId: string, configId: string, reason: string): void;
  loadOverlay(chatId: string, up: boolean, label?: string): void;
  /** A chat's unread flag just flipped on. */
  unreadFlagged?(chatId: string): void;
  /** §7.1 same-card reveal: is the given chat already the displayed view?
   * The shared strict displayed predicate: absent = NOT displayed —
   * absence of a positive answer is never display. */
  isDisplayed?(chatId: string, childId?: string): boolean;
};

/** The full activation target — a root conversation or one
 * of its announced children (the root chatId always identifies the owner). */
type CoordinatorActivation =
  | { t: "chat"; chatId: string }
  | { t: "child"; chatId: string; childId: string };

/** §11.3 recommended coordination seam: the coordinator asks for the
 * outgoing chat's freshest UI state before committing a cross-view
 * selection; a live Chat renderer (or the host-mirrored store) answers
 * through acceptCapture. */
type ChatCapturePort = {
  requestOutgoing(chatId: string, generation: number): void;
};

export type OverviewCoordinatorDeps = {
  registry: CoordinatorRegistryPort;
  facts: Pick<ProjectFacts, "subscribe" | "chat" | "all" | "refresh">;
  /** R6 no-re-flag bound owner (panel creates it; both share the instance). */
  opRouter: ChatOpRouter;
  displayStore?: ChatDisplayStore;
  /** Catalog display-name fallback for titles/cards (§5.2 precedence rung 3). */
  agentDisplayName(agentName: string): string;
  /** §5.2 rung 3: persisted-title read port — exact
   * (agentName, cwd, sessionId) historyStore lookup, read-only. */
  pinnedOf?(agentName: string, cwd: string, sessionId: string): boolean;
  historicalTitleOf?(agentName: string, cwd: string, sessionId: string): string | undefined;
  /** Hidden panel makes every chat — including the current one —
   * unread-eligible and blocks the unread clear. Default: visible. */
  panelVisible?(): boolean;
  /** §11.3 capture seam; absent = no live Chat renderer (mirrored state). */
  capture?: ChatCapturePort;
  /** §7.3 non-blocking status message port (4G: the "closed" catalog sentence). */
  notify?: CommandNotice;
};

/** Shared mutable presentation state owned by the coordinator facade and
 * read by the split modules. */
export type OverviewCoreState = {
  readonly deps: OverviewCoordinatorDeps;
  readonly base: ChatDisplayStore;
  display: ChatDisplayStore;
  view: CoordinatorView | undefined;
  gen: number;
  currentId: string | undefined;
  currentChildId: string | undefined;
  lastActiveId: string | undefined;
  readonly everKnown: Set<string>;
  readonly elicitationInputs: Map<string, Map<string, unknown>>;
  readonly creatingSession: Map<string, boolean>;
  readonly ordinals: Map<string, number>;
  readonly closing: Set<string>;
  readonly stalledHealth: Map<string, OverviewTurnHealth>;
  pendingCloseChatId: string | undefined;
  pendingCloseQuestion: number | undefined;
  pendingCapture: { chatId: string; generation: number } | undefined;
  readonly expansion: ReturnType<typeof createExpansionState>;
  readonly idleGroupExpansion: ReturnType<typeof createIdleGroupExpansionState>;
  readonly neighborPreference: Map<string, string | undefined>;
  prevOrder: string[];
  lastAttentionOwner: RequestOwner | undefined;
  disposed: boolean;
  displayed(chatId: string): boolean;
  visible(): boolean;
  unseen(chatId: string): boolean;
};

export type OverviewCoordinator = {
  /** The wrapped store — the single draft/title/unread write point; every
   * content mutation publishes an overview snapshot (equality-deduped). */
  display(): ChatDisplayStore;
  opRouter(): ChatOpRouter;
  setView(view: CoordinatorView | undefined): void;
  /** Monotonic navigation generation; bumped on every activation. */
  navigationGeneration(): number;
  currentChatId(): string | undefined;
  /** The selected child of the current root, if any. */
  currentChildId(): string | undefined;
  /** The full selection target (chat or child). */
  currentTarget(): { t: "chat"; chatId: string } | { t: "child"; chatId: string; childId: string } | undefined;
  lastActiveChatId(): string | undefined;
  /** §7.1 activation: validate membership, bump the generation, focus the
   * registry entry, then hand the presentation to the view. Returns the new
   * navigation generation; false = the chatId no longer identifies an open
   * conversation (zero effects). */
  activate(chatId: string, origin?: ActivationOrigin): number | false;
  /** Accept ONE capture reply — only the reply matching the latest
   * outstanding request's exact (chatId, navigationGeneration) commits;
   * action-shaped payloads are rejected with zero effects. */
  acceptCapture(reply: unknown): boolean;
  /** §12 historical-open completion: re-activate only when this chat is
   * already current (fresh replay) or nothing is selected — a newer user
   * selection always wins; the card still updates via publication. */
  completeActivation(chatId: string): number | false;
  /** (chatId, navigationGeneration) gate for async continuations — a stale
   * or non-member continuation produces zero effects. */
  acceptContinuation(chatId: string, generation: number, childId?: string): boolean;
  /** Null when nothing was cleared (not current / hidden); otherwise
   * `cleared` reports whether the unread flag was dropped and `firstItemId`
   * is the first-unseen slot for the replay snapshot (null when the unread
   * was flagged without an anchor item). */
  markDisplayed(chatId: string): { cleared: boolean; firstItemId: string | null } | null;
  /** Clear ONE child's unread — only under the strict
   * displayed-child predicate (child flow AND matching childId). Routes
   * clearChildUnread (attention.ts) with the coordinator's child selection
   * + the panel's strict isDisplayed as the display port; the ROOT path
   * (markDisplayed) never routes here. Returns false when the child is not
   * a member or not actually displayed. */
  markChildDisplayed(chatId: string, childId: string): boolean;
  /** Clears every root and child; answers the roots that were unread. */
  markAllRead(): string[];
  /** Next surviving card in creation order after the closing chat,
   * else the preceding survivor, else undefined (Chat launcher state). */
  neighborAfter(chatId: string): string | undefined;
  /** §7.4 multi-close (agent removal): the nearest chat not in `closedIds`
   * around `shownChatId`, else undefined. */
  survivorFor(closedIds: readonly string[], shownChatId: string): string | undefined;
  /** §7.4 close-completion: undefined when a newer selection happened since
   * the close started (genAtClose) — the user's pick wins over the rule. */
  selectAfterClose(chatId: string, genAtClose: number): string | undefined;
  /** Arms the single chat-scoped close confirmation ("confirm"). The stop
   * guard decides whether one is needed and supplies its question number.
   * "unknown" = no such chat. */
  requestClose(chatId: string, question?: number): "confirm" | "closing" | "unknown";
  pendingCloseChatId(): string | undefined;
  /** Consume the armed confirmation (confirmed or kept). */
  settleCloseConfirmation(chatId: string): void;
  /** §10.4 approval half: mark the chat Stopping (repeat destructive
   * actions disabled) before the teardown runs. */
  beginStopping(chatId: string): boolean;
  /** Partially entered elicitation values, keyed (chatId,
   * interactionId); invalidated when the request resolves/cancels or the
   * chat retires — never shared across conversations. */
  setElicitationInput(chatId: string, interactionId: string, value: unknown): void;
  elicitationInputOf(chatId: string, interactionId: string): unknown;
  /** §5.2 title precedence for one chat (custom ?? session ?? display name). */
  titleOf(chatId: string, agentName: string): string;
  setTitle(chatId: string, title: string | undefined): void;
  /** Activate the next unresolved request owner —
   * the root's own requests first, then descendants pre-order, round-robin
   * from the last visited owner. false = no owner (command disabled). */
  nextInput(): string | false;
  /** The last visited request owner (inspection/testing). */
  lastAttentionOwner(): { chatId: string; childId?: string } | undefined;
  /** Request turn cancellation for the NAMED chat — never selects it. */
  cancelTurn(chatId: string): boolean;
  /** Unified launcher prefill (agent + cwd) from the named card or,
   * absent one, the current conversation; undefined = recent/default path. */
  launcherPrefill(fromChatId?: string): { agentName: string; cwdDir: string } | undefined;
  /** Close/reconnect/removal: drop the chat's whole presentation record. */
  retire(chatId: string): void;
  /** Announced child ids per open root (validator input). */
  childIdsByChat(): Record<string, readonly string[]>;
  /** Host-owned branch toggle — returns false when the
   * chat or child is not a member (zero effects). */
  toggleExpand(chatId: string, childId: string): boolean;
  /** Host-owned idle-group disclosure toggle — validates
   * the parent has a LIVE idle group before writing; returns false for a
   * forged/emptied group id (zero effects). */
  toggleIdleGroup(chatId: string, groupId: string): boolean;
  /** Validate child membership, then activate the owning root
   * conversation. */
  activateChild(chatId: string, childId: string): number | false;
  /** Route the EXISTING aggregate authorization chain (fresh
   * revalidation inside — hiding is not authorization). */
  cancelChildWork(chatId: string, childId: string): boolean;
  /** The same membership check and aggregate call as `cancelChildWork`, but the aggregate's
   * `CancelActivation` is handed back so a command host can show a refused or failed send;
   * undefined when the child is not a real row or the chat cannot cancel. */
  cancelChildWorkActivation(chatId: string, childId: string): CancelActivation | undefined;
  /** The shared strict displayed predicate as a read-only port
   * (attention routing asks whether a chat is actually displayed). */
  isDisplayed(chatId: string): boolean;
  /** Current OverviewSnapshot (computed on demand; equality-deduped rev). */
  snapshot(): OverviewSnapshot;
  subscribe(callback: (snapshot: OverviewSnapshot) => void): () => void;
  /** A stored fact behind the cards changed (a pin): publish when it shows. */
  refresh(): void;
  dispose(): void;
};

export function createOverviewCoordinator(
  deps: OverviewCoordinatorDeps,
): OverviewCoordinator {
  const base = deps.displayStore ?? createChatDisplayStore();
  const state: OverviewCoreState = {
    deps,
    base,
    display: undefined as unknown as ChatDisplayStore,
    view: undefined,
    gen: 0,
    currentId: undefined,
    currentChildId: undefined,
    lastActiveId: undefined,
    everKnown: new Set(),
    elicitationInputs: new Map(),
    creatingSession: new Map(),
    ordinals: new Map(),
    closing: new Set(),
    stalledHealth: new Map(),
    pendingCloseChatId: undefined,
    pendingCloseQuestion: undefined,
    pendingCapture: undefined,
    expansion: createExpansionState(),
    idleGroupExpansion: createIdleGroupExpansionState(),
    neighborPreference: new Map(),
    prevOrder: [],
    lastAttentionOwner: undefined,
    disposed: false,
    displayed(chatId: string): boolean {
      // The predicate names the FULL target — while a child is selected
      // only the child view is display (the root transcript is not shown).
      return state.view !== undefined && state.view.isDisplayed?.(chatId, state.currentChildId) === true;
    },
    visible(): boolean {
      return deps.panelVisible?.() ?? true;
    },
    unseen(chatId: string): boolean {
      return !state.displayed(chatId) || !state.visible();
    },
  };
  const snap = createOverviewSnapshot(state, { syncOrder: () => navigation.syncOrder() });
  state.display = createOverviewDisplay(base, () => snap.publish());
  const navigation = createOverviewNavigation(state, snap);
  const attention = createOverviewAttention(state, snap, navigation);
  const wiring = createOverviewWiring(state, snap, navigation, attention, { retire });

  function retire(chatId: string): void {
    state.elicitationInputs.delete(chatId);
    state.creatingSession.delete(chatId);
    snap.retireChat(chatId); // ordinals.delete
    state.closing.delete(chatId);
    state.stalledHealth.delete(chatId);
    state.expansion.retire(chatId); // The per-root expansion record drops with the chat
    state.idleGroupExpansion.retire(chatId); // So does the group record
    if (state.pendingCloseChatId === chatId) {
      state.pendingCloseChatId = undefined;
      state.pendingCloseQuestion = undefined;
    }
    if (state.pendingCapture?.chatId === chatId) state.pendingCapture = undefined;
    if (state.currentId === chatId) {
      state.currentId = undefined;
      state.currentChildId = undefined; // The child selection drops with the root
    }
    state.display.retire(chatId); // publishes
  }

  // Registry membership/focus (§11.5 source 1) — also retires retired state.
  navigation.syncOrder();
  for (const id of state.prevOrder) state.everKnown.add(id);

  const unsubscribeFacts = wiring.subscribeFacts();

  return {
    display: () => state.display,
    opRouter: () => deps.opRouter,
    setView: (v) => {
      state.view = v;
    },
    navigationGeneration: () => state.gen,
    // The three selection surfaces (snapshot projection,
    // currentChildId, currentTarget) consult the SAME announced-child
    // membership — a retired child fails it everywhere, so the child view
    // can never keep reporting a child whose transcript died with its
    // generation.
    currentChatId: () => (state.currentId !== undefined && deps.registry.get(state.currentId) !== undefined ? state.currentId : undefined),
    currentChildId: () => (snap.announcedChildStillLive() ? state.currentChildId : undefined),
    currentTarget: () => {
      if (state.currentId === undefined || deps.registry.get(state.currentId) === undefined) return undefined;
      return !snap.announcedChildStillLive()
        ? { t: "chat" as const, chatId: state.currentId }
        : state.currentChildId === undefined
        ? { t: "chat" as const, chatId: state.currentId }
        : { t: "child" as const, chatId: state.currentId, childId: state.currentChildId };
    },
    lastActiveChatId: () => state.lastActiveId,
    activate: navigation.activate,
    acceptCapture: navigation.acceptCapture,
    completeActivation: navigation.completeActivation,
    acceptContinuation: navigation.acceptContinuation,
    markDisplayed: attention.markDisplayed,
    markChildDisplayed: attention.markChildDisplayed,
    markAllRead: attention.markAllRead,
    neighborAfter: navigation.neighborAfter,
    survivorFor: navigation.survivorFor,
    selectAfterClose: navigation.selectAfterClose,
    requestClose: attention.requestClose,
    pendingCloseChatId: attention.pendingCloseChatId,
    settleCloseConfirmation: attention.settleCloseConfirmation,
    beginStopping: attention.beginStopping,
    nextInput: attention.nextInput,
    lastAttentionOwner: () => state.lastAttentionOwner,
    cancelTurn: navigation.cancelTurnOf,
    launcherPrefill: navigation.launcherPrefill,
    setElicitationInput: (chatId, interactionId, value) => setElicitationInput(state, chatId, interactionId, value),
    elicitationInputOf: (chatId, interactionId) => state.elicitationInputs.get(chatId)?.get(interactionId),
    titleOf: (chatId, agentName) => {
      const entry = deps.registry.get(chatId);
      const sessionId = entry?.chat.state().sessionId;
      return resolveOverviewTitle({
        custom: base.titleOf(chatId),
        session: entry?.chat.sessionTitle(),
        historical: entry !== undefined && sessionId !== undefined
          ? deps.historicalTitleOf?.(entry.agentName, entry.cwd, sessionId)
          : undefined,
        displayName: deps.agentDisplayName(agentName),
      });
    },
    setTitle: (chatId, title) => state.display.setTitle(chatId, title),
    retire,
    isDisplayed: (chatId) => state.displayed(chatId),
    childIdsByChat: () => childIdsByChat(snap.liveEntries().map((entry) => ({
      chatId: entry.chatId,
      childIds: snap.childRowsOf(entry).map((r) => r.childId),
    }))),
    toggleExpand: (chatId, childId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return false;
      if (!snap.hasRealChild(entry, childId)) return false; // real-child membership
      state.expansion.toggle(chatId, childId);
      snap.publish();
      return true;
    },
    toggleIdleGroup: (chatId, groupId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return false;
      // Validate the parent has a LIVE idle group — the intent's
      // group id must be an announced group row right now (a forged id or a
      // group that has emptied is not live; regrouping is read-only).
      const groupRow = snap.childRowsOf(entry).find(
        (r) => r.childId === groupId && r.idleGroup !== undefined,
      );
      const idleGroup = groupRow?.idleGroup;
      if (idleGroup === undefined) return false;
      // The group row's own id is minted from the parent key (one scheme).
      const parentKey = idleGroupParentKeyOf(idleGroup.groupId);
      if (parentKey === undefined) return false;
      state.idleGroupExpansion.toggle(chatId, parentKey);
      snap.publish();
      return true;
    },
    activateChild: (chatId, childId) => navigation.activate(chatId, "overview", childId),
    cancelChildWork: (chatId, childId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return false;
      if (!snap.hasRealChild(entry, childId)) return false;
      entry.chat.cancelChildWork(childId);
      return true;
    },
    cancelChildWorkActivation: (chatId, childId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return undefined;
      if (!snap.hasRealChild(entry, childId)) return undefined;
      return entry.chat.cancelChildWork(childId);
    },
    refresh: snap.refresh,
    snapshot: snap.snapshot,
    subscribe: snap.subscribe,
    dispose: () => {
      if (state.disposed) return;
      state.disposed = true;
      snap.dispose();
      state.view = undefined;
      unsubscribeFacts();
      // Full presentation-ownership release: no per-chat
      // record, capture or continuation outlives this coordinator.
      state.elicitationInputs.clear();
      state.creatingSession.clear();
      state.ordinals.clear();
      state.closing.clear();
      state.stalledHealth.clear();
      state.neighborPreference.clear();
      state.prevOrder = [];
      state.everKnown.clear();
      state.pendingCloseChatId = undefined;
      state.pendingCloseQuestion = undefined;
      state.pendingCapture = undefined;
      state.currentId = undefined;
      state.currentChildId = undefined;
      state.lastActiveId = undefined;
      state.lastAttentionOwner = undefined;
    },
  };
}
