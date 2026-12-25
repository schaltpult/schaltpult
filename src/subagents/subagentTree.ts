// 8D1: the subagent tree out of createChatAggregate. One factory owns
// the child nodes, the association tree and the child replay/staging state;
// the aggregate keeps root-turn, delivery, connection and lifecycle logic and
// supplies every non-tree read through the typed ctx. Moved bodies are the
// pre-extraction text; only closure access became `ctx.*`. No module-scope
// mutable state anywhere in this family.

import type { GenerationOwner } from "../chat/chatTypes.js";
import type { Envelope, DirectedMessageItem, SessionMetaOp, TimelineBudget, TimelineOp } from "../timeline/types.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { NormalizedForegroundState } from "../protocol/normalized.js";
import type { SubagentUpdateOps } from "../protocol/subagentWire.js";
import { statePatchOfForeground } from "../protocol/v2/subagentWire.js";
import {
  createChildNode,
  type ChildNode,
  type ChildSnapshot,
  type EffectiveDirs,
} from "./childNode.js";
import { matchesRequestOnlyOwner } from "./requestOnlyIdentity.js";
import {
  ancestorChain,
  applyAssociation,
  applyChildWorkState,
  bumpDiagnostic,
  chainsEqual,
  commitRestoration as commitRestorationState,
  createTreeState,
  REJECTION_MESSAGES,
  retireGeneration,
  rollbackTreeState,
  type ChildRecord,
  type DiagnosticEntry,
  type DiagnosticKind,
  type TreeState,
} from "./associations.js";
import { createDirectedMessageStore, ROOT_CONVERSATION_LABEL } from "./directedMessages.js";
import {
  activateChildCancel,
  isConfirmedCancelled,
  type ChildInteractionMutationPath,
  type CancelActivation,
  type CancelFacts,
} from "./cancellation.js";
import { settleChildRequests, type SettleCard } from "./settle.js";
import { isChildPermittedOperation } from "./restrictedActions.js";
import { UNCONFIRMED as UNCONFIRMED_VIEW } from "./workState.js";
import { projectSubagentTree, type SubagentTreeView } from "../agentOverview/treeProjection.js";
import { buildChildRowJoins } from "./childRowJoins.js";
import { renderMarkdown } from "../timeline/markdown.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import type { Log } from "../util/log.js";
import { diagnosticLogLevel, type ChatDiagnosticKind } from "./diagnostic.js";

/** The aggregate's root-directed-message ports and the two tree notification
 * seams; a narrow structural subset of ChatAggregateDeps. */
export type SubagentTreeDeps = {
  log: Log;
  /** `bulk` marks the explicit re-present transitions
   * (restore rollback, staging commit) — everything else is a facts diff. */
  onSubagentsChange?(change: { rootChatId: string; childId: string; bulk?: true }): void;
  /** A child timeline op — the child reducer's own rev. */
  onChildOp?(env: { rootChatId: string; childId: string; rev: number; op: TimelineOp }): void;
};

/** Every non-tree aggregate fact the moved bodies read. Reassigned closure
 * variables are functions, so the call site reads the live value. */
export type SubagentTreeCtx = {
  readonly chatId: string;
  readonly cwd: string;
  readonly deps: SubagentTreeDeps;
  readonly sharedBudget: TimelineBudget;
  readonly watchdog: TurnWatchdog | null;
  isDisposed(): boolean;
  /** Child facts changed; runs after the per-child notifications. */
  childrenChanged(): void;
  current(): GenerationOwner | undefined;
  isOwned(owner: GenerationOwner): boolean;
  turnToken(): number;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  restoreInFlight(): boolean;
  isReplaying(sessionId: string): boolean;
  noteReplaying(sessionId: string): void;
  isReplayCompleted(sessionId: string): boolean;
  clearReplayWindows(): void;
  startRootStaging(replace: boolean): void;
  announcementValue(record: ChildRecord): string;
  diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void;
  keyOfCard(card: PendingInteraction): string;
  clearSettledRequestContext(owner: GenerationOwner, card: PendingInteraction): void;
  freezeCancelled(owner: GenerationOwner, card: PendingInteraction): void;
  publishInteractions(owner: GenerationOwner): void;
  readonly reducer: { applyDirectedMessage(item: DirectedMessageItem): Envelope | null };
  emitOp(op: TimelineOp | SessionMetaOp): void;
};

