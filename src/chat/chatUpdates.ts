// Update ingress of the chat aggregate: routing a session/update to the root
// or an announced child, applying it to the root reducer / replay log /
// buffering early v2 echoes, and the foreground-state settle path. Every
// non-ingress aggregate fact is a ctx accessor.

import { resolveUsage } from "../timeline/usage.js";
import type { TimelineItem, TimelineOp, SessionMetaOp, UsageInfo } from "../timeline/types.js";
import type { ReplayLog } from "../timeline/replayLog.js";
import type { TurnWatchdog, ProgressSignal } from "../host/turnWatchdog.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { NormalizedForegroundState, NormalizedNotice, NormalizedUpdate, SessionUpdateParams } from "../protocol/normalized.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { SessionOptionsCache } from "./sessionOptionsCache.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { ChildNode } from "../subagents/childNode.js";
import type { ChildRecord } from "../subagents/associations.js";
import type { createForkRewind } from "./forkRewind.js";
import type { createPromptDelivery } from "./promptDelivery.js";
import type { TurnLog } from "./chatDebug.js";
import type { ChatAggregateDeps, GenerationOwner, PendingV2Echo } from "./chatTypes.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { RecordSpec } from "./agentMessages.js";
import { promptFailureRecord } from "./agentMessages.js";
import { backgroundToolIds } from "./backgroundWork.js";
import { USAGE_LIMIT_COPY } from "../presentation/usageLimit.js";
import { quotaExceededOf } from "../util/errors.js";
import { stableJson } from "../util/stableJson.js";
import type { ChatDiagnosticKind } from "../subagents/diagnostic.js";
import type { turnEvent } from "./turnState.js";
import type { TurnState } from "../domain/turn.js";

/** V9: the early-update buffer is bounded by distinct message ids. */
const MAX_BUFFERED_ECHO_IDS = 32;

/** The user-message id an update reports, if it is a user message upsert or chunk. */
export function userMessageIdOf(update: NormalizedUpdate): string | undefined {
  return (update.kind === "message" || update.kind === "messageChunk") && update.role === "user" ? update.messageId : undefined;
}

type DirectedUpdate = Extract<NormalizedUpdate, { kind: "sessionMessage" | "sessionMessageChunk" }>;

/** Is this ACCEPTED wire frame meaningful owning-turn progress?
 * Agent message/thought chunks, tool calls/updates, tool output, plan entries and usage
 * changes count; duplicate no-op status/usage is suppressed by the watchdog's
 * (key,value) memory. Titles, options/commands, user chunks, stderr, traffic
 * and typing never reach here as progress. */
export function classifyProgress(update: NormalizedUpdate): ProgressSignal | undefined {
  switch (update.kind) {
    case "messageChunk":
      // The user's own message is not progress.
      if (update.role === "user") return undefined;
      return { kind: "message", key: `${update.role}:${update.messageId ?? ""}`, value: JSON.stringify(update.append) };
    case "message":
      if (update.role === "user") return undefined;
      return { kind: "message", key: `${update.role}:${update.messageId ?? ""}`, value: JSON.stringify(update.content) };
    case "tool":
      return {
        kind: "tool",
        key: update.toolCallId,
        value: stableJson([update.fields.status, update.fields.content, update.fields.rawOutput]),
      };
    // Streamed output is always new work, even when a chunk repeats.
    case "toolContentChunk":
      return { kind: "output", key: update.toolCallId };
    case "terminalChunk":
      return { kind: "output", key: update.terminalId };
    case "plan":
      return { kind: "plan", key: update.plan.planId ?? "plan", value: stableJson([update.plan.entries, update.plan.markdown]) };
    case "compaction":
      return {
        kind: "message",
        key: `compaction:${update.compactionId}`,
        value: stableJson([update.status, update.summary, update.error]),
      };
    case "compactionChunk":
      return { kind: "output", key: `compaction:${update.compactionId}` };
    case "usage":
      return { kind: "usage", key: "usage", value: stableJson({ used: update.used, size: update.size, cost: update.cost }) };
    default:
      return undefined;
  }
}

/** Child activity feeds the SAME root-turn budget, but keeps its
 * own duplicate-suppression memory — the host childId prefixes the dedup key. */
export function scoped(childId: string, signal: ProgressSignal): ProgressSignal {
  return { ...signal, key: `${childId}:${signal.key}` };
}

/** A stable signature of the ACCEPTED association record. Only
 * bounded record fields participate; `restored` and the raw wire `_meta` are
 * excluded so a restore commit can never masquerade as work. */
