import type { BackgroundItemView } from "../wire/protocol.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { backgroundToolIds, projectBackgroundWork } from "./backgroundWork.js";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  type NormalizedForegroundState,
  type NormalizedNotice,
  type NormalizedUpdate,
  type SessionUpdateParams,
} from "../protocol/normalized.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import { createTimelineReducer } from "../timeline/reducer.js";
import { resolveUsage } from "../timeline/usage.js";
import type { SessionMetaOp, TimelineBudget, TimelineItem, TimelineOp, UsageInfo } from "../timeline/types.js";
import { createPresentationScheduler, eventLoopPresentationPorts } from "../timeline/presentationScheduler.js";
import { turnEvent } from "./turnState.js";
import { lifecycleEvent } from "../connection/lifecycle.js";
import type { RetirementReason } from "../host/ownedRetirement.js";
import type { ProgressSignal } from "../host/turnWatchdog.js";
import { createSubagentTree } from "../subagents/subagentTree.js";
import { createSessionOptionsState } from "./sessionOptionsCache.js";
import { agentProtocolFingerprint } from "../protocol/negotiate.js";
import { createPromptDelivery } from "./promptDelivery.js";
import { createSessionTitleSync } from "./sessionTitle.js";
import { createAgentAccount } from "./agentAccount.js";
import { createAgentQuota } from "./agentQuota.js";
import { createForkRewind } from "./forkRewind.js";
import { USAGE_LIMIT_COPY } from "../presentation/usageLimit.js";
import { errorMessage } from "../util/errorMessage.js";
import { createChatHealth } from "./chatHealth.js";
import { createChatInteractions } from "./chatInteractions.js";
import { createChatLifecycle } from "./chatLifecycle.js";
import type { ChildNode } from "../subagents/childNode.js";
import { type ChildRecord } from "../subagents/associations.js";
import { isPlainObject } from "../util/guards.js";
import { CATALOG, messageText } from "../messages/catalog.js";
import {
  agentFailureRecord,
  chatScope,
  noticeKey,
  noticeSeverity,
  recordKey,
  recordText,
  severityOf,
  stopReasonRecord,
  toneOf,
  type RecordSpec,
} from "./agentMessages.js";

import type { ChatHooks, ChatAggregateArgs, ChatAggregate, ChatAggregateDeps, GenerationOwner, PendingV2Echo } from "./chatTypes.js";
import { createReplayLog } from "../timeline/replayLog.js";
import { chatDebug, chatLog, chatNow, createTurnLog } from "./chatDebug.js";
import { diagnosticLogLevel, type ChatDiagnosticKind } from "../subagents/diagnostic.js";
import { isAuthIntent as defaultIsAuthIntent, isAuthRequired as defaultIsAuthRequired, quotaExceededOf } from "../util/errors.js";


/** V9: the early-update buffer is bounded by distinct message ids. */
const MAX_BUFFERED_ECHO_IDS = 32;
/** Shorter turns get no time: nobody waited. */
const MIN_TURN_MS = 1000;

/** The user-message id an update reports, if it is a user message upsert or chunk. */
function userMessageIdOf(update: NormalizedUpdate): string | undefined {
  return (update.kind === "message" || update.kind === "messageChunk") && update.role === "user" ? update.messageId : undefined;
}

type DirectedUpdate = Extract<NormalizedUpdate, { kind: "sessionMessage" | "sessionMessageChunk" }>;

/** Is this ACCEPTED wire frame meaningful owning-turn progress?
 * Agent message/thought chunks, tool calls/updates, tool output, plan entries and usage
 * changes count; duplicate no-op status/usage is suppressed by the watchdog's
 * (key,value) memory. Titles, options/commands, user chunks, stderr, traffic
 * and typing never reach here as progress. */
function classifyProgress(update: NormalizedUpdate): ProgressSignal | undefined {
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
        value: canonicalValue([update.fields.status, update.fields.content, update.fields.rawOutput]),
      };
    // Streamed output is always new work, even when a chunk repeats.
    case "toolContentChunk":
      return { kind: "output", key: update.toolCallId };
    case "terminalChunk":
      return { kind: "output", key: update.terminalId };
    case "plan":
      return { kind: "plan", key: update.plan.planId ?? "plan", value: canonicalValue([update.plan.entries, update.plan.markdown]) };
    case "compaction":
      return {
        kind: "message",
        key: `compaction:${update.compactionId}`,
        value: canonicalValue([update.status, update.summary, update.error]),
      };
    case "compactionChunk":
      return { kind: "output", key: `compaction:${update.compactionId}` };
    case "usage":
      return { kind: "usage", key: "usage", value: canonicalValue({ used: update.used, size: update.size, cost: update.cost }) };
    default:
      return undefined;
  }
}

/** Child activity feeds the SAME root-turn budget, but keeps its
 * own duplicate-suppression memory — the host childId prefixes the dedup key. */
function scoped(childId: string, signal: ProgressSignal): ProgressSignal {
  return { ...signal, key: `${childId}:${signal.key}` };
}

/** Sorted-key JSON so wire-delivered object key order cannot change a
 * signature. Arrays keep their order; `undefined` members are
 * omitted exactly as `JSON.stringify` would. */
function canonicalValue(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (!isPlainObject(entry)) return entry;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(entry).sort()) sorted[key] = entry[key];
    return sorted;
  });
}

/** A stable signature of the ACCEPTED association record. Only
 * bounded record fields participate; `restored` and the raw wire `_meta` are
 * excluded so a restore commit can never masquerade as work. */
function announcementValue(record: ChildRecord): string {
  return canonicalValue({
    title: record.title ?? null,
    description: record.description ?? null,
    capabilities: record.capabilities ?? null,
    state: record.stateView ?? null,
    dirs: record.dirs,
  });
}