export type SubagentTree = {
  tree(): TreeState;
  setTree(next: TreeState): void;
  child(childId: string): ChildNode | undefined;
  childNodes(): ChildNode[];
  disposeAll(): void;
  treeDiagnostics(): Partial<Record<DiagnosticKind, DiagnosticEntry>>;
  scheduleChildChange(childId: string, opts?: { bulk?: true }): void;
  applyChildForegroundState(
    owner: GenerationOwner,
    node: ChildNode,
    update: NormalizedForegroundState,
  ): boolean;
  handleSubagentAnnouncement(owner: GenerationOwner, enclosing: unknown, ops: SubagentUpdateOps): void;
  trackChildFrame(node: ChildNode, messageId: string | undefined, replay: (node: ChildNode) => void): void;
  beginChildStaging(replace: boolean): void;
  abandonChildStaging(): void;
  rollbackChildStaging(discardReplay?: boolean): void;
  pinRequestOnlyContexts(owner: GenerationOwner): void;
  commitRestoration(owner: GenerationOwner): void;
  invalidateForRecovery(
    owner: GenerationOwner,
    opts?: { settleRequestOnly: boolean },
  ): void;
  bumpDiagnostic(kind: DiagnosticKind, message: string): void;
  childCancelCapability(childSessionId: string): boolean;
  childFactsFor(childId: string): { facts?: CancelFacts; node?: ChildNode };
  settleChildCard(
    owner: GenerationOwner,
    card: SettleCard,
    via: ChildInteractionMutationPath,
    authoritative?: boolean,
  ): void;
  cancelChildWork(childId: string): CancelActivation;
  settleCancelledChild(
    owner: GenerationOwner,
    childId: string,
    via: ChildInteractionMutationPath,
    authoritative?: boolean,
  ): void;
  clearChildPendingFlags(sessionIds: Iterable<string>): void;
  subagentTree(): SubagentTreeView;
  readonly rootDirected: ReturnType<typeof createDirectedMessageStore>;
};

type StagedFrame = { messageId?: string; replay(node: ChildNode): void };
type ChildStaging = {
  tree: TreeState;
  /** load-mode: a replayed announcement replaces the child's region. */
  replace: boolean;
  snapshots: Map<string, ChildSnapshot>;
  created: Map<string, ChildSnapshot>;
  seen: Map<string, Set<string>>;
  frames: Map<string, StagedFrame[]>;
};

