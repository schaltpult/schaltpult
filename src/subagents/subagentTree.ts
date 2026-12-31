// 8D1: the subagent tree out of createChatAggregate. One factory owns
// the child nodes, the association tree and the child replay/staging state;
// the aggregate keeps root-turn, delivery, connection and lifecycle logic and
// supplies every non-tree read through the typed ctx. Moved bodies are the
// pre-extraction text; only closure access became `ctx.*`. No module-scope
// mutable state anywhere in this family.
//
// The debounced child-change notifier lives in childChangeNotifier.ts, the
// restore staging/rollback in treeStaging.ts and cancellation/settlement in
// treeCancellation.ts.

import { createReplayLog, type ReplayLog } from "../timeline/replayLog.js";
import type { GenerationOwner } from "../chat/chatTypes.js";
import type { SessionTarget, Envelope, DirectedMessageItem, SessionMetaOp, TimelineBudget, TimelineItem, TimelineOp } from "../timeline/types.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import { KEEP, type NormalizedForegroundState } from "../protocol/normalized.js";
import { statePatchOfForeground, type SubagentUpdateOps } from "../protocol/subagentWire.js";
import { createChildNode, type ChildNode } from "./childNode.js";
import {
  applyAssociation,
  applyChildWorkState,
  bumpDiagnostic,
  createTreeState,
  REJECTION_MESSAGES,
  removeSubtrees,
  retireGeneration,
  type ChildRecord,
  type DiagnosticEntry,
  type DiagnosticKind,
  type TreeState,
} from "./associations.js";
import { createDirectedMessageStore, ROOT_CONVERSATION_LABEL } from "./directedMessages.js";
import { isConfirmedCancelled, type ChildInteractionMutationPath, type CancelActivation, type CancelFacts } from "./cancellation.js";
import { projectSubagentTree, type SubagentTreeView } from "../agentOverview/treeProjection.js";
import { buildChildRowJoins } from "./childRowJoins.js";
import { renderMarkdown } from "../timeline/markdown.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import type { Log } from "../util/log.js";
import { diagnosticLogLevel, type ChatDiagnosticKind } from "./diagnostic.js";
import { createChildChangeNotifier } from "./childChangeNotifier.js";
import { createTreeStaging, type ChildStaging } from "./treeStaging.js";
import { createTreeCancellation } from "./treeCancellation.js";

/** The aggregate's root-directed-message ports and the two tree notification
 * seams; a narrow structural subset of ChatAggregateDeps. */
type SubagentTreeDeps = {
  log: Log;
  /** `bulk` marks the explicit re-present transitions
   * (restore rollback, staging commit) — everything else is a facts diff. */
  onSubagentsChange?(change: { rootChatId: string; childId: string; bulk?: true }): void;
  /** A child timeline op — the child reducer's own rev. */
  onChildOp?(env: { rootChatId: string; childId: string; rev: number; op: TimelineOp }): void;
  /** Run once after `ms`; returns the cancel. Absent = `setTimeout`. */
  wakeAfter?(ms: number, run: () => void): () => void;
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
  announcementValue(record: ChildRecord): string;
  diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void;
  /** Ends the request as cancelled; the card leaves its record. */
  cancelCard(owner: GenerationOwner, card: PendingInteraction): void;
  /** Takes note of a child's reported state; answers the requests its work left behind. */
  abandonedBy(owner: GenerationOwner, childId: string, state: string): readonly PendingInteraction[];
  readonly reducer: {
    applyDirectedMessage(item: DirectedMessageItem): Envelope | null;
    rows(): readonly TimelineItem[];
  };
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
  handleSubagentAnnouncement(owner: GenerationOwner, enclosing: string, ops: SubagentUpdateOps): void;
  trackChildFrame(node: ChildNode, messageId: string | undefined, replay: (node: ChildNode) => void): void;
  /** A load (`replace`) or resume starts: every child's state is captured. */
  beginStaging(replace: boolean): void;
  endStaging(): void;
  rollbackStaging(discardReplay: boolean): void;
  pinRequestOnlyContexts(owner: GenerationOwner): void;
  commitRestoration(owner: GenerationOwner): void;
  invalidateForRecovery(
    owner: GenerationOwner,
    opts?: { settleRequestOnly: boolean },
  ): void;
  bumpDiagnostic(kind: DiagnosticKind, message: string): void;
  childCancelCapability(childSessionId: string): boolean;
  childFactsFor(childId: string): { facts?: CancelFacts; node?: ChildNode };
  cancelChildWork(childId: string): CancelActivation;
  settleCancelledChild(
    owner: GenerationOwner,
    childId: string,
    via: ChildInteractionMutationPath,
    authoritative?: boolean,
  ): void;
  subagentTree(): SubagentTreeView;
  /** The root rows from `index` on are about to go: so do the children first
   * announced there, with their descendants. A child announced before stays,
   * even when a removed message gave it more work. */
  rewindTo(owner: GenerationOwner, index: number): void;
  /** The root rows `removed` are gone; `previous` is the last one that stays. */
  reanchor(removed: ReadonlySet<string>, previous: string | null): void;
  /** The session a tool call names, when it is one of this chat's. */
  sessionTarget(sessionId: string): SessionTarget | undefined;
  readonly rootDirected: ReturnType<typeof createDirectedMessageStore>;
};