export function createChatAggregate({ agentDefinition, cwd, chatId, deps: inputDeps }: ChatAggregateArgs): ChatAggregate {
  // Fill the defaults on the caller's deps object: callers mutate it after
  // construction to install late seams.
  Object.assign(inputDeps, {
    isAuthIntent: inputDeps.isAuthIntent ?? defaultIsAuthIntent,
    isAuthRequired: inputDeps.isAuthRequired ?? defaultIsAuthRequired,
  });
  const deps = inputDeps as ChatAggregateDeps;
  // Streamed presentation coalesces on the event loop before
  // the Markdown computation; authoritative text and the revision stream stay
  // in the reducer/aggregate.
  const presentation = createPresentationScheduler(deps.presentationPorts ?? eventLoopPresentationPorts());
  // ONE shared root-tree image budget per aggregate — the
  // same reference feeds the root reducer and every child reducer (via
  // ChildNodePorts), so root and child timelines draw from one cumulative cap.
  const sharedBudget: TimelineBudget = (() => {
    let used = 0;
    return { current: () => used, add: (delta: number) => { used += delta; } };
  })();
  const reducer = createTimelineReducer(chatId, {
    log: deps.log,
    budget: sharedBudget,
    scheduler: presentation,
    onPresent: (env) => emitOp(env.op),
    sessionTarget: (sessionId) => subagents.sessionTarget(sessionId),
  });
  // Fork and rewind: the cursors the agent offers and the two requests.
  const forkRewind = createForkRewind({
    chatId,
    cwd,
    deps,
    reducer,
    owns: (owner) => owns(owner),
    current: () => lc.current(),
    lifecycle: () => lc.lifecycle(),
    turn: () => lc.turn(),
    binding: () => lc.binding(),
    restoreInFlight: () => lc.restoreInFlight(),
    protocolVersionOf: (owner) => protocolVersionOf(owner),
    emitOp: (op) => emitOp(op),
    redactAgentText,
    publishState: () => lc.publishState(),
    stopTurn: (owner) => { applyTurn(owner, { type: "stopRequested" }); },
    pauseQueue: (owner) => promptDelivery.pauseQueueOnStop(owner),
    drainQueue: (owner) => promptDelivery.scheduleQueueDrain(owner),
    unplaced: () => emitRecord({ code: "session.rewound-unplaced", params: undefined }),
    historyCut: (owner, removed, previous) => {
      // Settled cards of the removed history go with it; an open one still needs its answer.
      interactions.reanchor(owner, removed, previous, "drop");
      clearRecordMessages();
    },
    afterRewind: () => syncBackground(),
  });
  const { rewinding, forkOffered, syncForkActions } = forkRewind;
  /** This chat created its session, and no prompt has gone out in it yet. */
  let createdUnsent = false;
  let latestUsage: UsageInfo | undefined;
  let sessionTitle: string | undefined;
  /** The agent's own session `updatedAt` (epoch ms) — session_info_update. */
  let sessionUpdatedAt: number | undefined;
  /** Newest live user prompt / agent update / turn end seen by this host
   * in this run. Restore replay is history, not activity. */
  let observedActivityAt: number | undefined;
  let rev = 0, seq = 0;
  // Turn identity for the watchdog — incremented on every accepted
  // promptSent so stale progress/timer callbacks can never touch a newer turn.
  let turnToken = 0;
  /** The running turn that began with a prompt of this chat. */
  let timedTurn: { readonly startedAt: number; readonly lastRow: string | undefined; hasPrompt: boolean } | undefined;
  /** Debug only: the single "turn ended" line writer, shared with the lifecycle. */
  const turnLog = createTurnLog(deps);
  // N-6: the watchdog, its readable health, the stall dismissal and the sticky
  // crash/recovery bar messages live in src/chat/chatHealth.ts.
  const health = createChatHealth({
    chatId,
    cwd,
    deps,
    liveTurnIdentity: () => lc.liveTurnIdentity(),
    isDisposed: () => lc.isDisposed(),
    binding: () => lc.binding(),
    agentDefinition: () => lc.agentDefinition(),
  });
  const watchdog = health.watchdog;
  // Child presentation identity is chat-lifetime state (survives owner
  // swaps — retained identity is a later concern); only the live routing
  // table is generation-owned. No module-scope state anywhere in this family.
  // Association tree state (child identity/lifetime/diagnostics) —
  // chat-lifetime; the live session table inside it is generation-scoped.
  // 8D1: the child tree, its timers and the root directed store live in
  // src/subagents/subagentTree.ts. Every non-tree fact is a ctx accessor so
  // the aggregate stays the owner of turn/delivery/lifecycle state.
  const subagents = createSubagentTree({
    chatId,
    cwd,
    deps,
    sharedBudget,
    watchdog,
    isDisposed: () => lc.isDisposed(),
    childrenChanged: () => {
      syncBackground();
      for (const { op } of reducer.refreshSessionLinks()) emitOp(op);
      for (const node of subagents.childNodes()) node.refreshSessionLinks();
    },
    current: () => lc.current(),
    isOwned: (owner) => owns(owner),
    turnToken: () => turnToken,
    protocolVersionOf: (owner) => protocolVersionOf(owner),
    restoreInFlight: () => lc.restoreInFlight(),
    isReplaying: (sessionId) => replayingSessions.has(sessionId),
    noteReplaying: (sessionId) => { replayingSessions.add(sessionId); },
    isReplayCompleted: (sessionId) => replayCompletedSessions.has(sessionId),
    clearReplayWindows: () => { replayingSessions.clear(); replayCompletedSessions.clear(); },
    announcementValue,
    diagnostic: (owner, kind, text) => diagnostic(owner, kind, text),
    cancelCard: (owner, card) => { interactions.cancelCard(owner, card); },
    reducer,
    emitOp: (op) => emitOp(op),
  });
  const owns = (owner: GenerationOwner): boolean => lc.owns(owner);
  const nextRowId = (prefix: string) => `${prefix}-${++seq}`;
  const protocolVersionOf = (owner: GenerationOwner): ProtocolVersion | undefined =>
    owner.connection?.peer.protocolVersion;
  // Host-owned pending interaction cards — register/dismiss/resolve
  // all ride the owning generation, so retirement clears them naturally.
  // CORE-7: the interaction cluster lives in src/chat/chatInteractions.ts.
  const interactions = createChatInteractions({
    chatId,
    cwd,
    agentDefinition: () => lc.agentDefinition(),
    deps,
    reducer,
    subagents,
    watchdog,
    owns,
    current: () => lc.current(),
    nextSeq: () => ++seq,
    turn: () => lc.turn(),
    turnToken: () => turnToken,
    applyTurn: (owner, event) => applyTurn(owner, event),
  });
  // 8D3: the session-option and slash-command caches live in
  // src/chat/sessionOptionsCache.ts. Reads are accessors so the setup/restore paths
  // and promptDelivery always see the live view.
  const sessionOptionsCache = createSessionOptionsState({
    chatId,
    cwd,
    deps,
    owns,
    protocolVersionOf,
    current: () => lc.current(),
    spawnedFingerprint: () => agentProtocolFingerprint(lc.agentDefinition()),
  });
  // 8D2: the prompt queue and delivery lifecycle live in
  // src/chat/promptDelivery.ts. Every non-delivery fact is a ctx accessor so the
  // aggregate stays the owner of turn/lifecycle/connection state.
  const promptDelivery = createPromptDelivery({
    chatId,
    cwd,
    deps,
    owns,
    reducer,
    rewinding,
    isDisposed: () => lc.isDisposed(),
    current: () => lc.current(),
    lifecycle: () => lc.lifecycle(),
    turn: () => lc.turn(),
    binding: () => lc.binding(),
    setBinding: (next) => lc.setBinding(next),
    setCreatingSession: (next) => lc.setCreatingSession(next),
    protocolVersionOf,
    firstPromptPending: () => api.firstPromptPending(),
    markSessionCreated: () => { createdUnsent = true; },
    markPromptSent: () => { createdUnsent = false; },
    nextQueueId: () => `queued-${++seq}`,
    sessionOptionsCache,
    drainPending,
    observeActivity,
    applyTurn,
    emitOp,
    emitHostRow,
    nextRowId,
    emitRecord: (record) => emitRecord(record),
    limitName: (limit) => quota.nameOf(limit),
    promptFailureSpec,
    reanchor: (owner, removed, previous, settled) => interactions.reanchor(owner, removed, previous, settled),
    settleV2Insertion,
    applyUpdate,
    routeAuthError,
    routePromptAuthError,
    notifyStateChange: () => lc.publishState(),
    noteV2Insertion,
  });

  function emitOp(op: TimelineOp | SessionMetaOp): void {
    // Meta ops are intercepted in applyUpdate before emitOp; this guard keeps
    // the wire type (OutEnvelope) timeline-only and narrows for deps.emit.
    if (op.kind === "usage" || op.kind === "meta" || op.kind === "commands" || op.kind === "options") return;
    if (op.kind === "append" && op.item.type === "user" && lc.turn().phase !== "idle") {
      if (timedTurn?.hasPrompt === false) timedTurn.hasPrompt = true;
      else {
        reducer.markJoined(op.item.id);
        op = { kind: "append", item: { ...op.item, joined: true } };
      }
    }
    deps.emit({ chatId, rev: ++rev, op });
    // A new prompt can take the position after its neighbour.
    if (op.kind === "append" && op.item.type === "user") syncForkActions();
  }
  /** The background rows as last published, to publish again only on a visible change. */
  let publishedBackground = "[]";
  function backgroundItems(): BackgroundItemView[] {
    const list = lc.background();
    if (list.length === 0) return [];
    const children = flattenSubagentRows(subagents.subagentTree());
    return projectBackgroundWork(list, {
      tool: reducer.backgroundTool,
      terminal: reducer.backgroundTerminal,
      subagent: (sessionId) => children.find((row) => row.sessionId === sessionId),
    });
  }
  /** A listed item's own title or status changed without a new list. */
  function syncBackground(): void {
    if (lc.background().length === 0) return;
    if (JSON.stringify(backgroundItems()) !== publishedBackground) lc.publishState();
  }
  /** Agent-authored text only: stderr lines, crash output, error detail. */
  function redactAgentText(text: string): string {
    return deps.redact === undefined ? text : deps.redact(text);
  }
  function emitHostRow(item: TimelineItem): void {
    const op = reducer.hostAppend(item);
    if (op) emitOp(op);
  }
  /** The agent's name in headlines ("Claude Code reported an error."). */
  function agentLabel(): string {
    return lc.agentDefinition().displayName ?? deps.agentName ?? "The agent";
  }
  /**
   * A record (messages refactor 4A): a notice row in the transcript (the root's, or a
   * subagent's own) and, for an error or warning, the bar entry that points at it
   * ("Jump to"). The agent's text is the row's detail and the message's detail, redacted
   * once here. A code that is not a record (a sticky condition) is another family's.
   */
  function emitRecord(record: RecordSpec, child?: ChildNode): void {
    const text = recordText(record.code, record.params);
    const tone = toneOf(severityOf(record.code));
    const detail = record.detail === undefined || record.detail === "" ? undefined : redactAgentText(record.detail);
    const port = deps.messages;
    const raises = port !== undefined && tone !== undefined && CATALOG[record.code].lifetime === "record";
    const row = {
      type: "notice" as const,
      text,
      ...(tone !== undefined ? { tone } : {}),
      ...(detail !== undefined ? { subLine: detail } : {}),
      ...(raises ? { raised: true as const } : {}),
    };
    let rowId: string;
    if (child !== undefined) {
      rowId = child.appendHostRow(row);
    } else {
      rowId = nextRowId("notice");
      emitHostRow({ ...row, id: rowId });
    }
    if (!raises) return;
    const scope = chatScope(chatId, child?.childId);
    const diagnosticRef = detail === undefined ? undefined : port.diagnose?.(record.code, detail, chatId);
    const key = recordKey(record.code, scope, turnToken, detail ?? text);
    raisedRecordKeys.add(key);
    port.raise(record.code, scope, record.params, {
      key,
      anchor: { kind: "timeline", rowId },
      ...(detail !== undefined ? { detail } : {}),
      ...(diagnosticRef !== undefined ? { diagnosticRef } : {}),
    });
  }
  /** The record for a failed prompt: an error the agent answered with is classified; any
   * other failure (ours, or a lost transport) keeps its own sentence. */
  function promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec {
    if (error instanceof RequestError) {
      return agentFailureRecord(error, { channel: "response", operation: "prompt", agentName: agentLabel(), protocol });
    }
    return { code: "prompt.failed", params: { detail: localDetail } };
  }
  /** The record messages of the current turn: a record is current until the next turn starts
   * or the chat closes, then the host withdraws it (the timeline row stays). */
  const raisedRecordKeys = new Set<string>();
  function clearRecordMessages(): void {
    for (const key of raisedRecordKeys) deps.messages?.clear(key);
    raisedRecordKeys.clear();
  }
  /** A live `notice` update from the agent: an event for the bar only (no timeline row). It
   * is attributed, redacted, merged by its title, and never asks the user to act. */
  function raiseAgentNotice(notice: NormalizedNotice, childId?: string): void {
    const port = deps.messages;
    if (port === undefined) return;
    const title = redactAgentText(notice.title.trim());
    if (title === "") return;
    const description = notice.description !== undefined && notice.description.trim() !== ""
      ? redactAgentText(notice.description.trim())
      : undefined;
    const scope = chatScope(chatId, childId);
    port.raise("agent.notice", scope, { agent: agentLabel(), title }, {
      key: noticeKey(scope, title),
      severity: noticeSeverity(notice.severity),
      ...(description !== undefined ? { detail: description } : {}),
    });
  }
  /** A live prompt, accepted update or turn end. A load/resume replay is
   * history, never activity. */
  function observeActivity(): void {
    if (lc.restoreInFlight()) return;
    // Whole seconds, the label's precision: a millisecond stamp would make
    // every streamed update a new card and defeat the publish dedup.
    observedActivityAt = Math.floor(Date.now() / 1000) * 1000;
  }
  /** The card's one activity fact — newest of the agent's own
   * `updatedAt` and this host's observed live activity. */
  function lastActivityAt(): number | undefined {
    if (sessionUpdatedAt === undefined) return observedActivityAt;
    if (observedActivityAt === undefined) return sessionUpdatedAt;
    return Math.max(sessionUpdatedAt, observedActivityAt);
  }
  function routeAuthError(owner: GenerationOwner, error: unknown): void {
    routeAuthErrorIf(owner, error, deps.isAuthIntent);
  }
  /** A failed prompt turn may move to auth-required only on the explicit -32000 code;
   *  message text mentioning a key or login stays an ordinary turn failure. */
  function routePromptAuthError(owner: GenerationOwner, error: unknown): void {
    routeAuthErrorIf(owner, error, deps.isAuthRequired);
  }
  function routeAuthErrorIf(owner: GenerationOwner, error: unknown, isAuth: (error: unknown) => boolean): void {
    if (!owns(owner) || !isAuth(error)) return;
    chatLog(deps, owner.identity, "info", "authentication required (agent answered with an auth error)");
    lc.setState(lifecycleEvent(lc.lifecycle(), { type: "errorRaised", error }, { isAuthIntent: isAuth }), lc.turn());
    if (owns(owner)) deps.onRpcError?.(error);
  }
  function applyTurn(owner: GenerationOwner, event: Parameters<typeof turnEvent>[1], outcome?: string): boolean {
    if (!owns(owner)) return false;
    const wasIdle = lc.turn().phase === "idle";
    const { state, effects } = turnEvent(lc.turn(), event);
    if (!effects.accepted) return false;
    // Debug: one turn-ended line per turn, on the accepted transition to idle.
    if (wasIdle && state.phase !== "idle") {
      turnLog.start();
      // Work the agent begins by itself may have begun before this host saw it.
      // A prompt held behind the last turn can report its turn before its insertion.
      timedTurn = event.type === "promptSent" || owner.pendingEcho !== undefined ? { startedAt: chatNow(deps), lastRow: lastRowId(), hasPrompt: false } : undefined;
    }
    if (!wasIdle && state.phase === "idle") {
      const reason = outcome
        ?? (event.type === "promptResponse" || event.type === "foregroundState" ? event.stopReason : undefined)
        ?? (event.type === "processExited" ? "process-exited" : "unspecified");
      turnLog.end(owner.identity, reason, event.type);
    }
    // The single settle signal, whichever version delivered it: v1's prompt
    // response or v2's idle `state_update`.
    const settles = event.type === "promptResponse"
      || (event.type === "foregroundState" && event.state === "idle");
    const stopReason = event.type === "promptResponse" || event.type === "foregroundState"
      ? event.stopReason
      : undefined;
    // A settled turn is host-observed activity; its time survives a reload
    // for this run and is never a restore/creation time.
    if (settles) observeActivity();
    // A dismissed stall never outlives its turn. Settle clears the
    // fact independently of the watchdog's healthy frame, and the readable
    // health drops with it so a dismissal projection never re-shows the stall.
    if (settles) {
      health.endStallEpisode();
    }
    if (event.type === "promptSent") {
      turnToken++;
      clearRecordMessages();
      // A new turn is a new stall episode.
      health.endStallEpisode();
      promptDelivery.notePromptSent(owner);
      quota.warnIfClose();
    }
    lc.setState(lc.lifecycle(), state);
    watchdog?.turnState(
      { generation: owner.identity.generation, turnToken },
      { phase: state.phase, pending: state.phase === "waiting" || state.phase === "cancelRequested" ? state.pending : 0 },
    );
    if (!owns(owner)) return false;
    if (event.type === "stopRequested") promptDelivery.pauseQueueOnStop(owner);
    if (!owns(owner)) return false;
    if (effects.markToolsCancelRequested) {
      for (const patch of reducer.markToolsCancelRequested()) {
        if (!owns(owner)) return false;
        emitOp(patch.op);
      }
      owner.tracker.cancelPending();
    }
    if (!owns(owner)) return false;
    if (effects.turnCancelled) {
      // The agent sends the last updates of the stopped work first, so a
      // compaction still open got none. After any other end it may go on by itself.
      for (const patch of reducer.cancelCompactions()) emitOp(patch.op);
      emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("turn.cancelled") });
    }
    // Distinct end-of-turn notices for non-end_turn stop
    // reasons; cancelled keeps its existing notice above, end_turn none.
    if (settles) {
      if (stopReason === "end_turn") promptDelivery.noteTurnDone();
      const stopRecord = stopReasonRecord(stopReason);
      if (stopRecord !== undefined) emitRecord(stopRecord);
    }
    if (state.phase === "idle") {
      if (!wasIdle && owns(owner)) reducer.boundary(); // nothing is open after a turn
      const ended = timedTurn;
      timedTurn = undefined;
      // A turn cut off by the end of the process has no end of its own.
      if (settles && ended !== undefined && owns(owner)) showTurnTime(ended);
    }
    if (owns(owner) && effects.sendCancel) sendCancel(owner);
    // On v2 the settle arrives later than the prompt call, so the queue drain
    // must be armed here too (it still delivers only on idle).
    if (owns(owner) && !wasIdle && state.phase === "idle") promptDelivery.scheduleQueueDrain(owner);
    return true;
  }
  const lastRowId = (): string | undefined => reducer.rows().at(-1)?.id;
  function showTurnTime(turn: { readonly startedAt: number; readonly lastRow: string | undefined }): void {
    const ms = chatNow(deps) - turn.startedAt;
    // A turn that left no row would put its time on the one before.
    if (ms < MIN_TURN_MS || lastRowId() === turn.lastRow) return;
    const op = reducer.setTurnTime(ms);
    if (op !== null) emitOp(op);
  }
  function sendCancel(owner: GenerationOwner): void {
    if (owner.sessionId === undefined || !owner.connection) return;
    chatDebug(deps, owner.identity, "session/cancel sent");
    const reportFailure = (error: unknown): void => {
      deps.log.error(`chatAggregate: session/cancel failed: ${redactAgentText(errorMessage(error))}`);
    };
    try {
      const sent = owner.connection.peer.cancel(owner.sessionId);
      void sent.catch(reportFailure);
    } catch (error) { reportFailure(error); }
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
    const backgroundChanged = lc.noteBackground(background);
    for (const patch of reducer.setBackgroundTools(backgroundToolIds(background))) emitOp(patch.op);
    // A repeated state_update is idempotent for the turn but still carries the
    // current background snapshot, so a changed list must publish even
    // when the transition itself is a no-op.
    const publishRepeatedBackground = (): void => {
      if (!backgroundChanged || !owns(owner)) return;
      lc.publishState();
    };
    if (update.state !== "idle") observeActivity();
    if (update.state === "idle" && update.stopReason === "error" && lc.turn().phase !== "idle") {
      // Inserted, then failed: the turn ran, so the headline says the agent reported an
      // error and no resend is offered; the agent's own text is the attributed detail.
      const failure = agentFailureRecord(update.error, {
        channel: "stop-reason",
        operation: "prompt",
        agentName: agentLabel(),
        protocol: protocolVersionOf(owner),
      });
      applyTurn(owner, { type: "foregroundState", state: "idle", stopReason: "error" });
      if (!owns(owner)) return;
      emitRecord(failure);
      const reached = quotaExceededOf(update.error);
      if (reached !== undefined) promptDelivery.noteUsageLimit(reached, { text: USAGE_LIMIT_COPY.continueText });
      return;
    }
    const accepted = applyTurn(owner, {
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
    if (!owns(owner)) return;
    if (lc.turn().phase !== "idle") return;
    applyTurn(owner, { type: "promptSent" });
  }
  /** V9 (D6a): insertion observed — the submitted text becomes the user bubble
   * and any early update for that id is replayed onto it. */
  function settleV2Insertion(owner: GenerationOwner, echo: PendingV2Echo, messageId: string | undefined): void {
    if (!owns(owner)) return;
    emitOp(reducer.echoUser(echo.text, echo.attachments, { bindByMessageId: true }));
    owner.pendingEcho = undefined;
    if (messageId !== undefined) reducer.bindEcho(messageId);
    else reducer.settleEcho();
    for (const buffered of echo.buffered) applyUpdate(owner, buffered.update);
    syncForkActions(); // the prompt row has its message id now
  }
  function applyUpdate(owner: GenerationOwner, update: NormalizedUpdate): boolean {
    if (!owns(owner) || lc.lifecycle().phase === "crashed") return false;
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
        if (owner.sessionId !== undefined && replayingSessions.delete(owner.sessionId)) {
          replayCompletedSessions.add(owner.sessionId);
        }
        if (lc.endRestoreInFlight()) {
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
        const usage = resolveUsage(latestUsage, envelope.op);
        latestUsage = usage;
        deps.onSessionInfo?.({ usage });
        return true;
      }
      if (envelope.op.kind === "meta") {
        if (envelope.op.title !== undefined) sessionTitle = envelope.op.title;
        if (envelope.op.updatedAt !== undefined) sessionUpdatedAt = envelope.op.updatedAt;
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
    observeActivity();
    if (envelope !== null) emitOp(envelope.op);
    // Output never changes what the background list shows.
    if (update.kind !== "terminalChunk") syncBackground();
    return true;
  }
  function handleUpdate(owner: GenerationOwner, params: SessionUpdateParams): void {
    if (!owns(owner) || lc.lifecycle().phase === "crashed") return;
    if (owner.sessionId === undefined) { owner.pendingUpdates.push(params); return; }
    routeUpdate(owner, params);
  }
  function drainPending(owner: GenerationOwner): void {
    const buffered = owner.pendingUpdates; owner.pendingUpdates = [];
    for (const p of buffered) {
      if (!owns(owner)) return;
      routeUpdate(owner, p);
    }
  }
  /** Work in any session of this chat feeds the one root-turn budget. `node`
   * undefined = the root session. */
  function reportProgress(owner: GenerationOwner, node: ChildNode | undefined, signal: ProgressSignal | undefined): void {
    if (signal === undefined) return;
    watchdog?.progress(
      { generation: owner.identity.generation, turnToken },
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
        diagnostic(owner, directed ? "unannounced-directed-message" : "unannounced-session-update", text);
        subagents.bumpDiagnostic("unannounced-traffic", text);
        return;
      }
      node = target.node;
    }
    if (directed) {
      applyDirectedMessage(owner, sessionId, node, update);
      return;
    }
    turnLog.observe(owner.identity, sessionId, node !== undefined, update);
    if (update.kind === "notice") {
      // A live event, not history: replayed notices are not raised again. Never a row.
      if (!lc.restoreInFlight() && !replayingSessions.has(sessionId)) raiseAgentNotice(update.notice, node?.childId);
      return;
    }
    if (node === undefined) {
      if (applyUpdate(owner, update)) rootReplay.track(messageIdOf(update), () => { applyUpdate(owner, update); });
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
      if (update.state === "idle" && update.stopReason === "error" && !repeated) {
        emitRecord(agentFailureRecord(update.error, {
          channel: "stop-reason",
          operation: "prompt",
          agentName: agentLabel(),
          protocol: protocolVersionOf(owner),
        }), node);
      }
      subagents.scheduleChildChange(node.childId);
      return;
    }
    if (update.kind === "replayComplete") {
      if (replayingSessions.delete(node.childSessionId)) {
        replayCompletedSessions.add(node.childSessionId);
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
    if (node === undefined) rootReplay.track(messageId, applyRoot);
    else subagents.trackChildFrame(node, messageId, applyChild);
    // An identical upsert changes no field and is no progress. The `dm:`
    // namespace keeps the wire id apart from the transcript's agent chunk ids.
    if (node === undefined ? applyRoot() : applyChild(node)) {
      reportProgress(owner, node, { kind: "message", key: `dm:${messageId}` });
    }
    if (node !== undefined) subagents.scheduleChildChange(node.childId);
  }
  /** V7: replay boundaries are per session (SDK header: "a parent's
   * replay_complete says nothing about its children"). A session in this set
   * is still delivering replayed history; its child state and capabilities
   * are historical until its own replay_complete. The completed set stops a
   * later parent-stream announcement from reopening a closed window. */
  const replayingSessions = new Set<string>();
  const replayCompletedSessions = new Set<string>();
  const rootReplay = createReplayLog();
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
  // N-6: the connection lifecycle (generation owner, lifecycle/turn/binding state
  // and its publication, establishment, restoration, retirement, teardown) lives
  // in src/chat/chatLifecycle.ts. Everything else it needs from the aggregate is
  // a ctx entry; the aggregate reads the lifecycle state through its accessors.
  function busyForSend(): boolean {
    // A chat still connecting (first start or reconnect) queues: the drain
    // holds until ready and establish() arms it, so nothing is refused.
    return lc.lifecycle().phase === "connecting"
      || lc.turn().phase !== "idle"
      || rewinding()
      || lc.current()?.operation !== undefined
      || promptDelivery.waitingCount() > 0;
  }
  /** Live connection AND negotiated protocol v2 AND busy for send. */
  function liveSendNowOffered(): boolean {
    const owner = lc.current();
    if (owner?.connection === undefined || lc.isDisposed() || lc.lifecycle().phase !== "ready") return false;
    return owner.connection.peer.protocolVersion === 2 && busyForSend();
  }
  function liveSendNowDefault(): boolean {
    return deps.sendNowDefault?.() === true;
  }
  const lc = createChatLifecycle({
    chatId,
    cwd,
    agentDefinition,
    deps,
    reducer,
    watchdog,
    health,
    subagents,
    promptDelivery,
    sessionOptionsCache,
    replayingSessions,
    replayCompletedSessions,
    rootReplay,
    cursors: forkRewind.cursors,
    turnToken: () => turnToken,
    protocolVersionOf,
    nextRowId,
    emitOp,
    emitHostRow,
    redactAgentText,
    diagnostic,
    turnLog,
    applyTurn,
    drainPending,
    hooksFor,
    clearRecordMessages,
    sendCancel,
    routeAuthError,
    sessionMeta: () => ({ title: sessionTitle, usage: latestUsage, updatedAt: sessionUpdatedAt }),
    restoreSessionMeta: (meta) => {
      sessionTitle = meta.title;
      latestUsage = meta.usage;
      sessionUpdatedAt = meta.updatedAt;
    },
    onSessionEstablished: () => {
      forkRewind.cursors.commitReplay();
      syncForkActions(true);
      titleSync.flush();
      quota.refresh(lc.current());
      quota.warnIfClose();
    },
    syncForkActions,
    forkOffered,
    account: () => account.view(),
    quota: () => quota.view(),
    onConnected: (owner) => { account.connected(owner); quota.refresh(owner); },
    backgroundItems: () => {
      const items = backgroundItems();
      publishedBackground = JSON.stringify(items);
      return items;
    },
    onDispose: () => titleSync.dispose(),
    sendNowOffered: liveSendNowOffered,
    sendNowDefault: liveSendNowDefault,
  });
  const titleSync = createSessionTitleSync({
    deps,
    owns,
    current: () => lc.current(),
    established: () => lc.binding().state === "established",
    adopt: (stored) => {
      sessionTitle = stored;
      deps.onSessionInfo?.({ title: stored });
    },
    refused: (error) => emitHostRow({
      type: "notice",
      id: nextRowId("notice"),
      text: messageText("session.title-not-stored", { reason: redactAgentText(errorMessage(error)) }),
      tone: "warning",
    }),
  });
  function diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void {
    // Retired-generation text is agent-authored: redact with the secrets of the
    // process that produced it, not those of its replacement.
    const redact = owner.redact ?? redactAgentText;
    deps.log[diagnosticLogLevel(kind)](`[chat=${owner.identity.chatId} generation=${owner.identity.generation}] chatAggregate: retired ${kind}: ${redact(text)}`);
  }
  /** The wire seams both negotiation attempts share. */
  function hooksFor(owner: GenerationOwner): ChatHooks {
    return {
      // Root-or-announced-child resolution, one choke point. A
      // session-scoped request naming anything else fails closed
      // (unknown-session → -32602 upstream) and bumps the diagnostic.
      requestScope: (incomingSessionId) => {
        if (!owns(owner)) return { state: "retired" };
        if (incomingSessionId === undefined) {
          return owner.sessionId === undefined
            ? { state: "request-only" }
            : { state: "session", sessionId: owner.sessionId };
        }
        const sid = typeof incomingSessionId === "string" ? incomingSessionId : undefined;
        if (sid === undefined) return { state: "unknown-session" };
        if (owner.sessionId !== undefined && sid === owner.sessionId) {
          return { state: "session", sessionId: owner.sessionId };
        }
        const target = owner.router.resolve(sid);
        if (target.kind === "child") return { state: "session", sessionId: sid, childId: target.node.childId };
        subagents.bumpDiagnostic("unannounced-request", "session-scoped request for a session that is neither the root nor an announced child");
        return { state: "unknown-session" };
      },
      onUpdate: (params) => handleUpdate(owner, params),
      openRequest: (id, options, scope) => interactions.openRequest(owner, id, options, scope),
      completeElicitation: (id) => interactions.completeElicitationOn(owner, id),
      authStatusUpdated: (status) => account.updated(owner, status),
      quotaStatusUpdated: (status) => quota.updated(owner, status),
    };
  }


  const account = createAgentAccount({
    chatId,
    deps,
    current: () => lc.current(),
    owns,
    authMethods: () => lc.authMethods(),
    publishState: () => lc.publishState(),
    redact: redactAgentText,
  });
  const quota = createAgentQuota({
    chatId,
    deps,
    current: () => lc.current(),
    owns,
    open: () => lc.lifecycle().phase === "ready" && lc.current()?.sessionId !== undefined,
    publishState: () => lc.publishState(),
    warn: ({ label, usedPercent }, reached) => emitRecord({
      code: "agent.quota-warning",
      params: { agent: agentLabel(), limit: label, reached, ...(usedPercent === undefined ? {} : { percent: Math.round(usedPercent) }) },
    }),
    redact: redactAgentText,
  });
  const api: ChatAggregate = {
    start: lc.api.start,
    loadExisting: lc.api.loadExisting,
    resumeExisting: lc.api.resumeExisting,
    applyAuthEvent: lc.api.applyAuthEvent,
    reconnect: lc.api.reconnect,
    retryEstablishment: lc.api.retryEstablishment,
    retainedEstablishment: lc.api.retainedEstablishment,
    cancelLoad() {
      const owner = lc.current();
      if (!owner || !owns(owner)) return;
      owner.operation?.controller.abort();
    },
    prompt(text, attachments, options) {
      return promptDelivery.prompt(text, attachments, options);
    },
    async cancelTurn(expected) {
      const owner = lc.current();
      if (owner === undefined || !owns(owner)) return false;
      // A delayed action for turn T1 (or a retired
      // generation) can never retarget successor work — exact identity only.
      if (owner.identity.generation !== expected.generation || turnToken !== expected.turnToken) return false;
      if (lc.turn().phase !== "running" && lc.turn().phase !== "waiting") return false;
      applyTurn(owner, { type: "stopRequested" });
      return true;
    },
    turnIdentity: () => lc.liveTurnIdentity(),
    async cancelItem(toolRowId) {
      const owner = lc.current();
      if (owner === undefined || !owns(owner) || owner.sessionId === undefined || owner.connection === undefined) {
        return { ok: false, reason: "this chat has no live session" };
      }
      const sendCancelItem = owner.connection.peer.cancelItem;
      if (sendCancelItem === undefined) return { ok: false, reason: "item cancel is not supported by this connection" };
      // Re-read the advertised marker from the entity state at send time; the
      // intent's earlier gate is never the authority.
      const target = reducer.cancelTargetOf(toolRowId);
      if (target === undefined) {
        emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("item.not-stoppable"), tone: "warning" });
        return { ok: false, reason: "no advertised cancellation for this item" };
      }
      try {
        await sendCancelItem({ sessionId: owner.sessionId, ...target });
      } catch (error) {
        // The response only accepts the request; the agent reports the outcome
        // (exit status / final tool status) itself.
        if (owns(owner)) {
          emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("item.stop-not-accepted"), tone: "warning" });
        }
        deps.log.error(`chatAggregate: item cancel failed: ${redactAgentText(errorMessage(error))}`);
        return { ok: false, reason: "the agent did not accept the stop request" };
      }
      return { ok: true };
    },
    forkOffered,
    forkSession: forkRewind.forkSession,
    rewindSession: forkRewind.rewindSession,
    async authenticate(methodId) {
      const owner = lc.current();
      if (!owner || !owns(owner) || !owner.connection) throw new Error("chat disposed or not started");
      try {
        await owner.connection.peer.authenticate(methodId, owner.cancellation.signal);
      } catch (error) { if (owns(owner)) throw error; return; }
      account.signedIn(owner);
    },
    account: () => account.view(),
    requestSignIn: () => account.requestSignIn(),
    signOut: () => account.signOut(),
    // A chat whose open failed is already torn down but stays registered with its recovery
    // card; only an explicit close or dispose (the registry removing it) ends that headline.
    close: (reason?: RetirementReason) => { health.clearRecoveryCardMessage(); return lc.teardown(true, reason); },
    dispose: () => { health.clearRecoveryCardMessage(); return lc.teardown(); },
    snapshot: () => {
      // reducer.snapshot() flushes queued presentation (bumping `rev`
      // through emitOp) — the returned rev must cover every flushed op.
      const items = reducer.snapshot();
      return { rev, items };
    },
    appendNotice: (text, tone) => {
      emitHostRow({ type: "notice", id: nextRowId("notice"), text, ...(tone !== undefined ? { tone } : {}) });
    },
    reportPromptFailure: (error, localDetail) => {
      const owner = lc.current();
      emitRecord(promptFailureSpec(error, localDetail, owner === undefined ? undefined : protocolVersionOf(owner)));
    },
    redactText: redactAgentText,
    latestUsage: () => latestUsage,
    promptCapabilities: () => {
      const owner = lc.current();
      return owner?.capabilities === undefined
        ? null
        : {
            image: owner.capabilities.promptImage,
            audio: owner.capabilities.promptAudio,
            embeddedContext: owner.capabilities.promptEmbeddedContext,
          };
    },
    sessionTitle: () => sessionTitle,
    setSessionTitle: titleSync.set,
    availableCommands: () => sessionOptionsCache.availableCommands(),
    sessionOptions: () => sessionOptionsCache.sessionOptions(),
    authMethods: () => lc.authMethods(),
    pendingInteractions: () => (lc.current()?.interactions ?? []).slice(),
    answeredPermissions: () => (lc.current()?.answered ?? []).slice(),
    answeredElicitations: () => (lc.current()?.answeredElicitations ?? []).slice(),
    completeElicitation: (elicitationId) => {
      const owner = lc.current();
      if (!owner || !owns(owner)) return false;
      return interactions.completeElicitationOn(owner, elicitationId);
    },
    resolveInteraction(interactionId, result) {
      return interactions.resolveInteraction(interactionId, result);
    },
    cancelInteraction(interactionId) {
      return interactions.cancelInteraction(interactionId);
    },
    setAutoApprove: (enabled) => interactions.setAutoApprove(enabled),
    autoApprove: () => interactions.autoApprove(),
    // The agent's own rejection text reaches a row and the bar: redact it here, once.
    setOption: async (configId, value) => {
      const result = await sessionOptionsCache.setOption(configId, value);
      return result.ok ? result : { ...result, reason: redactAgentText(result.reason) };
    },
    agentDefinition: () => lc.agentDefinition(),
    connectionIdentity: () => lc.current()?.identity,
    turnHealth: () => health.turnHealth(),
    healthDismissed: () => health.healthDismissed(),
    dismissHealth: health.dismissHealth,
    state: () => {
      const activity = lastActivityAt();
      const sessionId = lc.current()?.sessionId;
      const offered = forkOffered();
      const accountView = account.view();
      const limits = quota.view();
      return {
        lifecycle: lc.lifecycle(),
        turn: lc.turn(),
        binding: lc.binding(),
        turnIdentity: lc.liveTurnIdentity(),
        background: backgroundItems(),
        sendNowOffered: liveSendNowOffered(),
        sendNowDefault: liveSendNowDefault(),
        ...(offered !== undefined ? { forkOffered: offered } : {}),
        ...(accountView !== undefined ? { account: accountView } : {}),
        ...(limits !== undefined ? { quota: limits } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(activity !== undefined ? { lastActivityAt: activity } : {}),
      };
    },
    firstPromptPending: () => createdUnsent || api.state().sessionId === undefined,
    enqueuePrompt: (submission) => promptDelivery.enqueuePrompt(submission),
    enqueueNextPrompt: (submission) => promptDelivery.enqueueNextPrompt(submission),
    removeQueued(id) {
      return promptDelivery.removeQueued(id);
    },
    clearQueued(includeNext) {
      promptDelivery.clearQueued(includeNext === true);
    },
    schedulePrompt: (submission, sendAt) => promptDelivery.schedulePrompt(submission, sendAt),
    updateScheduled: (id, change) => promptDelivery.updateScheduled(id, change),
    sendWaiting: (id) => promptDelivery.sendWaiting(id),
    continueAfterLimit: (sendAt) => promptDelivery.continueAfterLimit(sendAt),
    dismissLimit: () => promptDelivery.dismissLimit(),
    setAutoContinue: (mode) => promptDelivery.setAutoContinue(mode),
    restoreUnsent: (rows) => promptDelivery.restoreUnsent(rows),
    unsentRows: () => lc.isDisposed() ? undefined : promptDelivery.unsentRows(),
    resumeQueue() {
      return promptDelivery.resumeQueue();
    },
    queuedPromptText: (id) => promptDelivery.queuedPromptText(id),
    queuedProjection: () => promptDelivery.queueProjectionNow(),
    busyForSend,
    requestInFlight: () => lc.current()?.operation !== undefined,
    sendNowOffered: () => liveSendNowOffered(),
    sendNowDefault: () => liveSendNowDefault(),
    protocolVersion: () => lc.current()?.connection?.peer.protocolVersion,
    childNodes: () => subagents.childNodes(),
    treeDiagnostics: () => subagents.treeDiagnostics(),
    cancelChildWork: (childId) => subagents.cancelChildWork(childId),
    subagentTree: () => subagents.subagentTree(),
  };
  return api;
}
