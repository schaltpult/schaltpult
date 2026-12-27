// The single shared host owner of open-
// conversation presentation/navigation state — selection, navigation
// generation, titles/fallback ordinals, unread markers, drafts/anchors
// presence, per-(chatId,interactionId) partial elicitation input, close
// confirmations, the §7.4 neighbor rule, and OverviewSnapshot publication
// at a host-monotonic overviewRev. The module composes ONLY existing seams
// (registry.onChatsChange + focus, chatService attach presentation seams,
// ChatDisplayStore) — no polling interval, no private field reads, no
// process enumeration. Pure module: no vscode imports.

import type {
  ChatOpRouter,
  ChatRegistry,
  ChatRegistryEntry,
} from "../chat/chatRegistry.js";
import type { OutEnvelope } from "../chat/chatTypes.js";
import type { AggregateViewSeams } from "../application/chatService.js";
import type { ProjectFacts } from "../application/projectFacts.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import { provisionalBinding } from "../connection/sessionBinding.js";
import type { CommandNotice } from "../messages/catalog.js";
import type { ChatDisplayStore } from "../wire/panelState.js";
import { createChatDisplayStore } from "../wire/panelState.js";
import { createEmitter } from "../util/emitter.js";
import { pendingRequestKindsOf, projectCard, type PendingRequest } from "./projection.js";
import type {
  CardConfirmation,
  ChildRowSummary,
  OverviewPermittedAction,
  OverviewSnapshot,
  OverviewTurnHealth,
} from "./contract.js";
import { buildRootSnapshot, cardConfirmationOf, scheduledPromptCount, type RootFacts } from "./rootsProjection.js";
import { createExpansionState } from "./expansion.js";
import { createIdleGroupExpansionState } from "./expansion.js";
import { flattenSubagentRows, type SubagentTreeView } from "./treeProjection.js";
import {
  descendantSummaryOf,
  parentKeyOf,
  projectChildRows,
  realChildRows,
  attentionDescendantsOf,
} from "./childRows.js";
import type { CancelActivation } from "../subagents/cancellation.js";
import { clearChildUnread, nextInputOwner, type RequestOwner, type RootAttentionInput } from "../subagents/attention.js";
import { isObjectLike } from "../util/guards.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import { cancelLiveTurn, mayPresentCompletedChat } from "../application/chatCommands.js";

type CoordinatorRegistryPort = Pick<
  ChatRegistry,
  "get" | "focus" | "focused" | "all" | "onChatsChange"
>;

/** The onStateChange payload (creatingSession rides the seam). */
type CoordinatorStatePayload = {
  lifecycle: LifecycleState;
  turn: TurnState;
  binding?: SessionBinding;
  creatingSession: boolean;
  /** The live turn's captured-cancel identity. */
  turnIdentity: TurnIdentity;
};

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