export function announcementValue(record: ChildRecord): string {
  return stableJson({
    title: record.title ?? null,
    description: record.description ?? null,
    capabilities: record.capabilities ?? null,
    state: record.stateView ?? null,
    dirs: record.dirs,
  });
}

const messageIdOf = (update: NormalizedUpdate): string | undefined => {
  switch (update.kind) {
    case "message":
    case "messageChunk":
      return update.messageId;
    case "sessionMessage":
    case "sessionMessageChunk":
      return update.ops.messageId;
    default:
      return undefined;
  }
};

export type ChatUpdatesCtx = {
  readonly chatId: string;
  readonly deps: ChatAggregateDeps;
  readonly reducer: Pick<ReturnType<typeof createTimelineReducer>, "apply" | "lastApplyDeferred" | "echoUser" | "bindEcho" | "settleEcho" | "setBackgroundTools">;
  readonly subagents: Pick<
    SubagentTree,
    "handleSubagentAnnouncement" | "bumpDiagnostic" | "applyChildForegroundState" | "scheduleChildChange" | "trackChildFrame" | "rootDirected"
  >;
  readonly forkRewind: Pick<ReturnType<typeof createForkRewind>, "applyCursor" | "applyRewound">;
  readonly sessionOptionsCache: Pick<SessionOptionsCache, "applyCommandsOp" | "applyOptionsOp">;
  readonly promptDelivery: Pick<ReturnType<typeof createPromptDelivery>, "notePromptSent" | "pauseQueueOnStop" | "noteTurnDone" | "scheduleQueueDrain" | "noteUsageLimit">;
  readonly watchdog: TurnWatchdog | null;
  readonly turnLog: TurnLog;
  readonly replayingSessions: Set<string>;
  readonly replayCompletedSessions: Set<string>;
  readonly rootReplay: ReplayLog;
  owns(owner: GenerationOwner): boolean;
  turnToken(): number;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  phase(): TurnState["phase"];
  emitOp(op: TimelineOp | SessionMetaOp): void;
  emitHostRow(item: TimelineItem): void;
  nextRowId(prefix: string): string;
  observeActivity(): void;
  applyTurn(owner: GenerationOwner, event: Parameters<typeof turnEvent>[1], outcome?: string): boolean;
  sendCancel(owner: GenerationOwner): void;
  syncForkActions(): void;
  syncBackground(): void;
  emitRecord(record: RecordSpec, child?: ChildNode): void;
  raiseAgentNotice(notice: NormalizedNotice, childId?: string): void;
  agentLabel(): string;
  diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void;
  lifecycle(): LifecycleState;
  restoreInFlight(): boolean;
  endRestoreInFlight(): boolean;
  noteBackground(list: readonly unknown[]): boolean;
  publishState(): void;
  latestUsage(): UsageInfo | undefined;
  setLatestUsage(usage: UsageInfo): void;
  setSessionTitle(title: string): void;
  setSessionUpdatedAt(updatedAt: number): void;
};

export type ChatUpdates = {
  handleUpdate(owner: GenerationOwner, params: SessionUpdateParams): void;
  routeUpdate(owner: GenerationOwner, params: SessionUpdateParams): void;
  drainPending(owner: GenerationOwner): void;
  settleV2Insertion(owner: GenerationOwner, echo: PendingV2Echo, messageId: string | undefined): void;
  noteV2Insertion(owner: GenerationOwner): void;
  applyUpdate(owner: GenerationOwner, update: NormalizedUpdate): boolean;
};