export function createSubagentTree(ctx: SubagentTreeCtx): SubagentTree {
  // Child presentation identity is chat-lifetime state (survives owner
  // swaps — retained identity is a later concern); only the live routing
  // table is generation-owned. No module-scope state anywhere in this family.
  const children = new Map<string, ChildNode>();
  // First node per child session id, in children insertion order (the same
  // first-match order sessionTarget's old linear scan produced).
  const bySession = new Map<string, ChildNode>();
  // Association tree state (child identity/lifetime/diagnostics) —
  // chat-lifetime; the live session table inside it is generation-scoped.
  let tree = createTreeState();
  const replayLogs = new Map<string, ReplayLog<ChildNode>>();
  /** The root row each child of the root was first announced after (null: none
   * yet): its place in the history, which a rewind cuts. */
  const announcedAfter = new Map<string, string | null>();
  let childStaging: ChildStaging | undefined;
  function replayLogOf(childId: string): ReplayLog<ChildNode> {
    let log = replayLogs.get(childId);
    if (log === undefined) {
      log = createReplayLog<ChildNode>();
      if (childStaging !== undefined) log.begin(); // announced inside the window
      replayLogs.set(childId, log);
    }
    return log;
  }
  function forgetNode(node: ChildNode): void {
    children.delete(node.childId);
    replayLogs.delete(node.childId);
    announcedAfter.delete(node.childId);
    if (bySession.get(node.childSessionId) !== node) return;
    bySession.delete(node.childSessionId);
    for (const next of children.values()) {
      if (next.childSessionId !== node.childSessionId) continue;
      bySession.set(node.childSessionId, next);
      break;
    }
  }
  const childChanges = createChildChangeNotifier({
    chatId: ctx.chatId,
    deps: ctx.deps,
    isDisposed: ctx.isDisposed,
    childrenChanged: ctx.childrenChanged,
  });
  const scheduleChildChange = childChanges.schedule;
  const staging = createTreeStaging({
    chatId: ctx.chatId,
    deps: ctx.deps,
    children,
    replayLogs,
    announcedAfter,
    forgetNode,
    replayLogOf,
    tree: () => tree,
    setTree: (next) => { tree = next; },
    staging: () => childStaging,
    setStaging: (next) => { childStaging = next; },
    scheduleChildChange,
    current: ctx.current,
  });
  const cancellation = createTreeCancellation({
    children,
    tree: () => tree,
    setTree: (next) => { tree = next; },
    deps: ctx.deps,
    current: ctx.current,
    isOwned: ctx.isOwned,
    cancelCard: ctx.cancelCard,
    scheduleChildChange,
  });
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
  /** Unlike a name, it outlives the connection: the transcripts stay readable. */
  const sessionTarget = (sessionId: string): SessionTarget | undefined => {
    if (sessionId === ctx.current()?.sessionId) return { label: ROOT_CONVERSATION_LABEL };
    const node = bySession.get(sessionId);
    return node === undefined ? undefined : { label: node.displayTitle(), childId: node.childId };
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

  /** Paired owner/tree diagnostic: the owner log (retired-generation redaction)
   * plus the tree's host-text diagnostic map. */
  function diagnose(
    owner: GenerationOwner,
    kind: ChatDiagnosticKind,
    text: string,
    treeKind: DiagnosticKind = "malformed-association",
    state: TreeState = tree,
  ): void {
    ctx.diagnostic(owner, kind, text);
    bumpDiagnostic(state, treeKind, text);
  }

  /** A child that said it is blocked and then went idle waits for that request no more. */
  function settleAbandoned(owner: GenerationOwner, record: ChildRecord): void {
    for (const card of ctx.abandonedBy(owner, record.childId, record.workState.kind)) {
      cancellation.settleChildCard(owner, { interactionId: card.interactionId, kind: card.kind, childId: record.childId }, "abandoned-idle-settle");
    }
  }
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
    settleAbandoned(owner, record);
    // The authoritative idle points behave exactly as the v1
    // association snapshot does — any stop reason clears pending, a cancelled
    // idle settles this child's own requests.
    if (record.workState.kind === "idle") {
      cancellation.clearChildPendingFlags([record.childSessionId]);
      if (isConfirmedCancelled(record.workState)) {
        cancellation.settleCancelledChild(owner, record.childId, "cancelled-idle-settle");
      }
    }
    return true;
  }
  /** Every subagent_update passes associations.applyAssociation BEFORE
   * node creation/reuse — structural validation first, whole-field patches
   * on accept, typed rejection diagnostics on refuse. */
  function handleSubagentAnnouncement(owner: GenerationOwner, enclosing: string, ops: SubagentUpdateOps): void {
    if (!ctx.isOwned(owner)) return;
    if (owner.sessionId === undefined) {
      diagnose(owner, "malformed-association", "subagent_update without a resolvable enclosing session");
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
      ? { ...ops, state: KEEP, capabilities: KEEP }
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
      diagnose(owner, "malformed-association", REJECTION_MESSAGES[result.reason], result.diagnostic, state);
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
    if (effective.state.kind === "set" && !ctx.restoreInFlight() && ctx.isOwned(owner)) settleAbandoned(owner, result.child);
    if (result.child.workState.kind === "idle" && ctx.isOwned(owner)) {
      cancellation.clearChildPendingFlags([result.child.childSessionId]);
      // A descendant reporting CANCELLED idle settles
      // its own applicable pending requests through the shared settle-once
      // routine — scoped to this child only; a repeated announcement is inert
      // (tracker exactly-once). Ordinary idleness alone never settles anything:
      // see settleAbandoned for the one case that proves more.
      if (isConfirmedCancelled(result.child.workState)) {
        cancellation.settleCancelledChild(owner, result.child.childId, "cancelled-idle-settle");
      }
    }
    const record = result.child;
    // A replay that rebuilds the transcript also gives each child a new place in it.
    if (enclosing === owner.sessionId && (!announcedAfter.has(record.childId) || (childStaging?.replace === true && result.kind !== "patched"))) {
      announcedAfter.set(record.childId, ctx.reducer.rows().at(-1)?.id ?? null);
    }
    const parentNode = parentEffectiveFor(owner, enclosing);
    const onInvalidDir = (field: "cwd" | "additionalDirectories") => {
      diagnose(owner, "invalid-directory", `subagent_update reported an invalid ${field} — previous effective value retained`);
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
      if (effective.state.kind !== "keep") node.setWorkState(record.workState);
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
        const staged = children.get(record.childId);
        const pre = staged === undefined ? undefined : childStaging.snapshots.get(record.childId) ?? staged.snapshot();
        const before = staged?.snapshot();
        if (staged !== undefined && pre !== undefined) staged.restoreSnapshot({ ...pre, items: [] });
        replayLogs.get(record.childId)?.forgetMessages();
        // A region that actually changed was replaced
        // host-side with no op — the renderer must re-shell, never append
        // replayed frames onto the retained rows. An already-empty region at
        // the pre-RPC rev is unchanged, so the earlier present still stands.
        if (before !== undefined && pre !== undefined && (before.items.length > 0 || before.rev !== pre.rev)) {
          scheduleChildChange(record.childId, { bulk: true });
        }
      }
      // Reuse an existing node for the same childId instead of minting (and
      // discarding) a fresh reducer and presentation scheduler.
      let registrationNode = children.get(record.childId);
      if (registrationNode === undefined) {
        registrationNode = createChildNode({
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
            sessionTarget,
            onOp: (e) => ctx.deps.onChildOp?.({ rootChatId: ctx.chatId, ...e }),
          },
        });
        children.set(registrationNode.childId, registrationNode);
        if (!bySession.has(registrationNode.childSessionId)) bySession.set(registrationNode.childSessionId, registrationNode);
        registrationNode.setAssociationTitle(record.title);
        // The same invalid-directory diagnostic path as patched nodes —
        // a semantically invalid creation value is diagnosed, never silent.
        registrationNode.applyDirectories(record.dirs, parentNode, onInvalidDir);
        if (childStaging !== undefined) childStaging.created.set(registrationNode.childId, registrationNode.snapshot());
        // Retain the association work-state on the node —
        // markHistorical preserves it, so a STORED IDLE outcome still
        // satisfies grouping evidence after the sweep (groups never dissolve).
        // A state-less creation/replay pushes nothing: the node's retained
        // evidence, not a manufactured unconfirmed, is the grouping source.
        if (effective.state.kind !== "keep") registrationNode.setWorkState(record.workState);
      }
      owner.router.registerAnnouncement(effective.childSessionId, registrationNode);
    }
    scheduleChildChange(record.childId);
  }
  function rewindTo(owner: GenerationOwner, index: number): void {
    const removed = new Set(ctx.reducer.rows().slice(index).map((row) => row.id));
    const started = [...children.values()].filter((node) => {
      const after = announcedAfter.get(node.childId);
      return typeof after === "string" && removed.has(after);
    });
    if (started.length === 0) return;
    const cut = removeSubtrees(tree, started.map((node) => node.childSessionId));
    tree = cut.state;
    for (const childId of cut.childIds) {
      const node = children.get(childId);
      if (node === undefined) continue;
      // The agent ended its work before it reported the rewind; a card still open is moot.
      cancellation.settleCancelledChild(owner, childId, "rewind-settle");
      if (owner.router.announced().get(node.childSessionId) === node) owner.router.unregisterAnnouncement(node.childSessionId);
      node.dispose();
      node.restoreSnapshot({ ...node.snapshot(), items: [] }); // its images leave the shared budget
      forgetNode(node);
      scheduleChildChange(childId, { bulk: true });
    }
  }
  function reanchor(removed: ReadonlySet<string>, previous: string | null): void {
    for (const [childId, after] of announcedAfter) {
      if (after !== null && removed.has(after)) announcedAfter.set(childId, previous);
    }
  }
  function trackChildFrame(node: ChildNode, messageId: string | undefined, replay: (node: ChildNode) => void): void {
    replayLogOf(node.childId).track(messageId, replay);
  }
  /** The root's effective values are the chain root; a
   * child parent contributes its own materialized effective pair. */
  /** Live: a later directory change of the parent reaches inheriting children. */
  function parentEffectiveFor(owner: GenerationOwner, enclosing: string): () => import("./childNode.js").EffectiveDirs {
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
          cancellation.settleCancelledChild(owner, node.childId, "tree-retirement", true);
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
      cancellation.settleCancelledChild(owner, node.childId, "tree-retirement", true);
    }
    // The generation's routing table dies wholesale — no
    // reachable node handle survives the retired generation.
    owner.router.invalidate();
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
      factsFor: (childId) => cancellation.childFactsFor(childId).facts,
    }));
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
    beginStaging: staging.beginStaging,
    endStaging: staging.endStaging,
    rollbackStaging: staging.rollbackStaging,
    pinRequestOnlyContexts: staging.pinRequestOnlyContexts,
    commitRestoration: staging.commitRestoration,
    invalidateForRecovery,
    bumpDiagnostic: recordDiagnostic,
    childCancelCapability: cancellation.childCancelCapability,
    childFactsFor: cancellation.childFactsFor,
    cancelChildWork: cancellation.cancelChildWork,
    settleCancelledChild: cancellation.settleCancelledChild,
    subagentTree,
    rewindTo,
    reanchor,
    sessionTarget,
    rootDirected,
  };
}
