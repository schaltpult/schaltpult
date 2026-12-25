import type { BackgroundItemView } from "../wire/protocol.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { backgroundToolIds, projectBackgroundWork } from "./backgroundWork.js";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  isNormalizedUpdate,
  type NormalizedForegroundState,
  type NormalizedUpdate,
} from "../protocol/normalized.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import { createTimelineReducer } from "../timeline/reducer.js";
import { resolveUsage } from "../timeline/usage.js";
import type { SessionMetaOp, TimelineBudget, TimelineItem, TimelineOp, UsageInfo, UserItem } from "../timeline/types.js";
import { createPresentationScheduler, eventLoopPresentationPorts } from "../timeline/presentationScheduler.js";
import { createRequestTracker, type TrackOptions, type TrackedRequest } from "./requestTracker.js";
import { turnEvent } from "./turnState.js";
import { lifecycleEvent } from "../connection/lifecycle.js";
import type { RetirementReason } from "../host/ownedRetirement.js";
import type { ProgressSignal } from "../host/turnWatchdog.js";
import type { SubagentUpdateOps } from "../protocol/subagentWire.js";
import {
  adaptV2SessionMessage,
  adaptV2SessionMessageChunk,
  adaptV2SubagentUpdate,
} from "../protocol/v2/subagentWire.js";
import { createSubagentTree } from "../subagents/subagentTree.js";
import { createSessionOptionsState } from "./sessionOptionsCache.js";
import { agentProtocolFingerprint } from "../protocol/negotiate.js";
import { createPromptDelivery } from "./promptDelivery.js";
import { createSessionTitleSync } from "./sessionTitle.js";
import { createAgentAccount } from "./agentAccount.js";
import { createForkCursors, cursorUpdateOf, rewoundCursorOf, type CursorTimeline } from "./forkCursors.js";
import { canReplay } from "../protocol/peer.js";
import { errorMessage } from "../util/errorMessage.js";
import { createChatHealth } from "./chatHealth.js";
import { createChatInteractions } from "./chatInteractions.js";
import { createChatLifecycle } from "./chatLifecycle.js";
import type { ChildNode } from "../subagents/childNode.js";
import { type ChildRecord } from "../subagents/associations.js";
import {
  trackerKeyFor,
  type RequestOwnerScope,
} from "../subagents/interactions.js";
import type { SessionMessageChunkOps, SessionMessageOps } from "../protocol/subagentWire.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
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

import type { UpdateParams, ChatHooks, ChatAggregateArgs, ChatAggregate, ChatAggregateDeps, GenerationOwner, PendingV2Echo } from "./chatTypes.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import { chatDebug, chatLog, chatNow, createTurnLog } from "./chatDebug.js";
import { diagnosticLogLevel, type ChatDiagnosticKind } from "../subagents/diagnostic.js";
import { isAuthIntent as defaultIsAuthIntent, isAuthRequired as defaultIsAuthRequired } from "../util/errors.js";


/** V9: the early-update buffer is bounded by distinct message ids. */
const MAX_BUFFERED_ECHO_IDS = 32;
/** Shorter turns get no time: nobody waited. */
const MIN_TURN_MS = 1000;

/** The user-message id a normalized update reports, if it is a user message
 * upsert or chunk. v2 always carries one; v1 never reaches this path. */
function userMessageIdOf(update: unknown): string | undefined {
  if (!isNormalizedUpdate(update)) return undefined;
  if (update.kind !== "message" && update.kind !== "messageChunk") return undefined;
  return update.role === "user" ? update.messageId : undefined;
}

/** Narrow an already-parsed session/update payload to the adapter's
 * subagent ops (structural check on the typed ops shape — never a cast). */
function isSubagentUpdateOps(v: unknown): v is SubagentUpdateOps {
  return isPlainObject(v) && typeof v.childSessionId === "string" && isPlainObject(v.dirs);
}
/** Narrow parsed payloads to the two directed-message ops shapes. */
function isSessionMessageOps(v: unknown): v is SessionMessageOps {
  return isPlainObject(v) && typeof v.messageId === "string" && isPlainObject(v.senderSessionId);
}
function isSessionMessageChunkOps(v: unknown): v is SessionMessageChunkOps {
  return isPlainObject(v) && typeof v.messageId === "string" && isPlainObject(v.contentBlock);
}

/** Is this ACCEPTED wire frame meaningful owning-turn progress?
 * Agent message/thought chunks, tool calls/updates, tool output, plan entries and usage
 * changes count; duplicate no-op status/usage is suppressed by the watchdog's
 * (key,value) memory. Titles, options/commands, user chunks, stderr, traffic
 * and typing never reach here as progress. */
