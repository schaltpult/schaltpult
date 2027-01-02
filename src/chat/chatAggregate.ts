import type { BackgroundItemView } from "../wire/protocol.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { projectBackgroundWork } from "./backgroundWork.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import { createTimelineReducer } from "../timeline/reducer.js";
import type { SessionMetaOp, TimelineBudget, TimelineItem, TimelineOp, UsageInfo } from "../timeline/types.js";
import { createPresentationScheduler, eventLoopPresentationPorts } from "../timeline/presentationScheduler.js";
import { turnEvent } from "./turnState.js";
import { lifecycleEvent } from "../connection/lifecycle.js";
import type { RetirementReason } from "../host/ownedRetirement.js";
import { createSubagentTree } from "../subagents/subagentTree.js";
import { createSessionOptionsState } from "./sessionOptionsCache.js";
import { agentProtocolFingerprint } from "../protocol/negotiate.js";
import { createPromptDelivery } from "./promptDelivery.js";
import { createSessionTitleSync } from "./sessionTitle.js";
import { createAgentAccount } from "./agentAccount.js";
import { createAgentQuota } from "./agentQuota.js";
import { createForkRewind } from "./forkRewind.js";
import { errorMessage } from "../util/errorMessage.js";
import { createChatHealth } from "./chatHealth.js";
import { createChatInteractions } from "./chatInteractions.js";
import { createChatLifecycle } from "./chatLifecycle.js";
import { messageText } from "../messages/catalog.js";
import { stopReasonRecord } from "./agentMessages.js";
import { SEND_GATE_RULES, sendBlockReason } from "./sendGate.js";
import { boundOwner, connectedOwner } from "./ownerFacts.js";
import { chatStateProjection } from "./chatState.js";

import type { ChatHooks, ChatAggregateArgs, ChatAggregate, ChatAggregateDeps, GenerationOwner } from "./chatTypes.js";
import { createReplayLog } from "../timeline/replayLog.js";
import { chatDebug, chatLog, chatNow, createTurnLog } from "./chatDebug.js";
import { diagnosticLogLevel, type ChatDiagnosticKind } from "../subagents/diagnostic.js";
import { isAuthIntent as defaultIsAuthIntent, isAuthRequired as defaultIsAuthRequired } from "../util/errors.js";
import { createChatRecords } from "./chatRecords.js";
import { announcementValue, createChatUpdates, type ChatUpdates } from "./chatUpdates.js";