export function createChatUpdates(ctx: ChatUpdatesCtx): ChatUpdates {
  const { chatId, deps, reducer, subagents, forkRewind, sessionOptionsCache, promptDelivery, watchdog } = ctx;

  /** One failed foreground state (root or child): the record, the root's turn
   * settle and usage-limit note. `repeated` is the child's guard; the root
   * guards on an active turn instead. */
  function settleFailedForeground(
    owner: GenerationOwner,
    update: NormalizedForegroundState,
    options: { node?: ChildNode; repeated: boolean; settleRoot: boolean },
  ): boolean {
    if (options.repeated) return false;
    if (update.state !== "idle" || update.stopReason !== "error") return false;
    if (options.settleRoot && ctx.phase() === "idle") return false;
    const failure = promptFailureRecord(update.error, "stop-reason", {
      agentName: ctx.agentLabel(),
      protocol: ctx.protocolVersionOf(owner),
    });
    if (options.settleRoot) {
      ctx.applyTurn(owner, { type: "foregroundState", state: "idle", stopReason: "error" });
      if (!ctx.owns(owner)) return true;
    }
    ctx.emitRecord(failure, options.node);
    if (options.settleRoot) {
      const reached = quotaExceededOf(update.error);
      if (reached !== undefined) promptDelivery.noteUsageLimit(reached, { text: USAGE_LIMIT_COPY.continueText });
    }
    return true;
  }
  /** v2 idle+error is a failed outcome; the details live on the state update,
   * not on the prompt response (which already acknowledged insertion). */
  function applyForegroundState(owner: GenerationOwner, update: NormalizedForegroundState): void {
    // An agent report means this turn is not merely the client's
    // optimistic `promptSent`; a pre-insertion rejection must not settle it.
    owner.foregroundSeen = true;
    // The list is a snapshot: omitted/null means "not reported". The count
    // clears so the indicator disappears rather than claiming a quiet session.
    const background = update.background ?? [];
    const backgroundChanged = ctx.noteBackground(background);
    for (const patch of reducer.setBackgroundTools(backgroundToolIds(background))) ctx.emitOp(patch.op);
    // A repeated state_update is idempotent for the turn but still carries the
    // current background snapshot, so a changed list must publish even
    // when the transition itself is a no-op.
    const publishRepeatedBackground = (): void => {
      if (!backgroundChanged || !ctx.owns(owner)) return;
      ctx.publishState();
    };
    if (update.state !== "idle") ctx.observeActivity();
    // Inserted, then failed: the turn ran, so the headline says the agent reported an
    // error and no resend is offered; the agent's own text is the attributed detail.
    if (settleFailedForeground(owner, update, { repeated: false, settleRoot: true })) return;
    const accepted = ctx.applyTurn(owner, {
      type: "foregroundState",
      state: update.state,
      ...(update.stopReason !== undefined ? { stopReason: update.stopReason } : {}),
      ...(update.error !== undefined ? { error: update.error } : {}),
    });
    if (!accepted) publishRepeatedBackground();
  }
  /** V9 (D6a): bounded per-id buffering of early user-message updates. */
  function bufferV2Echo(echo: PendingV2Echo, messageId: string, update: NormalizedUpdate): void {
    if (!echo.bufferedIds.includes(messageId)) {
      echo.bufferedIds.push(messageId);
      if (echo.bufferedIds.length > MAX_BUFFERED_ECHO_IDS) {
        const dropped = echo.bufferedIds.shift()!;
        echo.buffered = echo.buffered.filter((entry) => entry.messageId !== dropped);
        deps.log.warn(`chatAggregate: dropped buffered user_message updates for ${dropped} (bound ${MAX_BUFFERED_ECHO_IDS})`);
      }
    }
    echo.buffered.push({ messageId, update });
  }
  /** Insertion observed on v2 while the turn is idle: mark the turn active
   * (the same promptSent transition an idle send takes) until the next idle
   * state_update, so no queued item drains in between. */
  function noteV2Insertion(owner: GenerationOwner): void {
    if (!ctx.owns(owner)) return;
    if (ctx.phase() !== "idle") return;
    ctx.applyTurn(owner, { type: "promptSent" });
  }
  /** V9 (D6a): insertion observed — the submitted text becomes the user bubble
   * and any early update for that id is replayed onto it. */
  function settleV2Insertion(owner: GenerationOwner, echo: PendingV2Echo, messageId: string | undefined): void {
    if (!ctx.owns(owner)) return;
    ctx.emitOp(reducer.echoUser(echo.text, echo.attachments, { bindByMessageId: true }));
    owner.pendingEcho = undefined;
    if (messageId !== undefined) reducer.bindEcho(messageId);
    else reducer.settleEcho();
    for (const buffered of echo.buffered) applyUpdate(owner, buffered.update);
    ctx.syncForkActions(); // the prompt row has its message id now
  }
  function applyUpdate(owner: GenerationOwner, update: NormalizedUpdate): boolean {
    if (!ctx.owns(owner) || ctx.lifecycle().phase === "crashed") return false;
    // V9 (D6a): a v2 user-message update may arrive before the response
    // names the inserted id. Buffer it; the response then decides which
    // entry is the submitted message's echo and replays it onto that row.
    if (owner.pendingEcho !== undefined) {
      const bufferedId = userMessageIdOf(update);
      if (bufferedId !== undefined) {
        bufferV2Echo(owner.pendingEcho, bufferedId, update);
        if (owner.pendingEcho.held === true) noteV2Insertion(owner);
        return true;
      }
    }
    switch (update.kind) {
      case "cursor":
        // A position in the history, never a row of its own.
        forkRewind.applyCursor(update.cursor);
        return false;
      case "rewound":
        forkRewind.applyRewound(owner, update.cursorId);
        return false;
      // Foreground state and replay boundaries are protocol signals, not
      // timeline rows; they are applied before (and independent of) the
      // reducer's envelope.
      case "foregroundState":
        applyForegroundState(owner, update);
        return true;
      case "replayComplete":
        // V7: replay boundaries are per session (SDK header: "a parent's
        // replay_complete says nothing about its children"); close only the
        // root's window. Children close theirs in applyChildUpdate.
        if (owner.sessionId !== undefined && ctx.replayingSessions.delete(owner.sessionId)) {
          ctx.replayCompletedSessions.add(owner.sessionId);
        }
        if (ctx.endRestoreInFlight()) {
          // On v2 the current-state snapshot follows replay_complete; from
          // here on it is live state, not replayed history.
          deps.log.debug(`[chat=${chatId}] chatAggregate: replay_complete ended the restore window`);
        }
        return true;
    }
    const envelope = reducer.apply(update);
    if (envelope === null && !reducer.lastApplyDeferred()) return false;
    // Accepted progress observation — before any presentation
    // coalescing, guarded by the owning generation and turn token.
    reportProgress(owner, undefined, classifyProgress(update));
    if (envelope !== null) {
      // Meta/usage envelopes are per-chat aggregate fields — they
      // consume the reducer's rev space but never emit a timeline op.
      if (envelope.op.kind === "usage") {
        // The op carries patches; the aggregate owns the previous values.
        const usage = resolveUsage(ctx.latestUsage(), envelope.op);
        ctx.setLatestUsage(usage);
        deps.onSessionInfo?.({ usage });
        return true;
      }
      if (envelope.op.kind === "meta") {
        if (envelope.op.title !== undefined) ctx.setSessionTitle(envelope.op.title);
        if (envelope.op.updatedAt !== undefined) ctx.setSessionUpdatedAt(envelope.op.updatedAt);
        deps.onSessionInfo?.({
          ...(envelope.op.title !== undefined ? { title: envelope.op.title } : {}),
          ...(envelope.op.updatedAt !== undefined ? { updatedAt: envelope.op.updatedAt } : {}),
        });
        return true;
      }
      // Options/commands meta — aggregate fields, never timeline rows.
      if (envelope.op.kind === "commands") {
        sessionOptionsCache.applyCommandsOp(envelope.op);
        return true;
      }
      if (envelope.op.kind === "options") {
        sessionOptionsCache.applyOptionsOp(envelope.op);
        return true;
      }
    }
    // An accepted timeline update is observed activity; a load/resume
    // replay reaches this same seam but is history, not activity.
    ctx.observeActivity();
    if (envelope !== null) ctx.emitOp(envelope.op);
    // Output never changes what the background list shows.
    if (update.kind !== "terminalChunk") ctx.syncBackground();
    return true;
  }
  function handleUpdate(owner: GenerationOwner, params: SessionUpdateParams): void {
    if (!ctx.owns(owner) || ctx.lifecycle().phase === "crashed") return;
    if (owner.sessionId === undefined) { owner.pendingUpdates.push(params); return; }
    routeUpdate(owner, params);
  }
  function drainPending(owner: GenerationOwner): void {
    const buffered = owner.pendingUpdates; owner.pendingUpdates = [];
    for (const p of buffered) {
      if (!ctx.owns(owner)) return;
      routeUpdate(owner, p);
    }
  }
  /** Work in any session of this chat feeds the one root-turn budget. `node`
   * undefined = the root session. */
  function reportProgress(owner: GenerationOwner, node: ChildNode | undefined, signal: ProgressSignal | undefined): void {
    if (signal === undefined) return;
    watchdog?.progress(
      { generation: owner.identity.generation, turnToken: ctx.turnToken() },
      node === undefined ? signal : scoped(node.childId, signal),
    );
  }
  /** Finds the session an update belongs to: the root, or an announced child.
   * A subagent_update is an association event on the enclosing session, not
   * content of it. Root spawn/auth/prompt/queue ownership is untouched —
   * children are restricted session nodes. */
  function routeUpdate(owner: GenerationOwner, { sessionId, update }: SessionUpdateParams): void {
    if (update.kind === "subagent") {
      subagents.handleSubagentAnnouncement(owner, sessionId, update.ops);
      return;
    }
    const directed = update.kind === "sessionMessage" || update.kind === "sessionMessageChunk";
    let node: ChildNode | undefined;
    if (sessionId !== owner.sessionId) {
      const target = owner.router.resolve(sessionId);
      if (target.kind !== "child") {
        // Unannounced traffic is a structured diagnostic — never attached to
        // the root timeline and never silently misrouted.
        const text = `${directed ? "directed message" : "session/update"} for a session that is neither the root nor an announced child`;
        ctx.diagnostic(owner, directed ? "unannounced-directed-message" : "unannounced-session-update", text);
        subagents.bumpDiagnostic("unannounced-traffic", text);
        return;
      }
      node = target.node;
    }
    if (directed) {
      applyDirectedMessage(owner, sessionId, node, update);
      return;
    }
    ctx.turnLog.observe(owner.identity, sessionId, node !== undefined, update);
    if (update.kind === "notice") {
      // A live event, not history: replayed notices are not raised again. Never a row.
      if (!ctx.restoreInFlight() && !ctx.replayingSessions.has(sessionId)) ctx.raiseAgentNotice(update.notice, node?.childId);
      return;
    }
    if (node === undefined) {
      if (applyUpdate(owner, update)) ctx.rootReplay.track(messageIdOf(update), () => { applyUpdate(owner, update); });
    } else applyChildUpdate(owner, node, update);
  }
  function applyChildUpdate(owner: GenerationOwner, node: ChildNode, update: NormalizedUpdate): void {
    // V7: a child's work state comes from its own v2 `state_update`; the
    // replay boundary is per session, so the parent's says nothing here.
    if (update.kind === "foregroundState") {
      const before = node.lastWorkState();
      if (!subagents.applyChildForegroundState(owner, node, update)) return;
      // A child's failed turn is a record in that child's transcript and a bar entry
      // labelled with the subagent; it never fails the parent (proposal 4a rule 6).
      const repeated = before?.kind === "idle" && before.stopReason === "error";
      settleFailedForeground(owner, update, { node, repeated, settleRoot: false });
      subagents.scheduleChildChange(node.childId);
      return;
    }
    if (update.kind === "replayComplete") {
      if (ctx.replayingSessions.delete(node.childSessionId)) {
        ctx.replayCompletedSessions.add(node.childSessionId);
        deps.log.debug(`[chat=${chatId}] chatAggregate: child replay_complete ended its restore window`);
      }
      return;
    }
    if (node.apply(update)) {
      // Only an ACCEPTED, classified child frame counts as progress: duplicates,
      // rejected frames, diagnostics and unannounced sessions reset nothing.
      reportProgress(owner, node, classifyProgress(update));
      subagents.trackChildFrame(node, messageIdOf(update), (n) => { n.apply(update); });
    }
    subagents.scheduleChildChange(node.childId);
  }
  /** A directed message belongs to its enclosing session's transcript: the
   * root store or the child node's own. */
  function applyDirectedMessage(
    owner: GenerationOwner,
    enclosing: string,
    node: ChildNode | undefined,
    update: DirectedUpdate,
  ): void {
    const { messageId } = update.ops;
    const applyRoot = (): boolean =>
      update.kind === "sessionMessageChunk"
        ? subagents.rootDirected.applyChunk(update.ops, enclosing)
        : subagents.rootDirected.applyUpsert(update.ops, enclosing);
    const applyChild = (n: ChildNode): boolean =>
      update.kind === "sessionMessageChunk" ? n.applySessionMessageChunk(update.ops) : n.applySessionMessage(update.ops);
    // Buffered for the staging window's live/replay distinction, like session/update frames.
    if (node === undefined) ctx.rootReplay.track(messageId, applyRoot);
    else subagents.trackChildFrame(node, messageId, applyChild);
    // An identical upsert changes no field and is no progress. The `dm:`
    // namespace keeps the wire id apart from the transcript's agent chunk ids.
    if (node === undefined ? applyRoot() : applyChild(node)) {
      reportProgress(owner, node, { kind: "message", key: `dm:${messageId}` });
    }
    if (node !== undefined) subagents.scheduleChildChange(node.childId);
  }

  return { handleUpdate, routeUpdate, drainPending, settleV2Insertion, noteV2Insertion, applyUpdate };
}