function classifyProgress(update: unknown): ProgressSignal | undefined {
  if (isNormalizedUpdate(update)) {
    switch (update.kind) {
      case "messageChunk":
        // User chunks are not progress on v1; keep that exclusion on v2.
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
        return { kind: "plan", key: update.plan.planId, value: canonicalValue(update.plan.entries) };
      case "usage":
        return { kind: "usage", key: "usage", value: canonicalValue({ used: update.used, size: update.size, cost: update.cost }) };
      default:
        return undefined;
    }
  }
  if (!isPlainObject(update)) return undefined;
  const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
  switch (kind) {
    case "agent_message_chunk":
    case "agent_thought_chunk":
      return { kind: "message", key: String(update.messageId ?? ""), value: JSON.stringify(update.content ?? null) };
    case "tool_call":
    case "tool_call_update":
      return {
        kind: "tool",
        key: String(update.toolCallId ?? ""),
        value: canonicalValue([update.status ?? null, update.content ?? null, update.rawOutput ?? null]),
      };
    case "plan":
      return { kind: "plan", key: "plan", value: JSON.stringify(update.entries ?? null) };
    case "usage_update":
      return { kind: "usage", key: "usage", value: JSON.stringify({ used: update.used, size: update.size, cost: update.cost ?? null }) };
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

/** JSON-RPC "Invalid params": how an agent rejects a cursor it no longer accepts. */
const INVALID_PARAMS = -32602;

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
  });
  const forkCursors = createForkCursors();
  const cursorTimeline = (): CursorTimeline => ({
    rows: reducer.rows(),
    rowOf: reducer.rowOfEntity,
    firstRowOf: reducer.firstRowOfEntity,
    lastRowOf: reducer.lastRowOfEntity,
  });
  /** The text of a user message row; v1 can stream one message as several rows. */
  function promptTextOf(row: UserItem): string {
    if (row.messageId === undefined) return row.text;
    return reducer.rows()
      .filter((item): item is UserItem => item.type === "user" && item.messageId === row.messageId)
      .map((item) => item.text)
      .join("");
  }
  /** Some connection of this chat supported fork: the offer is a fact from then on. */
  let forkSeen = false;
  let forkInFlight: GenerationOwner | undefined;
  /** This chat created its session, and no prompt has gone out in it yet. */
  let createdUnsent = false;
  /** The rewind request under way. Sends queue and the queue holds until it ends. */
  let rewindInFlight: { owner: GenerationOwner; rowId: string } | undefined;
  const rewinding = (): boolean => rewindInFlight !== undefined && owns(rewindInFlight.owner);
  /** The cursor of the last applied rewind: the update may follow the response. */
  let lastRewound: string | undefined;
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
    childrenChanged: () => syncBackground(),
    current: () => lc.current(),
    isOwned: (owner) => owns(owner),
    turnToken: () => turnToken,
    protocolVersionOf: (owner) => protocolVersionOf(owner),
    restoreInFlight: () => lc.restoreInFlight(),
    isReplaying: (sessionId) => replayingSessions.has(sessionId),
    noteReplaying: (sessionId) => { replayingSessions.add(sessionId); },
    isReplayCompleted: (sessionId) => replayCompletedSessions.has(sessionId),
    clearReplayWindows: () => { replayingSessions.clear(); replayCompletedSessions.clear(); },
    startRootStaging: (replace) => { rootStaging = { replace, seen: new Set(rootMessageIds), frames: [] }; },
    announcementValue,
    diagnostic: (owner, kind, text) => diagnostic(owner, kind, text),
    keyOfCard: (card) => interactions.keyOfCard(card),
    clearSettledRequestContext: (owner, card) => interactions.clearSettledRequestContext(owner, card),
    freezeCancelled: (owner, card) => interactions.freezeCancelled(owner, card),
    publishInteractions: (owner) => interactions.publishInteractions(owner),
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
  });
  const {
    keyOfCard,
    publishInteractions,
    clearSettledRequestContext,
    freezeCancelled,
    registerPending,
    dismissPending,
    completeElicitationOn,
    autoApprovePick,
    maybeAutoApprove,
  } = interactions;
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
    promptFailureSpec,
    publishInteractions,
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
  function forkSupported(owner: GenerationOwner | undefined): owner is GenerationOwner {
    // Without a replay the new chat could not show the copied history.
    return owner !== undefined && owns(owner) && owner.capabilities?.sessionFork === true && canReplay(owner.capabilities);
  }
  function forkOffered(): boolean | undefined {
    const supported = forkSupported(lc.current());
    if (supported) forkSeen = true;
    if (!forkSeen) return undefined;
    return supported && lc.lifecycle().phase === "ready" && lc.binding().state === "established" && lc.turn().phase === "idle";
  }
  function forkPoints(owner: GenerationOwner): ReturnType<typeof forkCursors.placements> {
    return forkCursors.placements(cursorTimeline(), { promptAfterNeighbour: protocolVersionOf(owner) === 1 });
  }
  /** The prompts the conversation can go back to (v2 only). Needs no replay: the chat stays open. */
  function rewindPoints(owner: GenerationOwner): ReturnType<typeof forkCursors.placements> {
    if (owner.connection?.peer.rewindSession === undefined) return new Map();
    const points = forkCursors.placements(cursorTimeline(), { promptAfterNeighbour: false, capability: "rewind" });
    for (const [rowId, point] of points) if (point.action !== "edit") points.delete(rowId);
    return points;
  }
  /** `session_rewound`: the history after the cursor is gone from the session. */
  function applyRewound(owner: GenerationOwner, cursorId: string): void {
    if (cursorId === lastRewound) return;
    lastRewound = cursorId;
    const timeline = cursorTimeline();
    const index = forkCursors.rewindIndex(timeline, cursorId);
    if (index === undefined) {
      forkCursors.rewound(timeline, cursorId, new Set());
      deps.log.warn(`[chat=${chatId}] chatAggregate: session_rewound names a position this chat does not hold`);
      emitRecord({ code: "session.rewound-unplaced", params: undefined });
      return;
    }
    const previous = index > 0 ? timeline.rows[index - 1]!.id : null;
    forkCursors.rewound(timeline, cursorId, new Set(timeline.rows.slice(index).map((row) => row.id)));
    const ops = reducer.rewindTo(index);
    const removed = new Set(ops.flatMap((op) => op.kind === "remove" ? [op.id] : []));
    for (const op of ops) emitOp(op);
    // Settled cards of the removed history go with it; an open one still needs its answer.
    const stays = (card: { afterItemId?: string | null }): boolean =>
      typeof card.afterItemId !== "string" || !removed.has(card.afterItemId);
    const cards = owner.interactions.length + owner.answered.length + owner.answeredElicitations.length;
    owner.answered = owner.answered.filter(stays);
    owner.answeredElicitations = owner.answeredElicitations.filter(stays);
    for (const card of owner.interactions) if (!stays(card)) card.afterItemId = previous;
    if (cards > 0) publishInteractions(owner);
    clearRecordMessages();
    syncForkActions();
    syncBackground();
  }
  /** Bring every message row's fork and rewind actions in line with the cursors. A replay is
   * placed once, when its session is established. */
  function syncForkActions(replayDone = false): void {
    const owner = lc.current();
    const liveOwner = owner !== undefined
      && owns(owner)
      && owner.connection !== undefined
      && owner.sessionId !== undefined
      && lc.binding().state === "established"
      ? owner
      : undefined;
    if (liveOwner !== undefined && !replayDone && lc.restoreInFlight()) return;
    const points = liveOwner !== undefined && forkSupported(liveOwner) ? forkPoints(liveOwner) : undefined;
    const rewinds = liveOwner !== undefined ? rewindPoints(liveOwner) : undefined;
    for (const row of reducer.rows()) {
      if (row.type !== "user" && row.type !== "agent") continue;
      const op = reducer.setRowActions(row.id, {
        forkAction: points?.get(row.id)?.action,
        rewind: liveOwner !== undefined && rewinding() && rewindInFlight?.rowId === row.id
          ? "running"
          : rewinds?.has(row.id) ? "offered" : undefined,
      });
      if (op !== null) emitOp(op);
    }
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
  function raiseAgentNotice(notice: unknown, childId?: string): void {
    const port = deps.messages;
    if (port === undefined || !isPlainObject(notice) || typeof notice.title !== "string") return;
    const title = redactAgentText(notice.title.trim());
    if (title === "") return;
    const description = typeof notice.description === "string" && notice.description.trim() !== ""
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
    if (effects.turnCancelled) emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("turn.cancelled") });
    // Distinct end-of-turn notices for non-end_turn stop
    // reasons; cancelled keeps its existing notice above, end_turn none.
    if (settles) {
      const stopRecord = stopReasonRecord(stopReason);
      if (stopRecord !== undefined) emitRecord(stopRecord);
    }
    if (state.phase === "idle") {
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
  function trackAgentRequest<R>(owner: GenerationOwner, requestId: string | number, options: TrackOptions<R>, scope?: RequestOwnerScope): TrackedRequest<R> {
    const key = trackerKeyFor(requestId, scope);
    const childScoped = scope?.childId !== undefined;
    if (!owns(owner)) {
      // A separate registration cannot collide with even a duplicate retired ID.
      const retired = createRequestTracker<R>(deps.log);
      const request = retired.track(key, { responder: options.responder, cancelledResult: options.cancelledResult });
      retired.teardown();
      return request;
    }
    const existing = owner.tracker.get(key);
    if (existing) return existing as TrackedRequest<R>;
    // A permission this receipt is about to auto-approve never needs
    // an answer, so hold the waiting state until the auto-approval attempt has
    // run (below); otherwise the renderer briefly claims a question that was
    // already answered.
    const pendingCard = childScoped
      ? undefined
      : (owner.interactions.find(
          (c) => c.kind === "permission" && keyOfCard(c) === key,
        ) as Extract<PendingInteraction, { kind: "permission" }> | undefined);
    const autoPick = pendingCard !== undefined ? autoApprovePick(pendingCard) : undefined;
    // Child work is independent of the root prompt turn —
    // a child-scoped request never transitions the root turn state.
    let pendingPublished = false;
    let pendingTurnToken: number | undefined;
    if (!childScoped && autoPick === undefined) {
      pendingPublished = applyTurn(owner, { type: "requestPending" });
      if (pendingPublished) pendingTurnToken = turnToken;
    }
    if (!owns(owner)) return trackAgentRequest(owner, requestId, options, scope);
    const request = owner.tracker.track(key, {
      ...options,
      // A child-scoped request opts out of the root
      // turn's cancelPending sweep — an ancestor cancel never settles or
      // dismisses a descendant's requests.
      turnScoped: !childScoped,
      onDismiss: () => { if (owns(owner)) options.onDismiss?.(requestId); },
      onSettled: () => {
        if (!owns(owner)) return;
        if (pendingPublished && pendingTurnToken === turnToken) applyTurn(owner, { type: "requestResolved" });
        if (owns(owner)) options.onSettled?.();
      },
    }) as TrackedRequest<R>;
    // A reachability cancellation that arrived between card
     // registration and tracker registration settles the request now.
    if (owns(owner) && owner.cancelRequested.delete(key)) {
      const card = owner.interactions.find((c) => keyOfCard(c) === key);
      if (owner.tracker.resolve(key, { kind: "cancelled" })) {
        if (card) {
          owner.interactions = owner.interactions.filter((c) => c.interactionId !== card.interactionId);
          clearSettledRequestContext(owner, card);
          freezeCancelled(owner, card);
        }
        if (owns(owner)) publishInteractions(owner);
      }
      return request;
    }
    if (!owns(owner)) owner.tracker.teardown();
    else if (!childScoped && lc.turn().phase === "cancelRequested") owner.tracker.cancelPending();
    else {
      const card = owner.interactions.find(
        (c) => c.kind === "permission" && keyOfCard(c) === key,
      ) as Extract<PendingInteraction, { kind: "permission" }> | undefined;
      if (card) maybeAutoApprove(owner, card);
      // Publication is deferred only when an allow-all pick was
      // expected; if the card survived the attempt, publish it now.
      if (autoPick !== undefined && owns(owner) &&
          (card === undefined || owner.interactions.includes(card))) {
        pendingPublished = applyTurn(owner, { type: "requestPending" });
        if (pendingPublished) pendingTurnToken = turnToken;
      }
    }
    return request;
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
      if (owns(owner)) emitRecord(failure);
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
  function applyUpdate(owner: GenerationOwner, update: unknown): boolean {
    if (!owns(owner) || lc.lifecycle().phase === "crashed") return false;
    const cursor = cursorUpdateOf(update);
    if (cursor !== undefined) {
      // A position in the history, never a row of its own.
      if (cursor.cursorId === lastRewound) lastRewound = undefined;
      forkCursors.apply(cursor);
      syncForkActions();
      return false;
    }
    const rewound = rewoundCursorOf(update);
    if (rewound !== undefined) {
      applyRewound(owner, rewound);
      return false;
    }
    if (isNormalizedUpdate(update)) {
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
      // Foreground state and replay boundaries are protocol signals, not
      // timeline rows; they are applied before (and independent of) the
      // reducer's envelope.
      if (update.kind === "foregroundState") {
        applyForegroundState(owner, update);
        return true;
      }
      if (update.kind === "replayComplete") {
        // V7: replay boundaries are per session (SDK header: "a parent's
        // replay_complete says nothing about its children"); close only the
        // root's window. Children close theirs in routeUpdate.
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
      if (update.kind === "options") return sessionOptionsCache.applyV2OptionsUpdate(update);
      if (update.kind === "notice") {
        // A live event, not history: replayed notices are not raised again. Never a row.
        const replayed = lc.restoreInFlight() || (owner.sessionId !== undefined && replayingSessions.has(owner.sessionId));
        if (!replayed) raiseAgentNotice(update.notice);
        return false;
      }
    }
    const envelope = reducer.apply(update);
    if (envelope === null && !reducer.lastApplyDeferred()) return false;
    // Accepted progress observation — before any presentation
    // coalescing, guarded by the owning generation and turn token.
    const signal = classifyProgress(update);
    if (signal !== undefined) {
      watchdog?.progress({ generation: owner.identity.generation, turnToken }, signal);
    }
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
    if (!isNormalizedUpdate(update) || update.kind !== "terminalChunk") syncBackground();
    return true;
  }
  function handleUpdate(owner: GenerationOwner, params: unknown): void {
    if (!owns(owner) || lc.lifecycle().phase === "crashed") return;
    const p = isPlainObject(params) ? params as UpdateParams : { update: params };
    if (owner.sessionId === undefined) { owner.pendingUpdates.push(p); return; }
    routeUpdate(owner, p);
  }
  function drainPending(owner: GenerationOwner): void {
    const buffered = owner.pendingUpdates; owner.pendingUpdates = [];
    for (const p of buffered) {
      if (!owns(owner)) return;
      routeUpdate(owner, p);
    }
  }
  /** Root match first (unchanged root behavior), then the
   * generation router; a subagent_update is an association event on the
   * enclosing session, not ordinary content. Root spawn/auth/prompt/queue
   * ownership is untouched — children are restricted session nodes. */
  function routeUpdate(owner: GenerationOwner, p: UpdateParams): void {
    if (isSubagentUpdateOps(p.update)) {
      subagents.handleSubagentAnnouncement(owner, p.sessionId, p.update);
      return;
    }
    if (isSessionMessageOps(p.update) || isSessionMessageChunkOps(p.update)) {
      handleDirectedMessage(owner, p.sessionId, p.update);
      return;
    }
    // V7: the v2 mirror/normalizer keeps these two draft members raw; adapt
    // them into the same internal ops the v1 parser produces before routing.
    if (isNormalizedUpdate(p.update)) {
      if (p.update.kind === "subagent") {
        const ops = adaptV2SubagentUpdate(p.update.update);
        if (ops === undefined) {
          diagnostic(owner, "malformed-association", "malformed v2 subagent_update was dropped");
          subagents.bumpDiagnostic("malformed-association", "malformed v2 subagent_update was dropped");
          return;
        }
        subagents.handleSubagentAnnouncement(owner, p.sessionId, ops);
        return;
      }
      if (p.update.kind === "sessionMessage") {
        const upsert = adaptV2SessionMessage(p.update.update);
        const chunk = upsert === undefined ? adaptV2SessionMessageChunk(p.update.update) : undefined;
        if (upsert === undefined && chunk === undefined) {
          subagents.bumpDiagnostic("protocol-error", "malformed v2 session message was dropped");
          return;
        }
        handleDirectedMessage(owner, p.sessionId, upsert ?? chunk!);
        return;
      }
    }
    if (p.sessionId === owner.sessionId) {
      turnLog.observe(owner.identity, owner.sessionId!, false, p.update);
      if (applyUpdate(owner, p.update)) trackRootFrame(p.update, () => { applyUpdate(owner, p.update); });
      return;
    }
    if (typeof p.sessionId !== "string") return;
    const target = owner.router.resolve(p.sessionId);
    if (target.kind === "child") {
      const update = p.update;
      turnLog.observe(owner.identity, p.sessionId, true, update);
      if (isNormalizedUpdate(update)) {
        // V7: a child's work state comes from its own v2 `state_update`; the
        // replay boundary is per session, so the parent's says nothing here.
        if (update.kind === "foregroundState") {
          const before = target.node.lastWorkState();
          if (subagents.applyChildForegroundState(owner, target.node, update)) {
            // A child's failed turn is a record in that child's transcript and a bar entry
            // labelled with the subagent; it never fails the parent (proposal 4a rule 6).
            const repeated = before?.kind === "idle" && before.stopReason === "error";
            if (update.state === "idle" && update.stopReason === "error" && !repeated) {
              emitRecord(agentFailureRecord(update.error, {
                channel: "stop-reason",
                operation: "prompt",
                agentName: agentLabel(),
                protocol: protocolVersionOf(owner),
              }), target.node);
            }
            subagents.scheduleChildChange(target.node.childId);
          }
          return;
        }
        if (update.kind === "notice") {
          if (!replayingSessions.has(target.node.childSessionId) && !lc.restoreInFlight()) {
            raiseAgentNotice(update.notice, target.node.childId);
          }
          return;
        }
        if (update.kind === "replayComplete") {
          if (replayingSessions.delete(target.node.childSessionId)) {
            replayCompletedSessions.add(target.node.childSessionId);
            deps.log.debug(`[chat=${chatId}] chatAggregate: child replay_complete ended its restore window`);
          }
          return;
        }
      }
      const accepted = target.node.apply(update);
      if (accepted) {
        // Only an ACCEPTED child frame is progress for the
        // shared root-turn budget — duplicates and rejected frames reset nothing.
        // Accepted, classified child frames count as root progress; unclassified
        // traffic, diagnostics and unannounced sessions are excluded.
        const signal = classifyProgress(update);
        if (signal !== undefined) {
          watchdog?.progress(
            { generation: owner.identity.generation, turnToken },
            scoped(target.node.childId, signal),
          );
        }
        subagents.trackChildFrame(target.node, messageIdOf(update), (n) => { n.apply(update); });
      }
      subagents.scheduleChildChange(target.node.childId);
      return;
    }
    // Unannounced child traffic is a structured diagnostic — never
    // attached to the root timeline and never silently misrouted.
    diagnostic(owner, "unannounced-session-update", "session/update for a session that is neither the root nor an announced child");
    subagents.bumpDiagnostic("unannounced-traffic", "session/update for a session that is neither the root nor an announced child");
  }
  /** A directed message belongs to its enclosing session's transcript
   * — root store or the child node's own; unannounced enclosings are
   * diagnosed (a diagnostics record), never attached to the root timeline. */
  function handleDirectedMessage(
    owner: GenerationOwner,
    enclosing: unknown,
    update: SessionMessageOps | SessionMessageChunkOps,
  ): void {
    if (!owns(owner) || typeof enclosing !== "string") {
      subagents.bumpDiagnostic("unannounced-traffic", "directed message without a resolvable enclosing session");
      return;
    }
    if (enclosing === owner.sessionId) {
      const applyRoot = (): boolean =>
        isSessionMessageChunkOps(update)
          ? subagents.rootDirected.applyChunk(update, owner.sessionId!)
          : subagents.rootDirected.applyUpsert(update, owner.sessionId!);
      trackRootFrame(update, applyRoot);
      if (applyRoot()) {
        // An ACCEPTED root directed message is progress for the
        // owning turn; an identical upsert changes no field and buys nothing.
        // The `dm:` namespace keeps its wire id independent of the root
        // transcript's agent chunk ids.
        watchdog?.progress(
          { generation: owner.identity.generation, turnToken },
          { kind: "message", key: "dm:" + update.messageId },
        );
      }
      return;
    }
    const target = owner.router.resolve(enclosing);
    if (target.kind !== "child") {
      diagnostic(owner, "unannounced-directed-message", "directed message for a session that is neither the root nor an announced child");
      subagents.bumpDiagnostic("unannounced-traffic", "directed message for a session that is neither the root nor an announced child");
      return;
    }
    // Buffer child-directed messages for the staging
    // window's live/replay distinction, mirroring session/update frames.
    const chunk = isSessionMessageChunkOps(update);
    const applyChild = (n: ChildNode): boolean =>
      chunk ? n.applySessionMessageChunk(update) : n.applySessionMessage(update);
    subagents.trackChildFrame(target.node, messageIdOf(update), applyChild);
    if (applyChild(target.node)) {
      // An accepted child directed message is progress for the SAME
      // root-turn budget; the host childId prefix keeps wire ids per transcript.
      watchdog?.progress(
        { generation: owner.identity.generation, turnToken },
        scoped(target.node.childId, { kind: "message", key: "dm:" + update.messageId }),
      );
    }
    subagents.scheduleChildChange(target.node.childId);
  }
  /** V7: replay boundaries are per session (SDK header: "a parent's
   * replay_complete says nothing about its children"). A session in this set
   * is still delivering replayed history; its child state and capabilities
   * are historical until its own replay_complete. The completed set stops a
   * later parent-stream announcement from reopening a closed window. */
  const replayingSessions = new Set<string>();
  const replayCompletedSessions = new Set<string>();
  // Failed loads cannot distinguish replay from continuations of retained IDs;
  // the approved waiver permits discarding those frames and ID-less frames.
  const rootMessageIds = new Set<string>();
  let rootStaging: { replace: boolean; seen: Set<string>; frames: { id?: string; replay(): void }[] } | undefined;
  const messageIdOf = (update: unknown): string | undefined => {
    if (typeof update !== "object" || update === null) return undefined;
    if (isNormalizedUpdate(update)) {
      return update.kind === "message" || update.kind === "messageChunk"
        ? update.messageId
        : undefined;
    }
    if (!isSessionMessageOps(update) && !isSessionMessageChunkOps(update)) {
      const kind = fieldsOf(update).sessionUpdate;
      if (kind !== "agent_message_chunk" && kind !== "agent_thought_chunk" && kind !== "user_message_chunk") return undefined;
    }
    const id = fieldsOf(update).messageId;
    return typeof id === "string" ? id : undefined;
  };
  function trackRootFrame(update: unknown, replay: () => void): void {
    const id = messageIdOf(update);
    if (rootStaging !== undefined) rootStaging.frames.push({ id, replay });
    if (id !== undefined) rootMessageIds.add(id);
  }
  function rollbackRootStaging(pre: TimelineItem[], replayFresh = true): void {
    const staging = rootStaging;
    rootStaging = undefined;
    forkCursors.rollbackReplay();
    if (staging !== undefined && !staging.replace) return;
    reducer.restore(pre);
    subagents.rootDirected.restore(pre);
    if (staging === undefined) return;
    rootMessageIds.clear();
    for (const id of staging.seen) rootMessageIds.add(id);
    if (!replayFresh) return;
    for (const frame of staging.frames) {
      if (staging.replace && (frame.id === undefined || staging.seen.has(frame.id))) continue;
      if (frame.id !== undefined) rootMessageIds.add(frame.id);
      frame.replay();
    }
  }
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
    rootMessageIds,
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
    rollbackRootStaging,
    routeAuthError,
    endRootStaging: () => { rootStaging = undefined; },
    sessionMeta: () => ({ title: sessionTitle, usage: latestUsage, updatedAt: sessionUpdatedAt }),
    restoreSessionMeta: (meta) => {
      sessionTitle = meta.title;
      latestUsage = meta.usage;
      sessionUpdatedAt = meta.updatedAt;
    },
    onSessionEstablished: () => {
      forkCursors.commitReplay();
      syncForkActions(true);
      titleSync.flush();
    },
    syncForkActions: () => syncForkActions(),
    beginCursorReplay: () => forkCursors.beginReplay(),
    forkOffered,
    account: () => account.view(),
    onConnected: (owner) => account.connected(owner),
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
      trackAgentRequest: (id, options, scope) => trackAgentRequest(owner, id, options, scope),
      registerInteraction: (input) => registerPending(owner, input),
      dismissInteraction: (id, scope) => dismissPending(owner, id, scope),
      completeElicitation: (id) => completeElicitationOn(owner, id),
      authStatusUpdated: (status) => account.updated(owner, status),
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
        deps.log.error(`chatAggregate: item cancel failed: ${String(error)}`);
        return { ok: false, reason: "the agent did not accept the stop request" };
      }
      return { ok: true };
    },
    forkOffered,
    async forkSession(rowId) {
      const owner = lc.current();
      if (!forkSupported(owner) || owner.connection === undefined || owner.sessionId === undefined || lc.binding().state !== "established") {
        return { ok: false, reason: "this chat has no live session that can be forked" };
      }
      if (forkInFlight !== undefined && owns(forkInFlight)) return { ok: false, reason: "a fork of this chat is already being created" };
      // The offer is re-read here; the click is never the authority.
      const point = rowId === undefined ? undefined : forkPoints(owner).get(rowId);
      if (rowId !== undefined && point === undefined) {
        return { ok: false, reason: "the agent no longer offers a fork at this message" };
      }
      if (rowId === undefined && forkOffered() !== true) return { ok: false, reason: "the agent is still working" };
      const cursorId = point?.cursorId ?? (rowId === undefined ? forkCursors.endCursor(cursorTimeline()) : undefined);
      const row = point?.action === "edit" ? reducer.rows().find((item) => item.id === rowId) : undefined;
      const promptText = row?.type === "user" ? promptTextOf(row) : undefined;
      const { peer } = owner.connection;
      forkInFlight = owner;
      try {
        const sessionId = await peer.forkSession({
          sessionId: owner.sessionId,
          cwd,
          ...(cursorId !== undefined ? { cursorId } : {}),
          signal: owner.cancellation.signal,
        });
        // The fork is active on this connection, but its chat gets a process of its own.
        if (owner.capabilities?.sessionClose === true && owns(owner)) {
          try {
            await peer.closeSession(sessionId);
          } catch (error) {
            deps.log.warn(`[chat=${chatId}] chatAggregate: closing the forked session on its source connection failed: ${redactAgentText(errorMessage(error))}`);
          }
        }
        return { ok: true, sessionId, ...(promptText !== undefined ? { promptText } : {}) };
      } catch (error) {
        const reason = redactAgentText(errorMessage(error));
        deps.log.warn(`[chat=${chatId}] chatAggregate: session/fork failed: ${reason}`);
        if (cursorId !== undefined && owns(owner) && (error as { code?: unknown } | null)?.code === INVALID_PARAMS) {
          forkCursors.drop(cursorId);
          syncForkActions();
        }
        return { ok: false, reason };
      } finally {
        if (forkInFlight === owner) forkInFlight = undefined;
      }
    },
    async rewindSession(rowId) {
      const owner = lc.current();
      if (owner === undefined || !owns(owner) || owner.connection === undefined || owner.sessionId === undefined || lc.binding().state !== "established") {
        return { ok: false, reason: "this chat has no live session" };
      }
      if (rewinding()) return { ok: false, reason: "this chat is already going back to an earlier message" };
      if (forkInFlight !== undefined && owns(forkInFlight)) {
        return { ok: false, reason: "a fork of this chat is already being created" };
      }
      if (lc.restoreInFlight()) return { ok: false, reason: "the conversation is still loading" };
      if (owner.operation !== undefined && lc.turn().phase === "idle") {
        return { ok: false, reason: "another operation is in progress" };
      }
      // The offer is re-read here; the click is never the authority.
      const { peer } = owner.connection;
      const cursorId = rewindPoints(owner).get(rowId)?.cursorId;
      const row = reducer.rows().find((item) => item.id === rowId);
      if (cursorId === undefined || row?.type !== "user" || peer.rewindSession === undefined) {
        return { ok: false, reason: "the agent no longer offers this" };
      }
      const promptText = promptTextOf(row);
      const inFlight = { owner, rowId };
      rewindInFlight = inFlight;
      try {
        // The agent cancels running work itself; stopping it here as well answers open
        // questions and pauses the queue, so no waiting prompt runs on the shorter chat.
        const { phase } = lc.turn();
        if (phase === "running" || phase === "waiting") applyTurn(owner, { type: "stopRequested" });
        else promptDelivery.pauseQueueOnStop(owner);
        syncForkActions();
        lc.publishState();
        await peer.rewindSession({ sessionId: owner.sessionId, cursorId, signal: owner.cancellation.signal });
        // An agent that answered without the update still removed the history.
        if (owns(owner) && forkCursors.has(cursorId)) applyRewound(owner, cursorId);
        return { ok: true, promptText };
      } catch (error) {
        const reason = redactAgentText(errorMessage(error));
        deps.log.warn(`[chat=${chatId}] chatAggregate: session/rewind failed: ${reason}`);
        if ((error as { code?: unknown } | null)?.code === INVALID_PARAMS) forkCursors.drop(cursorId, "rewind");
        return { ok: false, reason };
      } finally {
        if (rewindInFlight === inFlight) rewindInFlight = undefined;
        if (owns(owner)) {
          syncForkActions();
          lc.publishState();
          promptDelivery.scheduleQueueDrain(owner);
        }
      }
    },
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
      return completeElicitationOn(owner, elicitationId);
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
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(activity !== undefined ? { lastActivityAt: activity } : {}),
      };
    },
    firstPromptPending: () => createdUnsent || api.state().sessionId === undefined,
    enqueuePrompt(text, attachments, actionId, idempotencyKey) {
      return promptDelivery.enqueuePrompt(text, attachments, actionId, idempotencyKey);
    },
    enqueueNextPrompt(text, attachments, options) {
      return promptDelivery.enqueueNextPrompt(text, attachments, options);
    },
    removeQueued(id) {
      return promptDelivery.removeQueued(id);
    },
    clearQueued(includeNext) {
      promptDelivery.clearQueued(includeNext === true);
    },
    schedulePrompt: (text, attachments, sendAt, actionId, idempotencyKey) =>
      promptDelivery.schedulePrompt(text, attachments, sendAt, actionId, idempotencyKey),
    updateScheduled: (id, change) => promptDelivery.updateScheduled(id, change),
    sendScheduled: (id) => promptDelivery.sendScheduled(id),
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