/** §7.1/§12 activation provenance — every selection entry point names itself. */
export type ActivationOrigin = "panel" | "overview" | "history" | "palette" | "completion" | "attention";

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
  /** Next surviving card in creation order after the closing chat,
   * else the preceding survivor, else undefined (Chat launcher state). */
  neighborAfter(chatId: string): string | undefined;
  /** §7.4 close-completion: undefined when a newer selection happened since
   * the close started (genAtClose) — the user's pick wins over the rule. */
  selectAfterClose(chatId: string, genAtClose: number): string | undefined;
  /** Arms the single chat-scoped close confirmation ("confirm"). The stop
   * guard decides whether one is needed. "unknown" = no such chat. */
  requestClose(chatId: string): "confirm" | "closing" | "unknown";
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
  let gen = 0;
  let currentId: string | undefined;
  let currentChildId: string | undefined;
  let lastActiveId: string | undefined;
  let view: CoordinatorView | undefined;
  const base = deps.displayStore ?? createChatDisplayStore();
  const visible = () => deps.panelVisible?.() ?? true;

  // Shared strict displayed predicate — the ONE gate for timeline,
  // lifecycle/state and interaction delivery: a current attached view AND a
  // positive isDisplayed answer for this chat are required. No view, no
  // predicate, or a negative answer is not display.
  function displayed(chatId: string): boolean {
    // The predicate names the FULL target — while a child is selected
    // only the child view is display (the root transcript is not shown).
    return view !== undefined && view.isDisplayed?.(chatId, currentChildId) === true;
  }
  /** Not displayed, or the panel is hidden: the user cannot see the change. */
  const unseen = (chatId: string): boolean => !displayed(chatId) || !visible();

  // §11.1 shared presentation state
  const elicitationInputs = new Map<string, Map<string, unknown>>();
  const creatingSession = new Map<string, boolean>();
  const ordinals = new Map<string, number>();
  let ordinalSeq = 0;
  const closing = new Set<string>();
  /** Independent per-chat "possibly stalled" health, published by the
   * watchdog through the chatService seam. Healthy clears the record — the
   * snapshot omits the field entirely (absence is explicit health). */
  const stalledHealth = new Map<string, OverviewTurnHealth>();
  let pendingCloseChatId: string | undefined;
  let disposed = false;
  /** ChatIds that were ever open — distinguishes "closed before
   * activation" (status message) from "never existed" (silent no-op).
   * Lifetime registry: deliberately never pruned (unlike the per-chat maps
   * `retire` clears) — a removed chat must still answer "closed before
   * activation". Bounded by chats ever opened in this host session. */
  const everKnown = new Set<string>();
  /** The one outstanding capture request; replaced by each new
   * cross-chat activation, consumed by the first accepted reply. */
  let pendingCapture: { chatId: string; generation: number } | undefined;
  /** Host-owned expansion — instance state, never module
   * scope; survives overview recreation by construction. */
  const expansion = createExpansionState();
  /** Host-owned IDLE-GROUP expansion — the inverted-default
   * twin (absent record = collapsed); instance state, never module scope. */
  const idleGroupExpansion = createIdleGroupExpansionState();

  // --- Publication: full snapshots, equality dedup ----------

  let overviewRev = 0;
  let lastJson = "";
  let lastSnapshot: OverviewSnapshot | undefined;
  const subscribers = createEmitter<[OverviewSnapshot]>({ snapshot: false });

  function ordinalOf(chatId: string): number {
    let ordinal = ordinals.get(chatId);
    if (ordinal === undefined) {
      ordinal = ++ordinalSeq;
      ordinals.set(chatId, ordinal);
    }
    return ordinal;
  }

  function pendingRequestsOf(entry: ChatRegistryEntry): PendingRequest[] {
    return pendingRequestKindsOf(
      deps.facts.chat(entry.chatId)?.pendingInteractions,
      () => entry.chat.pendingInteractions(),
    );
  }

  function permittedActionsOf(entry: ChatRegistryEntry): OverviewPermittedAction[] {
    const turn = entry.chat.state().turn.phase;
    const actions: OverviewPermittedAction[] = ["rename", "mark-unread", "stop-and-close", "new-with-agent"];
    // A pin is remembered for the session.
    if (entry.chat.state().sessionId !== undefined && deps.pinnedOf !== undefined) actions.push("pin");
    if (turn === "running" || turn === "waiting" || turn === "cancelRequested") {
      actions.push("cancel-turn");
    }
    // The confirmed-Restart hint follows the same live-turn truth the
     // Recovery authority itself revalidates (renderer hint only).
    if (turn === "running" || turn === "cancelRequested") {
      actions.push("restart-request");
    }
    return actions;
  }

  /** The read seam — absent on aggregates without a tree. */
  function subagentTreeOf(entry: ChatRegistryEntry): SubagentTreeView | undefined {
    // Child notifications are debounced; navigation must see changes before delivery.
    deps.facts.refresh(entry.chatId);
    return deps.facts.chat(entry.chatId)?.children;
  }

  /** The changed child's node — the unread-flag write
   * target on the child-change seam (view-state slot, never the transcript). */
  function childNodeOf(entry: ChatRegistryEntry, childId: string):
     | { setViewState(patch: import("../subagents/childNode.js").ChildViewState): void }
     | undefined {
    return entry.chat.childNodes().find((n) => n.childId === childId);
  }

  /** Flat announcement-order child rows with
   * host-computed hidden facts. One rule set serves both hosts — the shared
   * pure projection receives this connection's own expansion/selection. */
  function childRowsOf(entry: ChatRegistryEntry): readonly ChildRowSummary[] {
    return projectChildRows({
      view: subagentTreeOf(entry),
      collapsed: new Set(expansion.collapsedOf(entry.chatId)),
      isIdleGroupExpanded: (key) => idleGroupExpansion.isExpanded(entry.chatId, key),
      // The selection union is a READ-only input — a row on
      // the path to the currently selected child is never hidden while
      // selected; deselecting re-applies the stored user state.
      selectedChildId: entry.chatId === currentId ? currentChildId : undefined,
    });
  }

  /** REAL children only — the host-minted `ig:` group rows are
   * announced for the validator's membership gate, but they are never valid
   * targets for selection, branch toggles or child cancellation. */
  function realChildRowsOf(entry: ChatRegistryEntry): readonly ChildRowSummary[] {
    return realChildRows(childRowsOf(entry));
  }

  function buildSnapshot(): Omit<OverviewSnapshot, "overviewRev"> {
    const entries = deps.facts.all().flatMap((facts) => {
      const entry = deps.registry.get(facts.chatId);
      return entry === undefined ? [] : [entry];
    });
    const roots: RootFacts[] = entries.map((entry) => {
      const state = entry.chat.state();
      const children = childRowsOf(entry);
      const facts = deps.facts.chat(entry.chatId);
      const userTitle = base.titleOf(entry.chatId);
      const sessionTitle = facts?.sessionTitle ?? entry.chat.sessionTitle();
      // Rung 3: read-only persisted-title input (no
      // timers/IPC/writes; publish's equality dedup guards overviewRev).
      const historicalTitle = state.sessionId !== undefined
        ? deps.historicalTitleOf?.(entry.agentName, entry.cwd, state.sessionId)
        : undefined;
      const descendantSummary = descendantSummaryOf(children);
      return {
        chatId: entry.chatId,
        agentName: entry.agentName,
        agentDisplayName: deps.agentDisplayName(entry.agentName),
        cwd: entry.cwd,
        lifecycle: state.lifecycle,
        turn: state.turn,
        binding: state.binding ?? provisionalBinding(),
        creatingSession: creatingSession.get(entry.chatId) ?? false,
        stopping: closing.has(entry.chatId),
        pendingRequests: pendingRequestsOf(entry),
        ...(userTitle !== undefined ? { userTitle } : {}),
        ...(sessionTitle !== undefined ? { sessionTitle } : {}),
        ...(historicalTitle !== undefined ? { historicalTitle } : {}),
        pinned: state.sessionId !== undefined && deps.pinnedOf?.(entry.agentName, entry.cwd, state.sessionId) === true,
        ordinal: facts?.ordinal ?? ordinalOf(entry.chatId),
        unread: base.hasUnread(entry.chatId),
        hasDraft: base.draftOf(entry.chatId).length > 0,
        // Host-computed queued count rides the card
        // projection (the aggregate owns every queue fact).
        queued: entry.chat.queuedProjection().count,
        scheduled: scheduledPromptCount(entry.chat),
        background: state.background.length,
        permittedActions: permittedActionsOf(entry),
        ...(stalledHealth.has(entry.chatId) ? { health: stalledHealth.get(entry.chatId) } : {}),
        ...(state.lastActivityAt !== undefined ? { lastActivityAt: state.lastActivityAt } : {}),
        ...(state.sessionId !== undefined ? { sessionId: state.sessionId } : {}),
        // Children ride the card only when the tree has rows (empty — a childless card carries no children/disclosure at all).
        // A waiting subagent counts for "Next input", as in the browser.
        ...(children.length > 0 ? { children, descendants: attentionDescendantsOf(children) } : {}),
        // The descendant rollup survives collapse
        // and never reports errors.
        ...(descendantSummary !== undefined ? { descendantSummary } : {}),
      };
    });
    const confirmations: CardConfirmation[] =
      pendingCloseChatId !== undefined && deps.registry.get(pendingCloseChatId) !== undefined
        ? [cardConfirmationOf(pendingCloseChatId, base.draftOf(pendingCloseChatId).length > 0, deps.registry.get(pendingCloseChatId)?.chat)]
        : [];
    return buildRootSnapshot({
      roots,
      selection:
        currentId !== undefined && deps.registry.get(currentId) !== undefined
          ? currentChildId !== undefined &&
              realChildRowsOf(deps.registry.get(currentId)!).some((r) => r.childId === currentChildId)
            ? { t: "child", chatId: currentId, childId: currentChildId }
            : { t: "conversation", chatId: currentId }
          : { t: "none" },
      ...(confirmations.length > 0 ? { confirmations } : {}),
    });
  }

  /** Is the selected child still an announced member of
   * the focused root's tree? Retirement (generation retire/loss) drops the
   * child from the live tree, so the selection falls back to the root —
   * the snapshot projection, currentChildId and currentTarget all read
   * this ONE membership check and can never disagree. */
  function announcedChildStillLive(): boolean {
    if (currentId === undefined || currentChildId === undefined) return true; // no child selected — nothing to invalidate
    const entry = deps.registry.get(currentId);
    return entry !== undefined && realChildRowsOf(entry).some((r) => r.childId === currentChildId);
  }

  function publish(): void {
    syncOrder(); // keep the cached creation order fresh for §7.4
    const next = buildSnapshot();
    const json = JSON.stringify(next);
    if (json === lastJson) return; // equal content — no bump, no publish
    lastJson = json;
    overviewRev += 1;
    lastSnapshot = { overviewRev, ...next };
    subscribers.emit(lastSnapshot);
  }

  // --- Display store: single write point, publishes on content changes ----

  const display: ChatDisplayStore = {
    draftOf: (id) => base.draftOf(id),
    draftRevisionOf: (id) => base.draftRevisionOf(id),
    setDraft(id: string, text: string) {
      base.setDraft(id, text);
      publish();
    },
    anchorOf: (id) => base.anchorOf(id),
    setAnchor: (id: string, anchor: import("../wire/panelState.js").ChatAnchor) => base.setAnchor(id, anchor),
    attachmentsOf: (id) => base.attachmentsOf(id),
    setAttachments(id: string, attachments) {
      base.setAttachments(id, attachments);
      publish();
    },
    titleOf: (id) => base.titleOf(id),
    setTitle(id: string, title: string | undefined) {
      base.setTitle(id, title);
      publish();
    },
    hasUnread: (id) => base.hasUnread(id),
    flagUnread(id: string, firstItemId: string | null) {
      const changed = base.flagUnread(id, firstItemId);
      if (changed) publish();
      return changed;
    },
    clearUnread(id: string) {
      const first = base.clearUnread(id);
      publish();
      return first;
    },
    isLoading: (id) => base.isLoading(id),
    loadLabelOf: (id) => base.loadLabelOf(id),
    setLoading: (id, up, label) => base.setLoading(id, up, label),
    retainedDraftChars: () => base.retainedDraftChars(),
    retire: (id) => {
      base.retire(id);
      publish();
    },
  };

  function flag(chatId: string, itemId: string | null): void {
    if (deps.registry.get(chatId) === undefined) return;
    if (display.flagUnread(chatId, itemId)) view?.unreadFlagged?.(chatId);
  }

  /** A hidden panel flags only new pending attention, never a settlement. */
  function flagInteractionChange(chatId: string): void {
    if (!unseen(chatId)) return;
    if (!visible() && (deps.registry.get(chatId)?.chat.pendingInteractions().length ?? 0) === 0) return;
    flag(chatId, null);
  }

  function dropSettledInputs(chatId: string): void {
    const inputs = elicitationInputs.get(chatId);
    if (inputs === undefined || inputs.size === 0) return;
    const entry = deps.registry.get(chatId);
    const pendingIds = new Set(
      (entry?.chat.pendingInteractions() ?? []).map((i) => i.interactionId),
    );
    for (const interactionId of [...inputs.keys()]) {
      if (!pendingIds.has(interactionId)) inputs.delete(interactionId);
    }
  }

  // --- Activation / navigation generation ----------------------

  function activate(
    chatId: string,
    origin: ActivationOrigin = "panel",
    childId?: string,
  ): number | false {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) {
      if (everKnown.has(chatId)) deps.notify?.("chat.already-closed");
      return false;
    }
    // A child activation validates the OWNING ROOT's
    // announced-child membership — children are never registered as
    // process-owning chats, so this is the only membership there is.
    if (childId !== undefined && !realChildRowsOf(entry).some((r) => r.childId === childId)) {
      return false;
    }
    syncOrder();
    const sameCard = chatId === currentId && childId === currentChildId;
    const alreadyDisplayed = sameCard && displayed(chatId);
    // Request the outgoing chat's freshest UI state BEFORE committing
    // the new selection; tagged with the committing generation so only the
    // matching reply is ever accepted.
    const outgoing = sameCard ? undefined : currentId;
    if (outgoing !== undefined && deps.capture !== undefined && deps.registry.get(outgoing) !== undefined) {
      pendingCapture = { chatId: outgoing, generation: gen + 1 };
      deps.capture.requestOutgoing(outgoing, gen + 1);
    } else {
      pendingCapture = undefined; // no live capture outstanding (mirrored fallback)
    }
    gen += 1;
    currentId = chatId;
    currentChildId = childId;
    lastActiveId = chatId;
    everKnown.add(chatId);
    deps.registry.focus(chatId);
    // Activating the already-current card from a CROSS-VIEW entry
    // (overview/history/palette) reveals Chat without rebuilding its
    // transcript or resetting drafts/selection/scroll. Panel-internal
    // re-focus (reload tails, ready replay, the tab strip) and
    // completion replays keep the presentation.
    const crossView = origin === "overview" || origin === "history" || origin === "palette";
    if (!alreadyDisplayed || !crossView) {
      view?.activate(
        childId === undefined
          ? { t: "chat", chatId }
          : { t: "child", chatId, childId },
        gen,
      );
    }
    publish();
    return gen;
  }

  const CAPTURE_KEYS = new Set([
    "t", "chatId", "navigationGeneration", "draft", "anchorItemId", "pinned", "elicitationInputs",
  ]);

  function acceptCapture(reply: unknown): boolean {
    const outstanding = pendingCapture;
    if (outstanding === undefined) return false;
    if (!isObjectLike(reply)) return false;
    const r = reply;
    if (r.t !== "chat-capture") return false;
    if (r.chatId !== outstanding.chatId || r.navigationGeneration !== outstanding.generation) return false;
    // UI-state fields ONLY — any action-shaped key rejects the
    // whole reply with zero effects.
    for (const key of Object.keys(r)) {
      if (!CAPTURE_KEYS.has(key)) return false;
    }
    if (r.draft !== undefined && typeof r.draft !== "string") return false;
    if (r.anchorItemId !== undefined && r.anchorItemId !== null && typeof r.anchorItemId !== "string") return false;
    if (r.pinned !== undefined && typeof r.pinned !== "boolean") return false;
    const inputs = r.elicitationInputs;
    if (inputs !== undefined) {
      if (!Array.isArray(inputs)) return false;
      for (const item of inputs) {
        if (!isObjectLike(item) || typeof item.interactionId !== "string") {
          return false;
        }
      }
    }
    if (deps.registry.get(outstanding.chatId) === undefined) return false; // retired meanwhile
    pendingCapture = undefined; // one-shot: the matching reply consumed the request
    if (r.draft !== undefined) display.setDraft(outstanding.chatId, r.draft);
    if (r.anchorItemId !== undefined || r.pinned !== undefined) {
      display.setAnchor(outstanding.chatId, {
        anchorItemId: (r.anchorItemId as string | null | undefined) ?? undefined,
        pinned: r.pinned === true,
      });
    }
    if (Array.isArray(inputs)) {
      for (const item of inputs as { interactionId: string; value: unknown }[]) {
        setElicitationInput(outstanding.chatId, item.interactionId, item.value);
      }
    }
    return true;
  }

  function completeActivation(chatId: string): number | false {
    if (deps.registry.get(chatId) === undefined) return false;
    if (!mayPresentCompletedChat(currentId, chatId, announcedChildStillLive() ? currentChildId : undefined)) {
      publish(); // §12: the card updates; the newer user selection survives
      return false;
    }
    return activate(chatId, "completion");
  }

  function setElicitationInput(chatId: string, interactionId: string, value: unknown): void {
    let inputs = elicitationInputs.get(chatId);
    if (inputs === undefined) {
      inputs = new Map();
      elicitationInputs.set(chatId, inputs);
    }
    inputs.set(interactionId, value);
  }

  function acceptContinuation(chatId: string, generation: number, childId?: string): boolean {
    // The child leg — a continuation pinned to a superseded child or
    // root target (same chat, different target) is stale with zero effects.
    return (
      generation === gen &&
      chatId === currentId &&
      childId === currentChildId &&
      deps.registry.get(chatId) !== undefined
    );
  }

  function markDisplayed(chatId: string): { cleared: boolean; firstItemId: string | null } | null {
    if (chatId !== currentId || !visible()) return null;
    // Null = nothing was cleared (not current/hidden); otherwise
    // `cleared` distinguishes "cleared, no anchor item" from "nothing cleared".
    return display.clearUnread(chatId);
  }

  // The child's unread clears ONLY when the child
  // transcript is actually displayed under the strict predicate (the pure
  // fold clearChildUnread consumes the same predicate — the root view
  // satisfies nothing here; markDisplayed is never the child path).
  function markChildDisplayed(chatId: string, childId: string): boolean {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return false;
    if (!childRowsOf(entry).some((r) => r.childId === childId)) return false; // announced-child membership
    if (chatId !== currentId || currentChildId !== childId || !displayed(chatId) || !visible()) return false;
    const tree = subagentTreeOf(entry);
    const node = childNodeOf(entry, childId);
    if (tree === undefined || node === undefined) return false;
    // The pure fold IS the source of truth for the strict display predicate:
    // its output names exactly the children whose unread cleared, and those
    // slots (only) are written below (presence semantics — clearing DELETES
    // the slot; null means "flagged without an anchor").
    const rows = flattenSubagentRows(tree);
    // The fold consumes ONE predicate; the early guards above already pinned
    // (chatId === currentId && currentChildId === childId), so this is the
    // same strict displayed-child predicate in its single pure form.
    const childTranscriptDisplayed = (id: string): boolean => id === childId && displayed(chatId) && visible();
    const cleared = clearChildUnread(
      {
        chatId,
        generation: gen,
        ownPrimary: projectCard({
          lifecycle: entry.chat.state().lifecycle,
          turn: entry.chat.state().turn,
          binding: entry.chat.state().binding ?? provisionalBinding(),
          creatingSession: creatingSession.get(chatId) ?? false,
          stopping: closing.has(chatId),
          pendingRequests: pendingRequestsOf(entry),
        }).primary,
        ownPendingRequests: pendingRequestsOf(entry).length,
        ownUnread: base.hasUnread(chatId),
        descendants: rows.map((r) => ({
          childId: r.childId,
          pendingRequests: r.needsInput ? 1 : 0,
          unread: r.unread,
        })),
      },
      childTranscriptDisplayed,
    ).filter((d) => rows.some((r) => r.childId === d.childId && r.unread) && !d.unread)
      .map((d) => d.childId);
    // The fold's output is the sole driver of the slot writes: exactly the
    // children it cleared (only the displayed child can ever qualify) get
    // their unread slot deleted here.
    if (cleared.includes(childId)) {
      node.setViewState({ unreadMarker: undefined });
      deps.facts.refresh(chatId);
    }
    publish();
    return true;
  }

  /** Diff the cached creation order against the live set so removals are
   * detected even when the registry port does not notify (test fakes and
   * wrapped registries) — §7.4 needs the pre-removal neighbor. */
  function syncOrder(): void {
    const entries = deps.facts.all().flatMap((facts) => {
      const entry = deps.registry.get(facts.chatId);
      return entry === undefined ? [] : [entry];
    });
    const live = new Set(entries.map((e) => e.chatId));
    for (let i = 0; i < prevOrder.length; i++) {
      const id = prevOrder[i];
      if (live.has(id)) continue;
      const neighbor = prevOrder[i + 1] ?? prevOrder[i - 1];
      neighborPreference.set(id, neighbor !== undefined && live.has(neighbor) ? neighbor : undefined);
    }
    prevOrder = entries.map((e) => e.chatId);
  }

  function neighborAfter(chatId: string): string | undefined {
    syncOrder();
    const entries = deps.facts.all().flatMap((facts) => {
      const entry = deps.registry.get(facts.chatId);
      return entry === undefined ? [] : [entry];
    });
    const i = entries.findIndex((e) => e.chatId === chatId);
    if (i === -1) {
      // Already removed (external close): resolve from the cached creation
      // order captured at the removal event.
      return neighborPreference.get(chatId);
    }
    return entries[i + 1]?.chatId ?? entries[i - 1]?.chatId;
  }

  function selectAfterClose(chatId: string, genAtClose: number): string | undefined {
    // Only a newer selection of a DIFFERENT chat suppresses the survivor
    // rule — panel-internal re-focus of the closing chat itself bumps `gen`
    // (§7.1 reload tails, ready replay) without being a survivor selection.
    if (genAtClose !== gen && currentId !== chatId) return undefined;
    return neighborAfter(chatId);
  }

  function requestClose(chatId: string): "confirm" | "closing" | "unknown" {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return "unknown";
    if (closing.has(chatId)) return "closing"; // §10.4: repeat destructive disabled while pending
    pendingCloseChatId = chatId;
    publish();
    return "confirm";
  }

  function pendingClose(): string | undefined {
    return pendingCloseChatId !== undefined && deps.registry.get(pendingCloseChatId) !== undefined
      ? pendingCloseChatId
      : undefined;
  }

  function settleCloseConfirmation(chatId: string): void {
    if (pendingCloseChatId === chatId) {
      pendingCloseChatId = undefined;
      publish();
    }
  }

  function beginStopping(chatId: string): boolean {
    if (deps.registry.get(chatId) === undefined) return false;
    closing.add(chatId);
    publish();
    return true;
  }

  // The §8.2 seam generalizes to RequestOwner — the same
  // stable creation ordering (roots, then descendants pre-order per root)
  // the pure attention module owns.
  function rootAttentionInputs(): RootAttentionInput[] {
    return deps.facts.all().flatMap((facts) => {
      const entry = deps.registry.get(facts.chatId);
      return entry === undefined ? [] : [entry];
    }).map((entry) => {
      const state = entry.chat.state();
      const tree = subagentTreeOf(entry);
      const pending = pendingRequestsOf(entry);
      const children = tree ? flattenSubagentRows(tree) : [];
      return {
        chatId: entry.chatId,
        generation: gen,
        ownPrimary: projectCard({
          lifecycle: state.lifecycle,
          turn: state.turn,
          binding: state.binding ?? provisionalBinding(),
          creatingSession: creatingSession.get(entry.chatId) ?? false,
          stopping: closing.has(entry.chatId),
          pendingRequests: pending,
        }).primary,
        // own* stays strictly root-scoped: child requests never claim the
        // root issued them — they ride the descendants tree only.
        ownPendingRequests: pending.filter((r) => r.settled !== true).length,
        ownUnread: base.hasUnread(entry.chatId),
        descendants: children.map((r) => ({
          childId: r.childId,
          pendingRequests: r.needsInput ? 1 : 0,
          unread: r.unread,
        })),
      };
    });
  }

  let lastAttentionOwner: RequestOwner | undefined;

  function nextInput(): string | false {
    const owner = nextInputOwner(rootAttentionInputs(), lastAttentionOwner);
    if (owner === undefined) return false;
    lastAttentionOwner = owner;
    const activated = activate(owner.chatId, "palette", owner.childId);
    return activated === false ? false : owner.chatId;
  }

  /** Cancellation for the NAMED chat — selection never moves. */
  function cancelTurnOf(chatId: string): boolean {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return false;
    // Capture the live turn identity at action time; the
    // aggregate's guarded cancel revalidates it immediately before effect.
    const cancel = cancelLiveTurn(entry.chat);
    if (!cancel.acted) return false;
    void cancel.accepted;
    return true;
  }

  function launcherPrefill(fromChatId?: string): { agentName: string; cwdDir: string } | undefined {
    const source = fromChatId !== undefined ? fromChatId : currentId;
    if (source === undefined) return undefined;
    const entry = deps.registry.get(source);
    if (entry === undefined) return undefined;
    return { agentName: entry.agentName, cwdDir: entry.cwd };
  }

  function retire(chatId: string): void {
    elicitationInputs.delete(chatId);
    creatingSession.delete(chatId);
    ordinals.delete(chatId);
    closing.delete(chatId);
    stalledHealth.delete(chatId);
    expansion.retire(chatId); // The per-root expansion record drops with the chat
    idleGroupExpansion.retire(chatId); // So does the group record
    if (pendingCloseChatId === chatId) pendingCloseChatId = undefined;
    if (pendingCapture?.chatId === chatId) pendingCapture = undefined;
    if (currentId === chatId) {
      currentId = undefined;
      currentChildId = undefined; // The child selection drops with the root
    }
    display.retire(chatId); // publishes
  }

  // Native presentation of application-owned facts
  const makeView = (chatId: string): Required<AggregateViewSeams> => ({
      emit: (env: OutEnvelope) => {
        // A mutation the user could not see (unfocused chat
        // OR hidden panel) flags that chat unread; a visible displayed chat
        // gets the live op (R6: rev <= snapshotRev was already rendered).
        // "displayed" also excludes covered views (launcher/consent
        // cover keeps currentId set) — those take the unread branch.
        if (env.chatId === currentId && displayed(env.chatId) &&
            deps.registry.get(env.chatId) !== undefined && visible()) {
          view?.delivered(env);
          return;
        }
        if (env.rev > deps.opRouter.revOf(env.chatId)) {
          const itemId =
            env.op.kind === "append"
              ? typeof env.op.item.id === "string"
                ? env.op.item.id
                : null
              : env.op.id;
          flag(env.chatId, itemId);
        }
      },
      onStateChange: (state: CoordinatorStatePayload) => {
        creatingSession.set(chatId, state.creatingSession);
        if (unseen(chatId) && state.lifecycle.phase !== "closed") {
          flag(chatId, null);
        }
        publish();
        view?.onStateChange(chatId, state);
      },
      onSessionInfo: () => {
        publish();
        view?.onSessionInfo(chatId);
      },
      onInteractionsChange: () => {
        dropSettledInputs(chatId); // Resolved/cancelled input is void
        flagInteractionChange(chatId);
        publish();
        view?.onInteractionsChange(chatId);
      },
      onQueuedChange: () => {
        publish(); // The card badge follows the queue
        view?.onQueuedChange?.(chatId);
      },
      onQueuedDeliveryFailure: (failure) => {
        view?.onQueuedDeliveryFailure?.(chatId, failure);
      },
      onSubagentsChange: (change) => {
        // A child
        // state/timeline change flags that child unread on its view-state
        // slot unless THAT child transcript is the currently-displayed
        // target (strict full-target compare — a displayed ROOT view never
        // satisfies a child target, so its children keep flagging).
        const childDisplayed =
          chatId === currentId && change.childId === currentChildId && displayed(chatId) && visible();
        if (!childDisplayed) {
          const entry = deps.registry.get(chatId);
          const node = entry === undefined ? undefined : childNodeOf(entry, change.childId);
          // A missing node (not yet materialized) flags nothing here — the
          // next change re-runs the seam; the tree join reads the node slot.
          if (node !== undefined) {
            node.setViewState({ unreadMarker: null });
            deps.facts.refresh(chatId);
          }
        }
        // Child-derived facts republish the snapshot
        // (equality-deduped) — expansion is read-only here, never written,
        // so a user-collapsed branch can never re-expand.
        publish();
        view?.onSubagentsChange?.(change);
      },
      onChildOp: (env) => {
        view?.onChildOp?.(env);
      },
      onTurnHealth: (health) => {
        // Independent health detail rides the snapshot (hint only —
        // it never touches primary state, counts, unread or selection).
        if (health.state === "possibly-stalled") {
          const identity = deps.registry.get(chatId)?.chat.state().turnIdentity;
          const prior = stalledHealth.get(chatId);
          stalledHealth.set(chatId, {
            ...health,
            dismissed: prior?.dismissed ?? false,
            generation: identity?.status === "active" ? identity.generation : 0,
            turnToken: identity?.status === "active" ? identity.turnToken : 0,
          });
        } else {
          stalledHealth.delete(chatId);
        }
        publish();
        view?.onTurnHealth?.(chatId, health);
      },
      onHealthDismissal: (dismissed) => {
        const stall = stalledHealth.get(chatId);
        if (dismissed) {
          if (stall !== undefined) stalledHealth.set(chatId, { ...stall, dismissed });
        } else if (deps.registry.get(chatId)?.chat.turnHealth().state !== "possibly-stalled") {
          // The episode ended: never project a stale "not dismissed" stall.
          stalledHealth.delete(chatId);
        } else if (stall !== undefined) {
          stalledHealth.set(chatId, { ...stall, dismissed });
        }
        publish();
        view?.onHealthDismissal?.(chatId, dismissed);
      },
      onOptionError: (configId, reason) => {
        view?.onOptionError?.(chatId, configId, reason);
      },
    });
  const events = {
      // Registration/focus ordering — the presenter takes over the new
      // chat synchronously while establishment is still in flight.
      chatRegistered: (chatId: string) => {
        if (deps.registry.get(chatId) === undefined) return;
        activate(chatId);
      },
      loadOverlay: (chatId: string, up: boolean, label?: string) =>
        view?.loadOverlay(chatId, up, label),
    };
  const unsubscribeFacts = deps.facts.subscribe((event) => {
    if (event.type === "membership") {
      const before = prevOrder;
      syncOrder();
      const live = new Set(event.chatIds);
      for (const chatId of event.chatIds) everKnown.add(chatId);
      for (const chatId of before) if (!live.has(chatId)) retire(chatId);
      if (lastActiveId !== undefined && !live.has(lastActiveId)) lastActiveId = undefined;
      if (pendingCloseChatId !== undefined && !live.has(pendingCloseChatId)) pendingCloseChatId = undefined;
      publish();
      return;
    }
    if (event.type === "registered") { events.chatRegistered(event.chatId); return; }
    if (event.type === "overlay") { events.loadOverlay(event.chatId, event.up, event.label); return; }
    // The pre-retirement announcement is channel-owned retention; the
    // overview/panel keeps only its own presentation facts.
    if (event.type === "stopping") return;
    const target = makeView(event.chatId);
    switch (event.seam) {
      case "emit": target.emit(...event.args); break;
      case "onStateChange": target.onStateChange(...event.args); break;
      case "onSessionInfo": target.onSessionInfo(...event.args); break;
      case "onInteractionsChange": target.onInteractionsChange(); break;
      case "onQueuedChange": target.onQueuedChange(...event.args); break;
      case "onQueuedDeliveryFailure": target.onQueuedDeliveryFailure(...event.args); break;
      case "onSubagentsChange": target.onSubagentsChange(...event.args); break;
      case "onChildOp": target.onChildOp(...event.args); break;
      case "onTurnHealth": target.onTurnHealth(...event.args); break;
      case "onHealthDismissal": target.onHealthDismissal(...event.args); break;
      case "onOptionError": target.onOptionError(...event.args); break;
    }
  });

  // Registry membership/focus (§11.5 source 1) — also retires retired state.
  const neighborPreference = new Map<string, string | undefined>();
  let prevOrder: string[] = [];
  syncOrder();
  for (const id of prevOrder) everKnown.add(id);

  return {
    display: () => display,
    opRouter: () => deps.opRouter,
    setView: (v) => {
      view = v;
    },
    navigationGeneration: () => gen,
    // The three selection surfaces (snapshot projection,
    // currentChildId, currentTarget) consult the SAME announced-child
    // membership — a retired child fails it everywhere, so the child view
    // can never keep reporting a child whose transcript died with its
    // generation.
    currentChatId: () => (currentId !== undefined && deps.registry.get(currentId) !== undefined ? currentId : undefined),
    currentChildId: () => (announcedChildStillLive() ? currentChildId : undefined),
    currentTarget: () => {
      if (currentId === undefined || deps.registry.get(currentId) === undefined) return undefined;
      return !announcedChildStillLive()
        ? { t: "chat" as const, chatId: currentId }
        : currentChildId === undefined
        ? { t: "chat" as const, chatId: currentId }
        : { t: "child" as const, chatId: currentId, childId: currentChildId };
    },
    lastActiveChatId: () => lastActiveId,
    activate,
    acceptCapture,
    completeActivation,
    acceptContinuation,
    markDisplayed,
    markChildDisplayed,
    neighborAfter,
    selectAfterClose,
    requestClose,
    pendingCloseChatId: pendingClose,
    settleCloseConfirmation,
    beginStopping,
    nextInput,
    lastAttentionOwner: () => lastAttentionOwner,
    cancelTurn: cancelTurnOf,
    launcherPrefill,
    setElicitationInput,
    elicitationInputOf: (chatId, interactionId) => elicitationInputs.get(chatId)?.get(interactionId),
    titleOf: (chatId, agentName) => {
      const custom = base.titleOf(chatId);
      if (custom !== undefined) return custom;
      const entry = deps.registry.get(chatId);
      const session = entry?.chat.sessionTitle();
      if (session !== undefined) return session;
      const sessionId = entry?.chat.state().sessionId;
      if (entry !== undefined && sessionId !== undefined) {
        const historical = deps.historicalTitleOf?.(entry.agentName, entry.cwd, sessionId);
        if (historical !== undefined && historical !== "") return historical;
      }
      return deps.agentDisplayName(agentName);
    },
    setTitle: (chatId, title) => display.setTitle(chatId, title),
    retire,
    isDisplayed: displayed,
    childIdsByChat: () => {
      const ids: Record<string, readonly string[]> = {};
      for (const facts of deps.facts.all()) {
        const entry = deps.registry.get(facts.chatId);
        if (entry === undefined) continue;
        ids[entry.chatId] = childRowsOf(entry).map((r) => r.childId);
      }
      return ids;
    },
    toggleExpand: (chatId, childId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return false;
      if (!realChildRowsOf(entry).some((r) => r.childId === childId)) return false; // real-child membership
      expansion.toggle(chatId, childId);
      publish();
      return true;
    },
    toggleIdleGroup: (chatId, groupId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return false;
      // Validate the parent has a LIVE idle group — the intent's
      // group id must be an announced group row right now (a forged id or a
      // group that has emptied is not live; regrouping is read-only).
      const groupRow = childRowsOf(entry).find(
        (r) => r.childId === groupId && r.idleGroup !== undefined,
      );
      if (groupRow === undefined) return false;
      // The write key is the parent identity (one scheme, parentKeyOf).
      const view = subagentTreeOf(entry)!;
      const childIdBySessionId = new Map(
        flattenSubagentRows(view).map((row) => [row.sessionId, row.childId]),
      );
      const live = view.groups.some(
        (g) => g.idleRows !== undefined && g.idleRows.length > 0
          && `ig:${parentKeyOf(view, childIdBySessionId, g.parentSessionId)}` === groupId,
      );
      if (!live) return false; // unreachable when groupRow exists (belt)
      const parentKey = groupId.slice("ig:".length);
      idleGroupExpansion.toggle(chatId, parentKey);
      publish();
      return true;
    },
    activateChild: (chatId, childId) => activate(chatId, "overview", childId),
    cancelChildWork: (chatId, childId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return false;
      if (!realChildRowsOf(entry).some((r) => r.childId === childId)) return false;
      entry.chat.cancelChildWork(childId);
      return true;
    },
    cancelChildWorkActivation: (chatId, childId) => {
      const entry = deps.registry.get(chatId);
      if (entry === undefined) return undefined;
      if (!realChildRowsOf(entry).some((r) => r.childId === childId)) return undefined;
      return entry.chat.cancelChildWork(childId);
    },
    refresh: publish,
    snapshot: () => {
      publish();
      return lastSnapshot ?? { overviewRev, selection: { t: "none" }, cards: [], counts: { open: 0 } };
    },
    subscribe: (callback) => {
      const release = subscribers.on(callback);
      callback(lastSnapshot ?? { overviewRev, selection: { t: "none" as const }, cards: [], counts: { open: 0 } });
      return release;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      subscribers.clear();
      view = undefined;
      unsubscribeFacts();
      // Full presentation-ownership release: no per-chat
      // record, capture or continuation outlives this coordinator.
      elicitationInputs.clear();
      creatingSession.clear();
      ordinals.clear();
      closing.clear();
      stalledHealth.clear();
      neighborPreference.clear();
      prevOrder = [];
      everKnown.clear();
      pendingCloseChatId = undefined;
      pendingCapture = undefined;
      currentId = undefined;
      currentChildId = undefined;
      lastActiveId = undefined;
      lastAttentionOwner = undefined;
    },
  };
}