export function createSubagentTree(ctx: SubagentTreeCtx): SubagentTree {
  // Child presentation identity is chat-lifetime state (survives owner
  // swaps — retained identity is a later concern); only the live routing
  // table is generation-owned. No module-scope state anywhere in this family.
  const children = new Map<string, ChildNode>();
  // Association tree state (child identity/lifetime/diagnostics) —
  // chat-lifetime; the live session table inside it is generation-scoped.
  let tree = createTreeState();
  // Child-change notification seam — a short trailing
  // debounce coalesces a wire burst (each frame lands in its own macrotask)
  // into one emission per (root, child). Payload is host identifiers only;
  // this is burst coalescing, not polling.
  const pendingChildChanges = new Set<string>();
  // A bulk mark must survive coalescing with non-bulk marks
  // for the same child (a trailing timeline frame must not downgrade it).
  const pendingChildBulk = new Set<string>();
  let childChangeTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleChildChange(childId: string, opts?: { bulk?: true }): void {
    if (ctx.deps.onSubagentsChange === undefined) return;
    pendingChildChanges.add(childId);
    if (opts?.bulk === true) pendingChildBulk.add(childId);
    if (childChangeTimer !== undefined) return;
    childChangeTimer = setTimeout(() => {
      childChangeTimer = undefined;
      if (ctx.isDisposed()) return;
      const ids = [...pendingChildChanges];
      pendingChildChanges.clear();
      for (const id of ids) {
        const bulk = pendingChildBulk.delete(id);
        ctx.deps.onSubagentsChange?.({
          rootChatId: ctx.chatId,
          childId: id,
          ...(bulk ? { bulk: true as const } : {}),
        });
      }
      ctx.childrenChanged();
    }, 10);
  }
  // Directed messages on the ROOT transcript (per-enclosing-session
  // store; children own theirs inside their nodes).
  let dmSeq = 0;
  /** Roster display-name resolution shared by the root store
   * and every child node's store — reads the live owner via `current` at
   * call time (generation-safe, same pattern as isKnownParticipant). An
   * unannounced id resolves to undefined → the store renders the raw id. */
  const ownerDisplayNameOf = (sessionId: string): string | undefined => {
    const owner = ctx.current();
    if (owner === undefined) return undefined;
    const resolved = owner.router.resolve(sessionId);
    if (resolved.kind === "child") return resolved.node.displayTitle();
    if (resolved.kind === "root") return ROOT_CONVERSATION_LABEL;
    return undefined;
  };
  const isKnownParticipant = (sessionId: string): boolean => {
    const owner = ctx.current();
    return owner !== undefined &&
      ((owner.sessionId !== undefined && sessionId === owner.sessionId) || owner.router.isAnnounced(sessionId));
  };
  const rootDirected = createDirectedMessageStore({
    applyItem: (item) => {
      const env = ctx.reducer.applyDirectedMessage(item);
      if (env) ctx.emitOp(env.op);
    },
    nextId: () => `dm-${++dmSeq}`,
    render: renderMarkdown,
    diagnostic: (kind, message) => {
      ctx.deps.log[diagnosticLogLevel(kind)](`[chat=${ctx.chatId}] chatAggregate: ${kind}: ${message}`);
      bumpDiagnostic(tree, "protocol-error", message);
    },
    isKnownParticipant,
    displayNameOf: ownerDisplayNameOf,
  });
  // Failed loads cannot distinguish replay from continuations of retained IDs;
  // the approved waiver permits discarding those frames and ID-less frames.
  const childMessageIds = new Map<string, Set<string>>();
  let childStaging: ChildStaging | undefined;

  /** V7: a v2 child's own `state_update` maps onto the existing child
   * work-state model (no new labels). Historical while the child's replay is
   * in flight: the SDK header requires discarding replayed child state until
   * that child's own `replay_complete`. */
  function applyChildForegroundState(
    owner: GenerationOwner,
    node: ChildNode,
    update: NormalizedForegroundState,
  ): boolean {
    if (ctx.protocolVersionOf(owner) !== 2) return false;
    if (ctx.isReplaying(node.childSessionId)) return false;
    const applied = applyChildWorkState(
      tree,
      node.childSessionId,
      statePatchOfForeground(update),
      !ctx.restoreInFlight(),
    );
    const record = applied.child;
    if (record === undefined) return false;
    tree = applied.state;
    node.setWorkState(record.workState);
    // The authoritative idle points behave exactly as the v1
    // association snapshot does — any stop reason clears pending, a cancelled
    // idle settles this child's own requests.
    if (record.workState.kind === "idle") {
      clearChildPendingFlags([record.childSessionId]);
      if (isConfirmedCancelled(record.workState)) {
        settleCancelledChild(owner, record.childId, "cancelled-idle-settle");
      }
    }
    return true;
  }
  /** Every subagent_update passes associations.applyAssociation BEFORE
   * node creation/reuse — structural validation first, whole-field patches
   * on accept, typed rejection diagnostics on refuse. */
  function handleSubagentAnnouncement(owner: GenerationOwner, enclosing: unknown, ops: SubagentUpdateOps): void {
    if (!ctx.isOwned(owner)) return;
    if (typeof enclosing !== "string" || owner.sessionId === undefined) {
      ctx.diagnostic(owner, "malformed-association", "subagent_update without a resolvable enclosing session");
      bumpDiagnostic(tree, "malformed-association", "subagent_update without a resolvable enclosing session");
      return;
    }
    // V7: an announcement carrying a child's replayed history is historical
    // for state and capabilities until that child's own replay_complete (SDK
    // header: discard held child state/capabilities and wait for current
    // ones). Title/description/directories keep rebuilding the roster.
    const v2 = ctx.protocolVersionOf(owner) === 2;
    const replayed = v2 &&
      ctx.isReplaying(enclosing) &&
      !ctx.isReplayCompleted(ops.childSessionId);
    const effective: SubagentUpdateOps = replayed
      ? { ...ops, state: { kind: "unchanged" as const }, capabilities: { kind: "unchanged" as const } }
      : ops;
    const { state, result } = applyAssociation(tree, effective, {
      rootChatId: ctx.chatId,
      rootSessionId: owner.sessionId,
      generation: owner.identity.generation,
      enclosingSessionId: enclosing,
      // While a load/resume RPC is in flight, replayed
      // announcements stage as retained-identity candidates (pending) —
      // they never promote a node to current and never carry grants.
      ...(ctx.restoreInFlight() ? { restoring: true } : {}),
    });
    if (result.kind === "rejected") {
      // Rejections never mutate the accepted tree; the diagnostic records
      // host-written text only (no wire values).
      ctx.diagnostic(owner, "malformed-association", REJECTION_MESSAGES[result.reason]);
      bumpDiagnostic(state, result.diagnostic, REJECTION_MESSAGES[result.reason]);
      tree = state;
      return;
    }
    tree = state;
    // V7: the child's replayed history follows its announcement; its own
    // replay_complete closes this per-session window.
    if (replayed) ctx.noteReplaying(effective.childSessionId);
    // An ACCEPTED association is meaningful root-turn progress —
    // creation and whole-field/work-state patches alike. The watchdog owns the
    // duplicate policy: an identical accepted record is never a reset.
    ctx.watchdog?.progress(
      { generation: owner.identity.generation, turnToken: ctx.turnToken() },
      { kind: "announcement", key: result.child.childId, value: ctx.announcementValue(result.child) },
    );
    // An authoritative IDLE snapshot (any stop
    // reason) clears the node-local pending-cancel flag. Every other
    // interpretation (running/unknown/unconfirmed/metadata-only) never does —
    // wire noise can never manufacture a resend loop.
    if (result.child.workState.kind === "idle" && ctx.isOwned(owner)) {
      clearChildPendingFlags([result.child.childSessionId]);
      // A descendant reporting CANCELLED idle settles
      // its own applicable pending requests through the shared settle-once
      // routine — scoped to this child only; a repeated announcement is inert
      // (tracker exactly-once). Ordinary idleness alone never settles anything.
      if (isConfirmedCancelled(result.child.workState)) {
        settleCancelledChild(owner, result.child.childId, "cancelled-idle-settle");
      }
    }
    const record = result.child;
    const parentNode = parentEffectiveFor(owner, enclosing);
    const onInvalidDir = (field: "cwd" | "additionalDirectories") => {
      ctx.diagnostic(owner, "invalid-directory", `subagent_update reported an invalid ${field} — previous effective value retained`);
      bumpDiagnostic(tree, "malformed-association", `subagent_update reported an invalid ${field} — previous effective value retained`);
    };
    const node = children.get(record.childId);
    if (node !== undefined) {
      // Push whole-field patches to the node — title precedence inputs
      // and effective directories materialized from the parent chain.
      node.setAssociationTitle(record.title);
      // Keep the retained work-state current on every
      // whole-field patch — the node is what preserves it through
      // markHistorical (grouping evidence for the inactive group). A
      // state-less announcement/replay never overwrites it: the retained
      // last work state IS the grouping evidence (explicit `clear` still
      // pushes unconfirmed).
      if (effective.state.kind !== "unchanged") node.setWorkState(record.workState);
      node.applyDirectories(record.dirs, parentNode, onInvalidDir);
      // MarkCurrent fires ONLY on restore commitment —
      // a replayed announcement during a pending load/resume leaves the
      // node historical and the record `restored: "pending"`; owned success
      // promotes the committed candidates below (commitRestoration).
      if (result.kind === "retained-candidate" && !ctx.restoreInFlight()) node.markCurrent();
    }
    if (result.kind === "created" || result.kind === "retained-candidate") {
      // Load-mode staged replacement per child — a
      // REPLAYED announcement (inside the restore window) replaces that
      // child's region, parity with the root's restore([]): the replay
      // rebuilds it, never appending onto retained rows. A retained child
      // NOT re-announced by the replay keeps its recorded outcome
      // (historical-only), and rollback restores either way.
      if (childStaging?.replace === true && result.kind === "retained-candidate") {
        const node = children.get(record.childId);
        const pre = node === undefined ? undefined : childStaging.snapshots.get(record.childId) ?? node.snapshot();
        const before = node?.snapshot();
        if (node !== undefined && pre !== undefined) node.restoreSnapshot({ ...pre, items: [] });
        childMessageIds.delete(record.childId);
        // A region that actually changed was replaced
        // host-side with no op — the renderer must re-shell, never append
        // replayed frames onto the retained rows. An already-empty region at
        // the pre-RPC rev is unchanged, so the earlier present still stands.
        if (before !== undefined && pre !== undefined && (before.items.length > 0 || before.rev !== pre.rev)) {
          scheduleChildChange(record.childId, { bulk: true });
        }
      }
      const fresh = createChildNode({
        rootChatId: ctx.chatId,
        childId: record.childId,
        childSessionId: effective.childSessionId,
        lifetime: record.lifetime,
        ports: {
          log: ctx.deps.log,
          budget: ctx.sharedBudget,
          diagnostic: (kind, message) => {
            ctx.deps.log[diagnosticLogLevel(kind)](`[chat=${ctx.chatId}] chatAggregate: ${kind}: ${message}`);
            bumpDiagnostic(tree, "protocol-error", message);
          },
          isKnownParticipant: (sessionId) =>
            owner.router.isAnnounced(sessionId) ||
            (owner.sessionId !== undefined && sessionId === owner.sessionId),
          displayNameOf: ownerDisplayNameOf,
          onOp: (e) => ctx.deps.onChildOp?.({ rootChatId: ctx.chatId, ...e }),
        },
      });
      if (!children.has(fresh.childId)) {
        children.set(fresh.childId, fresh);
        fresh.setAssociationTitle(record.title);
        // The same invalid-directory diagnostic path as patched nodes —
        // a semantically invalid creation value is diagnosed, never silent.
        fresh.applyDirectories(record.dirs, parentNode, onInvalidDir);
        if (childStaging !== undefined) childStaging.created.set(fresh.childId, fresh.snapshot());
      }
      // Retain the association work-state on the node —
      // markHistorical preserves it, so a STORED IDLE outcome still
      // satisfies grouping evidence after the sweep (groups never dissolve).
      // A state-less creation/replay pushes nothing: the node's retained
      // evidence, not a manufactured unconfirmed, is the grouping source.
      if (effective.state.kind !== "unchanged") fresh.setWorkState(record.workState);
      owner.router.registerAnnouncement(effective.childSessionId, children.get(fresh.childId)!);
    }
    scheduleChildChange(record.childId);
  }
  function trackChildFrame(node: ChildNode, messageId: string | undefined, replay: (node: ChildNode) => void): void {
    if (messageId !== undefined) {
      let seen = childMessageIds.get(node.childId);
      if (seen === undefined) {
        seen = new Set();
        childMessageIds.set(node.childId, seen);
      }
      seen.add(messageId);
    }
    if (childStaging !== undefined) {
      let frames = childStaging.frames.get(node.childId);
      if (frames === undefined) {
        frames = [];
        childStaging.frames.set(node.childId, frames);
      }
      frames.push({ ...(messageId !== undefined ? { messageId } : {}), replay });
    }
  }
  /** Capture per-child pre-RPC state (mirrors the root's preReplay +
   * preMeta capture); called next to it at both load/resume sites. */
  function beginChildStaging(replace: boolean): void {
    ctx.startRootStaging(replace);
    const snapshots = new Map<string, ChildSnapshot>();
    const seen = new Map<string, Set<string>>();
    for (const node of children.values()) {
      snapshots.set(node.childId, node.snapshot());
      seen.set(node.childId, new Set(childMessageIds.get(node.childId) ?? []));
    }
    childStaging = { tree, replace, snapshots, created: new Map(), seen, frames: new Map() };
  }
  /** Owned-failure rollback — each staged child returns to
   * its pre-RPC snapshot; window frames with fresh messageIds (live content)
   * re-apply, replayed historical chunks never re-append onto retained
   * content. The pinned request-only context survives. */
  function rollbackChildStaging(discardReplay = false): void {
    const staging = childStaging;
    childStaging = undefined;
    if (staging === undefined) return;
    for (const [childId, pre] of [...staging.snapshots, ...staging.created]) {
      const node = children.get(childId);
      if (node === undefined) continue;
      if (!staging.replace) {
        node.markHistorical();
        continue;
      }
      const pinned = node.requestOnly();
      node.restoreSnapshot(pre);
      if (pinned !== undefined) node.setRequestOnly(pinned);
      const history = staging.seen.get(childId) ?? new Set<string>();
      const retainedIds = new Set(history);
      if (!discardReplay) {
        for (const frame of staging.frames.get(childId) ?? []) {
          if (staging.replace && (frame.messageId === undefined || history.has(frame.messageId))) continue;
          if (frame.messageId !== undefined) retainedIds.add(frame.messageId);
          frame.replay(node);
        }
      }
      childMessageIds.set(childId, retainedIds);
    }
    const stagedTree = tree;
    const { tree: rolledBackTree, historicalChildIds } = rollbackTreeState({
      stagingTree: staging.tree,
      stagedTree,
      replace: staging.replace,
      frames: discardReplay ? new Map() : staging.frames,
      seen: staging.seen,
      childSessionIdOf: (childId) => children.get(childId)?.childSessionId,
      requestOnlyChains: [...children.values()].flatMap((node) => {
        const requestOnly = node.requestOnly();
        return requestOnly === undefined ? [] : [requestOnly.ancestorChain];
      }),
    });
    for (const childId of historicalChildIds) children.get(childId)?.markHistorical();
    tree = rolledBackTree;
    const owner = ctx.current();
    if (owner !== undefined) {
      for (const [sid, node] of owner.router.announced()) {
        if (!tree.children.has(sid)) {
          owner.router.unregisterAnnouncement(sid);
          if (!staging.snapshots.has(node.childId)) children.delete(node.childId);
        }
      }
    }
    // H-01: the rollback mutated node state — schedule every staged child so
    // the webview re-posts the rolled-back view instead of stale frames.
    // A rollback is a structural re-present (view + snapshot).
    for (const childId of [...staging.snapshots.keys(), ...staging.created.keys()]) {
      scheduleChildChange(childId, { bulk: true });
    }
  }
  /** A live child-scoped request on a failed/
   * cancelled restore's still-usable transport pins a request-only context —
   * unconfirmed activity, no mutation grants; settles exactly once through
   * the retirement path; reconciled only by original generation + chain. */
  function pinRequestOnlyContexts(owner: GenerationOwner): void {
    if (owner.sessionId === undefined) return;
    for (const card of owner.interactions) {
      if (card.child === undefined) continue;
      const node = children.get(card.child.childId);
      if (node === undefined || card.child.rootSessionId !== owner.sessionId) continue;
      const existing = node.requestOnly();
      if (existing !== undefined && (existing.generation !== owner.identity.generation || existing.rootSessionId !== owner.sessionId)) continue;
      node.setRequestOnly({
        generation: owner.identity.generation,
        rootSessionId: owner.sessionId,
        ancestorChain: existing?.ancestorChain ?? ancestorChain(tree, node.childSessionId, owner.sessionId),
        requestIds: owner.interactions.filter((pending) => pending.child?.childId === card.child!.childId && pending.child.rootSessionId === owner.sessionId).map((pending) => pending.wireRequestId ?? pending.requestId),
      });
    }
  }
  /** Commit the staged restoration on owned success —
   * every pending candidate's identity commits and its node goes current. */
  function commitRestoration(owner: GenerationOwner): void {
    // Reconcile pinned request-only contexts ONLY by
    // original generation + retained-chain equality (chainsEqual) — never
    // childId coincidence or focus.
    if (owner.sessionId !== undefined) {
      for (const node of children.values()) {
        const requestOnly = node.requestOnly();
        if (requestOnly === undefined) continue;
        if (!matchesRequestOnlyOwner(requestOnly, owner.identity.generation, owner.sessionId)) continue;
        if (chainsEqual(ancestorChain(tree, node.childSessionId, owner.sessionId), requestOnly.ancestorChain)) {
          node.clearRequestOnly();
        }
      }
    }
    childStaging = undefined; // owned success: the staging never rolls back
    // No early return for an empty record table: committing an empty set is
    // a no-op, and an early return here would couple the pin reconcile above
    // to an unrelated condition (a pinned request-only context can coexist
    // with an empty table after a failed restore).
    const committedIds: string[] = [];
    tree = commitRestorationState(tree);
    for (const record of tree.children.values()) {
      // A current state report outside the restore window clears `restored`;
      // its node is current too, not a skipped replay-only candidate.
      if (record.restored !== "committed" && record.restored !== undefined) continue;
      const node = children.get(record.childId);
      if (node !== undefined && node.snapshot().historical) {
        node.markCurrent();
        committedIds.push(record.childId);
      }
    }
    if (committedIds.length > 0) {
      ctx.deps.log.debug(`[chat=${ctx.chatId}] chatAggregate: committed ${committedIds.length} restored child candidate(s)`);
      // The staging commit is a structural re-present.
      for (const id of committedIds) scheduleChildChange(id, { bulk: true });
    }
  }
  /** The root's effective values are the chain root; a
   * child parent contributes its own materialized effective pair. */
  /** Live: a later directory change of the parent reaches inheriting children. */
  function parentEffectiveFor(owner: GenerationOwner, enclosing: string): () => EffectiveDirs {
    if (owner.sessionId !== undefined && enclosing === owner.sessionId) {
      // Roots report no directories in the subagent context (v1), so
      // the root's contribution to inheritance is an explicit empty list —
      // revisit when a root-level directory source exists.
      return () => ({ cwd: ctx.cwd, additionalDirectories: [] });
    }
    const parent = owner.router.resolve(enclosing);
    if (parent.kind !== "child") return () => ({});
    const { node } = parent;
    return () => node.effectiveDirs();
  }
  /** The ONE invalidation entry point — every
   * child's confirmations and mutation grants die in a single sweep on the
   * generation owner. Composed of the existing operations (the former
   * retire() inline block, behavior-identical); retire() and the load/resume
   * restore starts call it. No other call site may clear child state. */
  function invalidateForRecovery(
    owner: GenerationOwner,
    opts: { settleRequestOnly: boolean } = { settleRequestOnly: true },
  ): void {
    // V7: a generation swap starts a fresh replay state; a window left by a
    // truncated/failed attempt can never gate the next generation.
    ctx.clearReplayWindows();
    // A failed restore already UNBOUND the session id
    //  — its pinned request-only contexts still settle at
    // retirement (transport death) even though the tree sweep below is a
    // no-op without a session.
    if (owner.sessionId === undefined) {
      if (!opts.settleRequestOnly) return;
      for (const node of children.values()) {
        if (node.requestOnly() !== undefined) {
          settleCancelledChild(owner, node.childId, "tree-retirement", true);
        }
      }
      return;
    }
    // The generation's live child table dies wholesale; identity and
    // lifetime counters survive as retained candidates for a later restore.
    // Retiring the association tree must also mark the generation's
    // ChildNodes historical — retired children keep their recorded outcomes
    // but never present usage/config as current.
    const retiredSessionIds = new Set(tree.children.keys());
    tree = retireGeneration(tree, owner.sessionId);
    // Generation retire/loss clears every live child's
    // pending-cancel flag — a stale pending flag would never receive its
    // authoritative idle on this connection.
    for (const node of children.values()) {
      if (!node.cancelPending()) continue;
      node.setCancelPending(false);
      // The warning strip fact follows the cleared flag.
      scheduleChildChange(node.childId);
    }
    for (const node of children.values()) {
      if (!retiredSessionIds.has(node.childSessionId)) continue;
      node.markHistorical();
      // The historical flip is a strip fact (banner) plus
      // any open-run finalization — never a re-shell, so non-bulk.
      scheduleChildChange(node.childId);
    }
    // The retirement path settles every child's
    // outstanding requests through the ONE shared settle-once routine while
    // this call still owns the tracker (before revoke's tracker.teardown).
    // Already-settled cards project an empty set; a second settle is inert.
    for (const node of children.values()) {
      // A pinned request-only node settles at retirement
      // even when its record was rolled back out of the live tree; a
      // restore-START sweep never settles it (still-usable transport).
      const pinned = node.requestOnly() !== undefined;
      if (!retiredSessionIds.has(node.childSessionId) && !pinned) continue;
      if (pinned && !opts.settleRequestOnly) continue;
      // Review fix: settle against the RETIRING owner — reconnect
      // reserves the new generation before retiring the old one, so
      // `current` already points at the successor here.
      settleCancelledChild(owner, node.childId, "tree-retirement", true);
    }
    // The generation's routing table dies wholesale — no
    // reachable node handle survives the retired generation.
    owner.router.invalidate();
  }
  /** Fresh cancel-capability read from the MATERIALIZED child state
   * — the live association record, never
   * a cached snapshot. POLICY: a plain object is the grant;
   * an omitted or null `cancel` is a non-grant, never a grant. */
  function childCancelCapability(childSessionId: string): boolean {
    const record = tree.children.get(childSessionId);
    if (record === undefined) return false;
    const cancel = record.capabilities?.cancel;
    return typeof cancel === "object" && cancel !== null;
  }
  function childFactsFor(childId: string): { facts?: CancelFacts; node?: ChildNode } {
    const node = children.get(childId);
    if (node === undefined) return {};
    const record = tree.children.get(node.childSessionId);
    return {
      node,
      facts: {
        member: node !== undefined,
        ownsGeneration: ctx.isOwned(ctx.current()!) && ctx.current()!.router.isAnnounced(node.childSessionId),
        restoreCommitted: record?.restored !== "pending",
        cancelCapability: childCancelCapability(node.childSessionId),
        workState: record?.workState ?? UNCONFIRMED_VIEW,
        childSessionId: node.childSessionId,
      },
    };
  }
  /** Settle one
   * projected child card through the owning generation's tracker + freeze
   * machinery — the ONE shared settle path; inert for an already-settled
   * card. `via` names the enumerated mutation path (cancellation.ts) — an
   * ancestor cancel never appears here. */
  function settleChildCard(
    owner: GenerationOwner,
    card: SettleCard,
    via: ChildInteractionMutationPath,
    authoritative = false,
  ): void {
    // `authoritative` marks the retirement path: retire() itself is the
    // authority even when `disposed` already flipped (teardown sets it before
    // retiring) — the settle still runs while the tracker is alive.
    if (!authoritative && !ctx.isOwned(owner)) return;
    ctx.deps.log.debug(`[chat=${owner.identity.chatId}] settle child card ${card.interactionId} via ${via}`);
    const pending = owner.interactions.find(
      (c) => c.interactionId === card.interactionId && c.child?.childId === card.childId,
    );
    if (pending === undefined) return; // already settled — inert (exactly once)
    const resolved = owner.tracker.resolve(ctx.keyOfCard(pending), { kind: "cancelled" });
    if (!resolved) owner.cancelRequested.add(ctx.keyOfCard(pending));
    owner.interactions = owner.interactions.filter((c) => c !== pending);
    ctx.clearSettledRequestContext(owner, pending);
    ctx.freezeCancelled(owner, pending); // Never vanish silently
    ctx.publishInteractions(owner);
  }
  function cancelChildWork(childId: string): CancelActivation {
    const owner = ctx.current();
    if (!owner || !ctx.isOwned(owner)) return { kind: "refused", reason: "stale-generation" };
    const { node, facts } = childFactsFor(childId);
    if (node === undefined || facts === undefined) return { kind: "refused", reason: "not-a-member" };
    // Single-source-of-truth operation check (restrictedActions) — the entry
    // point shares the allowlist the intent validator enforces.
    if (!isChildPermittedOperation("child/cancel-work")) return { kind: "refused", reason: "capability-withdrawn" };
    const activation = activateChildCancel({
      refresh: () => childFactsFor(childId).facts ?? facts,
      childSessionId: () => node.childSessionId,
      isPending: () => node.cancelPending(),
      setPending: (pending) => node.setCancelPending(pending),
      diagnostic: (message) => bumpDiagnostic(tree, "protocol-error", message),
      // Exactly-one session/cancel on the ROOT connection (child sessionId).
      sendCancel: (childSessionId) => {
        if (!owner.connection) return false;
        try {
          const sent = owner.connection.peer.cancel(childSessionId);
          // Review fix: notify() is async on the SDK transport — an
          // async rejection must mirror the sync-failure recovery:
          // clear the pending flag and record a diagnostic, never leave the
          // flag permanently armed on a dead connection.
          sent.catch(() => {
            if (!ctx.isOwned(owner)) return;
            node.setCancelPending(false);
            // The failure clear is a strip fact — patch it.
            scheduleChildChange(childId);
            bumpDiagnostic(
              tree,
              "protocol-error",
              "session/cancel for a child could not be sent — the cancel did not reach the agent",
            );
          });
          return true;
        } catch {
          return false;
        }
      },
    });
    if (activation.kind === "sent") {
      // The armed pending flag is a strip fact (the
      // Cancelling… overlay) — patch it instead of re-presenting the view.
      scheduleChildChange(childId);
      // Direct cancellation settles the child's outstanding
      // requests through the shared settle-once routine (exactly once,
      // scoped to this child).
      settleCancelledChild(owner, childId, "direct-cancel-settle");
    }
    return activation;
  }

  /** childFactsFor-style read-only join of node + ChildRecord per child,
   * formatted by treeProjection into per-parent ordered rows. The aggregate
   * never mutates on this path; all derived strings are host-computed. */
  function subagentTree(): SubagentTreeView {
    const current = ctx.current();
    return projectSubagentTree(ctx.chatId, buildChildRowJoins({
      tree,
      children,
      rootSessionId: current?.sessionId ?? "",
      interactions: current?.interactions ?? [],
      factsFor: (childId) => childFactsFor(childId).facts,
    }));
  }

  /** Direct child cancellation settles the child's outstanding
   * requests through the shared settle-once routine. */
  function settleCancelledChild(owner: GenerationOwner, childId: string, via: ChildInteractionMutationPath, authoritative = false): void {
    if (!owner || (!authoritative && !ctx.isOwned(owner))) return;
    settleChildRequests({
      childCards: (targetChildId) => owner.interactions
        .filter((c): c is Extract<PendingInteraction, { kind: "permission" | "elicitation" }> => c.child?.childId === targetChildId)
        .map((c) => ({ interactionId: c.interactionId, kind: c.kind, childId: targetChildId })),
      settleCard: (card) => settleChildCard(owner, card, via, authoritative),
    }, { childId, childSessionId: children.get(childId)?.childSessionId ?? "" });
  }
  /** Pending-flag clearing at the authoritative points —
   * idle snapshot (any stop reason, via handleSubagentAnnouncement) and
   * generation retire/loss (retire()). */
  function clearChildPendingFlags(sessionIds: Iterable<string>): void {
    for (const sid of sessionIds) {
      const node = children.get(tree.children.get(sid)?.childId ?? "");
      if (node === undefined || !node.cancelPending()) continue;
      node.setCancelPending(false);
      // The authoritative idle clears a displayed strip fact.
      scheduleChildChange(node.childId);
    }
  }

  function getTree(): TreeState {
    return tree;
  }
  function replaceTree(next: TreeState): void {
    tree = next;
  }
  function recordDiagnostic(kind: DiagnosticKind, message: string): void {
    bumpDiagnostic(tree, kind, message);
  }
  function abandonChildStaging(): void {
    childStaging = undefined;
  }

  return {
    tree: getTree,
    setTree: replaceTree,
    child: (childId) => children.get(childId),
    childNodes: () => [...children.values()],
    disposeAll: () => {
      for (const node of children.values()) node.dispose();
    },
    treeDiagnostics: () => Object.fromEntries(tree.diagnostics),
    scheduleChildChange,
    applyChildForegroundState,
    handleSubagentAnnouncement,
    trackChildFrame,
    beginChildStaging,
    abandonChildStaging,
    rollbackChildStaging,
    pinRequestOnlyContexts,
    commitRestoration,
    invalidateForRecovery,
    bumpDiagnostic: recordDiagnostic,
    childCancelCapability,
    childFactsFor,
    settleChildCard,
    cancelChildWork,
    settleCancelledChild,
    clearChildPendingFlags,
    subagentTree,
    rootDirected,
  };
}