/** Shorter turns get no time: nobody waited. */
const MIN_TURN_MS = 1000;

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
    onRowsRemoved: (removed, previous) => {
      const owner = lc.current();
      if (owner !== undefined) reanchorRows(owner, removed, previous, "keep");
    },
  });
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
  /** The background rows as last published, to publish again only on a visible change. */
  let publishedBackground = "[]";
  // V7: replay boundaries are per session (SDK header: "a parent's
  // replay_complete says nothing about its children"). A session in this set
  // is still delivering replayed history; its child state and capabilities
  // are historical until its own replay_complete. The completed set stops a
  // later parent-stream announcement from reopening a closed window.
  const replayingSessions = new Set<string>();
  const replayCompletedSessions = new Set<string>();
  const rootReplay = createReplayLog();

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
  function nextRowId(prefix: string): string {
    return `${prefix}-${++seq}`;
  }
  /** The agent's name in headlines ("Claude Code reported an error."). */
  function agentLabel(): string {
    return lc.agentDefinition().displayName ?? deps.agentName ?? "The agent";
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
    // Noted also when the turn already waits: the report says the agent does too.
    const left = event.type === "foregroundState"
      ? interactions.abandoned(owner, (requests) => requests.state(undefined, event.state))
      : [];
    if (!effects.accepted) return false;
    if (wasIdle && state.phase !== "idle") interactions.abandoned(owner, (requests) => requests.turn(true));
    // v1 has no background work of its own: what the turn asked ends with it.
    // On v2 this is a prompt that was refused, which says nothing about requests.
    if (event.type === "promptResponse") {
      const asked = interactions.abandoned(owner, (requests) => requests.turn(false));
      if (protocolVersionOf(owner) !== 2) left.push(...asked);
    }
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
    for (const card of left) {
      if (!owns(owner)) return false;
      chatDebug(deps, owner.identity, `the agent ended its turn without withdrawing a request (interactionId=${card.interactionId})`);
      interactions.cancelCard(owner, card);
    }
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

  // 4A: the record and bar-message cluster lives in src/chat/chatRecords.ts.
  const records = createChatRecords({
    chatId,
    deps,
    agentLabel,
    redactAgentText,
    nextRowId,
    emitHostRow,
    turnToken: () => turnToken,
  });
  const { emitRecord, raiseAgentNotice, promptFailureSpec, clearRecordMessages } = records;

  const owns = (owner: GenerationOwner): boolean => lc.owns(owner);
  const protocolVersionOf = (owner: GenerationOwner): ProtocolVersion | undefined =>
    owner.connection?.peer.protocolVersion;
  /** The one reanchor route: cards and subagent positions follow removed rows. */
  function reanchorRows(owner: GenerationOwner, removed: ReadonlySet<string>, previous: string | null, settled: "keep" | "drop"): void {
    interactions.reanchor(owner, removed, previous, settled);
    subagents.reanchor(removed, previous);
  }

  // Fork and rewind: the cursors the agent offers and the two requests.
  const forkRewind = createForkRewind({
    chatId,
    cwd,
    deps,
    reducer,
    owns: (owner) => owns(owner),
    isDisposed: () => lc.isDisposed(),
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
    unplaced: (owner) => {
      // A full replay shows what is left; guessing which rows went is not allowed.
      void (rewinding() ? Promise.resolve(false) : lc.replaySession(owner)).then((replayed) => {
        if (!replayed && owns(owner)) emitRecord({ code: "session.rewound-unplaced", params: undefined });
      });
    },
    childrenCut: (owner, index) => subagents.rewindTo(owner, index),
    historyCut: (owner, removed, previous) => {
      // Settled cards of the removed history go with it; an open one still needs its answer.
      reanchorRows(owner, removed, previous, "drop");
      clearRecordMessages();
    },
    afterRewind: () => syncBackground(),
  });
  const { rewinding, forkOffered, syncForkActions } = forkRewind;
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
    abandonedBy: (owner, childId, state) => interactions.abandoned(owner, (requests) => requests.state(childId, state)),
    reducer,
    emitOp: (op) => emitOp(op),
  });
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
    isDisposed: () => lc.isDisposed(),
    protocolVersionOf,
    current: () => lc.current(),
    spawnedFingerprint: () => agentProtocolFingerprint(lc.agentDefinition()),
  });
  // The update-ingress cluster lives in src/chat/chatUpdates.ts; promptDelivery
  // is constructed before it, so the ingress functions reach it late-bound.
  let updates!: ChatUpdates;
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
    drainPending: (owner) => updates.drainPending(owner),
    observeActivity,
    applyTurn,
    emitOp,
    emitHostRow,
    nextRowId,
    emitRecord: (record) => emitRecord(record),
    limitName: (limit) => quota.nameOf(limit),
    promptFailureSpec,
    reanchor: (owner, removed, previous, settled) => reanchorRows(owner, removed, previous, settled),
    settleV2Insertion: (owner, echo, messageId) => updates.settleV2Insertion(owner, echo, messageId),
    applyUpdate: (owner, update) => updates.applyUpdate(owner, update),
    routeAuthError,
    routePromptAuthError,
    notifyStateChange: () => lc.publishState(),
    noteV2Insertion: (owner) => updates.noteV2Insertion(owner),
  });
  updates = createChatUpdates({
    chatId,
    deps,
    reducer,
    subagents,
    forkRewind: { applyCursor: forkRewind.applyCursor, applyRewound: forkRewind.applyRewound },
    sessionOptionsCache,
    promptDelivery,
    watchdog,
    turnLog,
    replayingSessions,
    replayCompletedSessions,
    rootReplay,
    owns: (owner) => owns(owner),
    turnToken: () => turnToken,
    protocolVersionOf: (owner) => protocolVersionOf(owner),
    phase: () => lc.turn().phase,
    emitOp: (op) => emitOp(op),
    emitHostRow: (item) => emitHostRow(item),
    nextRowId: (prefix) => nextRowId(prefix),
    observeActivity,
    applyTurn: (owner, event, outcome) => applyTurn(owner, event, outcome),
    sendCancel,
    syncForkActions,
    syncBackground,
    emitRecord: (record, child) => emitRecord(record, child),
    raiseAgentNotice,
    agentLabel,
    diagnostic: (owner, kind, text) => diagnostic(owner, kind, text),
    lifecycle: () => lc.lifecycle(),
    restoreInFlight: () => lc.restoreInFlight(),
    endRestoreInFlight: () => lc.endRestoreInFlight(),
    noteBackground: (list) => lc.noteBackground(list),
    publishState: () => lc.publishState(),
    latestUsage: () => latestUsage,
    setLatestUsage: (usage) => { latestUsage = usage; },
    setSessionTitle: (title) => { sessionTitle = title; },
    setSessionUpdatedAt: (updatedAt) => { sessionUpdatedAt = updatedAt; },
  });

  function busyForSend(): boolean {
    // A chat still connecting (first start or reconnect) queues: the drain
    // holds until ready and establish() arms it, so nothing is refused.
    const owner = lc.current();
    const gate = sendBlockReason({
      owner,
      owns: owner !== undefined && owns(owner),
      state: lc.lifecycle().phase,
      binding: lc.binding(),
      turn: lc.turn().phase,
      operation: owner?.operation,
      rewinding: rewinding(),
      disposed: lc.isDisposed(),
    }, SEND_GATE_RULES.busy);
    return gate !== undefined || promptDelivery.waitingCount() > 0;
  }
  /** Live connection AND negotiated protocol v2 AND busy for send. */
  function liveSendNowOffered(): boolean {
    const owner = lc.current();
    if (!connectedOwner({ owns: lc.owns, isDisposed: lc.isDisposed }, owner)) return false;
    if (lc.lifecycle().phase !== "ready") return false;
    return owner.connection.peer.protocolVersion === 2 && busyForSend();
  }
  function liveSendNowDefault(): boolean {
    return deps.sendNowDefault?.() === true;
  }
  // Late-bound access to the modules created after the lifecycle (they read the
  // lifecycle's own accessors, so they cannot exist before it).
  const late = () => ({ titleSync, account, quota });
  // N-6: the connection lifecycle (generation owner, lifecycle/turn/binding state
  // and its publication, establishment, restoration, retirement, teardown) lives
  // in src/chat/chatLifecycle.ts. Everything else it needs from the aggregate is
  // a ctx entry; the aggregate reads the lifecycle state through its accessors.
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
    drainPending: (owner) => updates.drainPending(owner),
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
      const { titleSync, quota } = late();
      titleSync.flush();
      quota.refresh(lc.current());
      quota.warnIfClose();
    },
    syncForkActions,
    forkOffered,
    account: () => late().account.view(),
    quota: () => late().quota.view(),
    onConnected: (owner) => {
      const { account, quota } = late();
      account.connected(owner);
      quota.refresh(owner);
    },
    backgroundItems: () => {
      const items = backgroundItems();
      publishedBackground = JSON.stringify(items);
      return items;
    },
    onDispose: () => late().titleSync.dispose(),
    sendNowOffered: liveSendNowOffered,
    sendNowDefault: liveSendNowDefault,
  });
  const titleSync = createSessionTitleSync({
    deps,
    owns,
    isDisposed: () => lc.isDisposed(),
    lifecycle: () => lc.lifecycle(),
    binding: () => lc.binding(),
    current: () => lc.current(),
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
      onUpdate: (params) => updates.handleUpdate(owner, params),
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
      if (!boundOwner({ owns, isDisposed: lc.isDisposed }, owner)) {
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
        ...chatStateProjection({
          lifecycle: lc.lifecycle(),
          turn: lc.turn(),
          binding: lc.binding(),
          turnIdentity: lc.liveTurnIdentity(),
          background: backgroundItems(),
          sendNowOffered: liveSendNowOffered(),
          sendNowDefault: liveSendNowDefault(),
          forkOffered: offered,
          account: accountView,
          quota: limits,
        }),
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
