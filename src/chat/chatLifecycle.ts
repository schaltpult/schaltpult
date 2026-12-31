// N-6: the connection lifecycle out of createChatAggregate. One factory owns the
// generation owner (`reserve`, `current`, `generation`), the published
// lifecycle/turn/binding/creating-session state and its publication, the
// establishment (`establish`, `openExisting`) and teardown (`handleCrash`,
// `teardown`); retirement (`retire`, `retirePendingAttempt`) lives in
// `chatRetirement.ts`, load and resume in `chatRestoration.ts`. The aggregate
// reads that state through accessors and supplies every non-lifecycle fact
// through the typed ctx. No module-scope mutable state anywhere in this family.

import type { AuthAccountView, BackgroundItemView, QuotaView } from "../wire/protocol.js";
import { queueClosedNoticeText } from "./queueClosePolicy.js";
import { createEstablishment } from "./establishment.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { AuthMethodView } from "../connection/initializeTypes.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import { lifecycleEvent, type LifecycleState } from "../connection/lifecycle.js";
import { oneLine } from "../util/log.js";
import { chatDebug, chatLog, chatNow, type TurnLog } from "./chatDebug.js";
import type { RetirementReason } from "../host/ownedRetirement.js";
import type { ReplayLog } from "../timeline/replayLog.js";
import { createChatRestoration, type ChatRestorationCtx, type SessionMeta } from "./chatRestoration.js";
import { createRetirement } from "./chatRetirement.js";
import {
  mayCreateSession,
  provisionalBinding,
  restoreCapabilityGate,
  type SessionBinding,
} from "../connection/sessionBinding.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { InitialOptionsGate, SessionOptionsCache } from "./sessionOptionsCache.js";
import type { QueueDeliveryLifecycle } from "./queueDelivery.js";
import { createRequestTracker } from "./requestTracker.js";
import { createSessionRouter } from "../subagents/router.js";
import { messageTextUnchecked } from "../messages/catalog.js";
import type { ChatHealth } from "./chatHealth.js";
import type { ChatAggregate, ChatHooks, ChatRuntime, GenerationOwner } from "./chatTypes.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import type { ChatDiagnosticKind } from "../subagents/diagnostic.js";
import { errorMessage } from "../util/errorMessage.js";
import { connectedOwner, liveOwner, readyEstablished } from "./ownerFacts.js";
import { canReplay } from "../protocol/peer.js";
import { chatStateProjection } from "./chatState.js";

/** Every non-lifecycle aggregate fact the moved bodies read. Functions that
 * the aggregate declares are passed directly; its reassigned variables are
 * functions, so the call site reads the live value. */
type ChatLifecycleCtx = Pick<
  ChatRuntime,
  | "chatId"
  | "cwd"
  | "deps"
  | "turnToken"
  | "protocolVersionOf"
  | "nextRowId"
  | "emitOp"
  | "emitHostRow"
  | "redactAgentText"
  | "drainPending"
  | "applyTurn"
  | "routeAuthError"
> & {
  /** The agent definition captured at construction (the fallback resolution). */
  readonly agentDefinition: AgentDefinition;
  readonly reducer: Pick<
    ReturnType<typeof createTimelineReducer>,
    "boundary" | "snapshot" | "closeOpenRuns" | "cancelCompactions" | "restore" | "settleEcho" | "invalidatePresentation" | "markToolsCancelRequested" | "setBackgroundTools"
  >;
  readonly watchdog: TurnWatchdog | null;
  readonly health: Pick<
    ChatHealth,
    "endStallEpisode" | "raiseCrashMessage" | "clearCrashMessage" | "syncRecoveryCardMessage"
  >;
  readonly subagents: Pick<
    SubagentTree,
    | "invalidateForRecovery"
    | "beginStaging"
    | "endStaging"
    | "pinRequestOnlyContexts"
    | "rollbackStaging"
    | "commitRestoration"
    | "disposeAll"
    | "rootDirected"
    | "child"
    | "settleCancelledChild"
  >;
  readonly promptDelivery: QueueDeliveryLifecycle;
  readonly sessionOptionsCache: Pick<
    SessionOptionsCache,
    | "adoptOpened"
    | "sessionOptions"
    | "availableCommands"
    | "setSessionOptions"
    | "setAvailableCommands"
    | "requestInitial"
    | "rearmInitial"
  >;
  /** The live per-session replay windows and root message ids (shared sets). */
  readonly replayingSessions: Set<string>;
  readonly replayCompletedSessions: Set<string>;
  /** The root transcript's messages and what a running restore staged. */
  readonly rootReplay: ReplayLog;
  readonly cursors: ChatRestorationCtx["cursors"];
  diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void;
  /** The shared "turn ended" debug line writer (idempotent per turn). */
  readonly turnLog: TurnLog;
  hooksFor(owner: GenerationOwner): ChatHooks;
  clearRecordMessages(): void;
  sendCancel(owner: GenerationOwner): void;
  /** The aggregate's title/usage/updatedAt, captured before a restoration and
   * put back when a staged replacement rolls back. */
  sessionMeta(): SessionMeta;
  restoreSessionMeta(meta: SessionMeta): void;
  /** The session is established: work that waited for one may go out. */
  onSessionEstablished(): void;
  /** Row fork/rewind offers follow the live session. */
  syncForkActions(): void;
  /** The chat is closing: drop every pending title request without sending. */
  onDispose(): void;
  /** Host fact: Send now is offered on the live connection. */
  sendNowOffered(): boolean;
  /** Host fact: the Send now control starts pressed. */
  sendNowDefault(): boolean;
  /** Host fact: the whole chat can be forked now; undefined = never supported. */
  forkOffered(): boolean | undefined;
  /** Host fact: the agent's account; undefined = never reported. */
  account(): AuthAccountView | null | undefined;
  /** The connection is initialized and its capabilities are recorded. */
  quota(): QuotaView | null | undefined;
  onConnected(owner: GenerationOwner): void;
  /** The reported background work, joined with the live rows. */
  backgroundItems(): readonly BackgroundItemView[];
};

type ChatLifecycle = {
  lifecycle(): LifecycleState;
  turn(): TurnState;
  binding(): SessionBinding;
  /** v2: the latest reported background-work list, as sent; empty = none/not reported. */
  background(): readonly unknown[];
  current(): GenerationOwner | undefined;
  isDisposed(): boolean;
  /** True while a load/resume RPC is in flight (the restoration staging window). */
  restoreInFlight(): boolean;
  authMethods(): AuthMethodView[];
  /** The agent definition the CURRENT process actually launched with. */
  agentDefinition(): AgentDefinition;
  owns(owner: GenerationOwner): boolean;
  liveTurnIdentity(): TurnIdentity;
  publishState(): void;
  setState(nextLifecycle: LifecycleState, nextTurn: TurnState): void;
  setBinding(next: SessionBinding): void;
  setCreatingSession(next: boolean): void;
  /** Record the agent's background snapshot; true when the list changed. */
  noteBackground(list: readonly unknown[]): boolean;
  /** `replay_complete` ends the restore window; true when one was open. */
  endRestoreInFlight(): boolean;
  /** Loads the transcript again on the live connection, because this client no
   * longer knows what the session holds. False when that is not possible now: the
   * agent cannot replay, works, or waits for an answer that a replay would cancel. */
  replaySession(owner: GenerationOwner): Promise<boolean>;
  teardown(cancel?: boolean, reason?: RetirementReason): Promise<void>;
  readonly api: Pick<
    ChatAggregate,
    | "start"
    | "loadExisting"
    | "resumeExisting"
    | "applyAuthEvent"
    | "reconnect"
    | "retryEstablishment"
    | "retainedEstablishment"
  >;
};

/** An establishment whose agent definition no longer resolves. */
export { LaunchAgentDefinitionMissing } from "./establishment.js";
import { agentErrorEvent } from "./establishment.js";

export function createChatLifecycle(ctx: ChatLifecycleCtx): ChatLifecycle {
  const { chatId, cwd, agentDefinition, deps, reducer, watchdog, subagents, promptDelivery, sessionOptionsCache } = ctx;
  const { protocolVersionOf, nextRowId, emitOp, emitHostRow, redactAgentText, diagnostic, applyTurn, turnLog } = ctx;
  const { hooksFor, clearRecordMessages, sendCancel } = ctx;
  const { endStallEpisode, raiseCrashMessage, clearCrashMessage, syncRecoveryCardMessage } = ctx.health;
  let lifecycle: LifecycleState = { phase: "initial" };
  /** v2: latest reported background-work list; omitted/null resets it. */
  let background: readonly unknown[] = [];
  let turn: TurnState = { phase: "idle" };
  let current: GenerationOwner | undefined;
  let generation = 0;
  let disposed = false;
  let closing: Promise<void> | undefined;
  let authMethods: AuthMethodView[] = [];
  /** The terminal sign-in methods the agent listed last. They run without a
   * connection; an agent method needs an initialized one. */
  let terminalMethods: AuthMethodView[] = [];
  /** The reconnect generation whose launch or initialize the agent refused until
   * the user signs in. Its process is gone, so only a new launch can go on. */
  let signInGate: GenerationOwner | undefined;
  const atSignInGate = (): boolean => signInGate !== undefined && owns(signInGate);
  // The agent definition the CURRENT process actually launched with.
  // Initialised from the captured agent definition, replaced on every establish
  // resolution; `agentDefinition()` reports this, never the stale capture.
  let activeAgentDefinition: AgentDefinition = agentDefinition;
  // Explicit session binding — lifecycle/turn stay separate.
  let binding: SessionBinding = provisionalBinding();
  // The first-send session/new operation, as an
  // explicit presentation fact — start/settle events only, never a timer,
  // never inferred from a Send click.
  let creatingSession = false;
  const owns = (owner: GenerationOwner) => current === owner && !owner.retired && !disposed;
  const ownerRuntime = {
    owns,
    isDisposed: () => disposed,
    lifecycle: () => lifecycle,
    binding: () => binding,
  };
  const initialOptionsGate: InitialOptionsGate = {
    phase: () => lifecycle.phase,
    mayCreate: () => mayCreateSession(binding),
    // A paused queue creates no session by itself.
    waiting: () => promptDelivery.queuePaused() ? 0 : promptDelivery.waitingCount(),
  };
  const retirementCtl = createRetirement({ deps, reducer, watchdog, subagents, health: ctx.health });
  const { retire, retirePendingAttempt } = retirementCtl;
  const restoration = createChatRestoration({
    cwd: ctx.cwd,
    deps: ctx.deps,
    reducer,
    subagents,
    sessionOptionsCache,
    replayingSessions: ctx.replayingSessions,
    replayCompletedSessions: ctx.replayCompletedSessions,
    rootReplay: ctx.rootReplay,
    cursors: ctx.cursors,
    owns,
    protocolVersionOf: ctx.protocolVersionOf,
    setBinding: (next) => setBinding(next),
    nextRowId: ctx.nextRowId,
    emitOp: ctx.emitOp,
    emitHostRow: ctx.emitHostRow,
    redactAgentText: ctx.redactAgentText,
    failureReason: (error) => failureReason(error),
    drainPending: ctx.drainPending,
    routeAuthError: ctx.routeAuthError,
    sessionMeta: ctx.sessionMeta,
    restoreSessionMeta: ctx.restoreSessionMeta,
  });

  function reserve(): GenerationOwner {
    const owner: GenerationOwner = {
      identity: Object.freeze({ chatId, generation: ++generation }),
      tracker: createRequestTracker(deps.log), cancellation: new AbortController(), retired: false, pendingUpdates: [],
      foregroundSeen: false,
      router: createSessionRouter(() => owner.sessionId),
      interactions: [], answered: [], answeredElicitations: [],
    };
    current = owner;
    return owner;
  }
  /** The ONE state-publication payload; every field is read at call time. */
  function publishState(): void {
    const forkOffered = ctx.forkOffered();
    const account = ctx.account();
    const quota = ctx.quota();
    const { lifecycle: nextLifecycle, turn: nextTurn, binding: nextBinding, ...rest } = chatStateProjection({
      lifecycle,
      turn,
      binding,
      turnIdentity: liveTurnIdentity(),
      background: ctx.backgroundItems(),
      sendNowOffered: ctx.sendNowOffered(),
      sendNowDefault: ctx.sendNowDefault(),
      forkOffered,
      account,
      quota,
    });
    deps.onStateChange({
      lifecycle: nextLifecycle,
      turn: nextTurn,
      binding: nextBinding,
      creatingSession,
      ...rest,
    });
  }
  function setState(nextLifecycle: LifecycleState, nextTurn: TurnState): void {
    if (nextLifecycle.phase !== lifecycle.phase) {
      chatDebug(deps, current?.identity ?? { chatId }, `lifecycle ${lifecycle.phase} -> ${nextLifecycle.phase}`);
    }
    lifecycle = nextLifecycle; turn = nextTurn;
    if (lifecycle.phase !== "crashed") clearCrashMessage();
    // A dead or replaced connection's background snapshot is no longer a report.
    if (lifecycle.phase === "crashed" || lifecycle.phase === "error" || lifecycle.phase === "closed" || lifecycle.phase === "connecting") {
      background = [];
      reducer.setBackgroundTools([]);
    }
    publishState();
  }
  function setBinding(next: SessionBinding): void {
    binding = next;
    syncRecoveryCardMessage();
    publishState();
    if (next.state === "established") ctx.onSessionEstablished();
  }
  function setCreatingSession(next: boolean): void {
    if (creatingSession === next) return;
    creatingSession = next;
    publishState();
  }
  /** The live turn's identity — active only while a live
   * generation owns an unsettled turn; absent is an explicit state. */
  function liveTurnIdentity(): TurnIdentity {
    const owner = current;
    if (!liveOwner(ownerRuntime, owner) || turn.phase === "idle") return { status: "absent" };
    return { status: "active", generation: owner.identity.generation, turnToken: ctx.turnToken() };
  }
  /** The single retention predicate — consumed by
   * `retryEstablishment`, the standalone flow and the auth DTO. */
  function retainedEstablishmentIntent(): { sessionId: string } | undefined {
    const retained =
      binding.state === "auth-required" ||
      (binding.state === "failed-open" && binding.reason === "error" && binding.intent.kind !== "first-send");
    const sessionId = binding.state === "provisional" || binding.state === "established" ? undefined : binding.sessionId;
    if (!retained || sessionId === undefined) return undefined;
    return { sessionId };
  }
  /** The shared crashed surface: lifecycle crashed, turn settled, the crash row
   * and sticky message, agent-error telemetry and retirement of the failed
   * generation. Returns the retirement completion. */
  function enterCrashed(owner: GenerationOwner, stderr: string): Promise<void> | undefined {
    if (!owns(owner) || lifecycle.phase === "crashed") return undefined;
    // A crash during a replaying load/resume restores the pre-replay state
    // before the crash row is appended, so the old transcript stays first.
    const endedRestore = restoration.abandon(owner);
    const phaseBeforeCrash = lifecycle.phase;
    lifecycle = lifecycleEvent(lifecycle, { type: "processExited" }, deps);
    chatDebug(deps, owner.identity, `lifecycle ${phaseBeforeCrash} -> ${lifecycle.phase} (agent process exited)`);
    applyTurn(owner, { type: "processExited" });
    if (!owns(owner)) return undefined;
    owner.tracker.teardown();
    if (!owns(owner)) return undefined;
    if (endedRestore !== undefined) {
      // The interrupted load/resume is a failed restoration: the terminal
      // binding lets hosts install the rolled-back transcript base.
      setBinding({
        state: "failed-open",
        sessionId: endedRestore.sessionId,
        reason: "error",
        intent: endedRestore.intent,
      });
      if (!owns(owner)) return undefined;
    }
    for (const patch of reducer.cancelCompactions()) emitOp(patch.op);
    const crashRowId = nextRowId("crash");
    const crashText = redactAgentText(stderr);
    emitHostRow({ type: "crash", id: crashRowId, text: crashText, ...(deps.messages !== undefined ? { raised: true as const } : {}) });
    raiseCrashMessage(crashRowId, crashText);
    agentErrorEvent(deps, owner, stderr);
    const retirement = retire(owner, "crash");
    ctx.syncForkActions();
    return retirement;
  }
  function handleCrash(owner: GenerationOwner, stderr: string, exit?: { code: number | null; signal: string | null }): void {
    if (!owns(owner)) { diagnostic(owner, "crash", stderr); return; }
    if (lifecycle.phase === "crashed") return;
    // Exit status only: the agent's stderr text stays out of the level-filtered log.
    chatLog(deps, owner.identity, "error", `agent crashed (code=${exit?.code ?? "none"}, signal=${exit?.signal ?? "none"})`);
    void enterCrashed(owner, stderr)?.catch((error) => diagnostic(owner, "cleanup failure", String(error)));
  }
  /** The agent ended by itself with code 0. The connection is as dead as after a
   * crash, so the chat takes the same recoverable state (Reconnect). */
  function handleCleanExit(owner: GenerationOwner): void {
    if (owns(owner) && lifecycle.phase === "connecting") {
      owner.exitedEarly = true; // initialize normally rejects; establish() re-checks
      return;
    }
    handleCrash(owner, "The agent ended by itself (exit code 0).", { code: 0, signal: null });
  }

  /** The failure reason for an error-level line: redacted like agent text, one line, at most 300 characters. */
  const failureReason = (error: unknown): string =>
    `: ${redactAgentText(oneLine(errorMessage(error))).slice(0, 300)}`;
  /** One error line for a refused existing-session open/retry; callers log the same failure at debug. */
  const logExistingFailure = (owner: GenerationOwner | undefined, error: unknown): void => {
    chatLog(
      deps,
      owner?.identity ?? { chatId },
      "error",
      `existing session establishment failed (${error instanceof Error ? error.name : typeof error})${failureReason(error)}`,
    );
  };
  /** The live connection is established even when the lifecycle still says
   * auth-required/error: the binding gates sends from here on. */
  function ensureLiveReady(): void {
    if (lifecycle.phase === "auth-required" || lifecycle.phase === "error") {
      setState({ phase: "ready" }, turn);
    }
  }
  /** The session a reconnect must restore: the retiring owner's, else the
   * retained binding's when that binding names a real session. */
  function retainedSessionId(old: GenerationOwner | undefined): string | undefined {
    if (old?.sessionId !== undefined) return old.sessionId;
    if (binding.state === "provisional") return undefined;
    return binding.sessionId;
  }
  // Establishment wiring (spawn, negotiation, hooks, failure policy) lives in
  // src/chat/establishment.ts.
  const establishment = createEstablishment({
    deps,
    cwd,
    agentDefinition,
    promptDelivery,
    owns,
    isDisposed: () => disposed,
    lifecycle: () => lifecycle,
    turn: () => turn,
    setState: (nextLifecycle, nextTurn) => setState(nextLifecycle, nextTurn),
    setBinding: (next) => setBinding(next),
    setAuthMethods: (methods) => { authMethods = methods; },
    setTerminalMethods: (methods) => { terminalMethods = methods; },
    terminalMethods: () => terminalMethods,
    setSignInGate: (owner) => { signInGate = owner; },
    setActiveAgentDefinition: (definition) => { activeAgentDefinition = definition; },
    handleCrash: (owner, stderr, exit) => handleCrash(owner, stderr, exit),
    handleCleanExit: (owner) => handleCleanExit(owner),
    enterCrashed: (owner, stderr) => enterCrashed(owner, stderr),
    retainedSessionId: (old) => retainedSessionId(old),
    failureReason: (error) => failureReason(error),
    discardAttempt: (owner, process, connection) => retirePendingAttempt(owner, process, connection),
    teardown: () => teardown(),
    hooksFor: (owner) => hooksFor(owner),
    nextRowId: (prefix) => nextRowId(prefix),
    emitHostRow: (item) => emitHostRow(item),
    redactAgentText: (text) => redactAgentText(text),
    diagnostic: (owner, kind, text) => diagnostic(owner, kind, text),
    routeAuthError: (owner, error) => ctx.routeAuthError(owner, error),
    onConnected: (owner) => ctx.onConnected(owner),
  });
  const { establish } = establishment;

  /** The session-mode start path. owner.sessionId is
   * bound BEFORE the RPC so replay session/update frames arriving before the
   * load/resume response are admitted by the existing handleUpdate filter
   * (chatAggregate.ts:397) and merged through the reducer's messageId
   * identity path — byte-identical to live streaming. The RPC core
   * is shared with retryEstablishment so a retained intent re-runs the SAME
   * read-only establishment — never a prompt, never session/new. */
  async function openExisting(mode: "load" | "resume", sessionId: string): Promise<void> {
    if (disposed) throw new Error("chat disposed");
    if (current) throw new Error("chat already started");
    restoration.expectTranscript();
    const owner = reserve();
    chatDebug(deps, owner.identity, `chat opened (existing session, mode=${mode})`);
    setState(lifecycleEvent(lifecycle, { type: "spawnStarted" }, deps), turn);
    const init = await establish(owner); // throws → already torn down inside
    void init;
    if (!owns(owner)) return;
    // Call-site gate: only THIS connection's initialize record
    // authorizes the RPC — never an inference from cache or siblings. The
    // fallback is visible (host notice), mirroring session/close.
    const gate = restoreCapabilityGate(mode, owner.capabilities, sessionId, {
      v2: protocolVersionOf(owner) === 2,
    });
    if (!gate.ok) {
      const text = messageTextUnchecked(gate.messageKey, undefined);
      const error = new Error(text);
      logExistingFailure(owner, error);
      emitHostRow({ type: "notice", id: nextRowId("notice"), text, tone: "error" });
      setBinding({ state: "failed-open", sessionId, reason: "unsupported", intent: { kind: "historical-open", mode } });
      await teardown();
      throw error;
    }
    await openSession(owner, mode, sessionId);
  }
  async function openSession(owner: GenerationOwner, mode: "load" | "resume", sessionId: string): Promise<void> {
    const outcome = await restoration.restore(owner, { mode, sessionId, intent: { kind: "historical-open", mode } });
    if (outcome.kind === "cancelled" && owns(owner)) sessionOptionsCache.requestInitial(owner, initialOptionsGate);
    if (outcome.kind === "failed") throw outcome.error;
  }
  function teardown(cancel = false, reason: RetirementReason = "interactive-close"): Promise<void> {
    if (closing) return closing;
    const owner = current;
    restoration.abandon(owner);
    disposed = true;
    if (owner !== undefined) {
      // A child announced inside the aborted restore has no node left to be
      // settled by the retirement sweep; settle its pending cards here.
      for (const card of owner.interactions.filter((entry) => entry.child !== undefined)) {
        const childId = card.child!.childId;
        if (subagents.child(childId) === undefined) {
          subagents.settleCancelledChild(owner, childId, "tree-retirement", true);
        }
      }
    }
    ctx.syncForkActions();
    ctx.onDispose();
    clearCrashMessage();
    clearRecordMessages();
    setCreatingSession(false); // a close during creation settles the fact
    const shouldCancel = cancel && (turn.phase === "running" || turn.phase === "waiting");
    reducer.boundary();
    // Teardown (stop/close/dispose) clears queued and next rows. Visible
    // notices belong to dispose; cancel=true is close(), whose callers own
    // their notice. Owner-carrying items release their acceptance capture.
    promptDelivery.discardForClose({
      announce: (notice) => {
        emitHostRow({ type: "notice", id: nextRowId("notice"), text: queueClosedNoticeText(notice) });
      },
      cancel,
    });
    let resolve!: () => void, reject!: (error: unknown) => void;
    closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const closeStartedAt = chatNow(deps);
    chatDebug(deps, owner?.identity ?? { chatId }, `chat closing (reason=${reason}, cancelTurn=${shouldCancel})`);
    const retirement = owner ? retire(owner, reason) : Promise.resolve();
    endStallEpisode(); // A closed chat keeps no dismissal
    watchdog?.retire();
    watchdog?.dispose(); // The dead watchdog leaves the composition registry
    // The ONE teardown path's child-dispose hook — retire()
    // already settled each child's requests (tree-retirement) and invalidated
    // the router table; here every child node's presentation/request state is
    // disposed. No per-child session/close, no per-child process killing —
    // the existing process-tree cleanup below is untouched.
    subagents.disposeAll();
    // Cancellation uses the captured wire; callbacks already lost aggregate authority.
    if (shouldCancel && owner) {
      for (const patch of reducer.markToolsCancelRequested()) emitOp(patch.op);
      sendCancel(owner);
    }
    void (async () => {
      await Promise.all([...retirementCtl.settled(), retirement]);
      await promptDelivery.settleInFlightDelivery();
      turnLog.end(owner?.identity ?? { chatId }, "chat-closed");
      setState(lifecycleEvent(lifecycle, { type: "closed" }, deps), { phase: "idle" });
      chatLog(deps, owner?.identity ?? { chatId }, "info", `chat closed (reason=${reason}, sessionCloseSent=${owner !== undefined && retirementCtl.closeSent(owner)}) in ${chatNow(deps) - closeStartedAt}ms`);
      deps.telemetry?.event("disconnect");
    })().then(resolve, reject);
    return closing;
  }
  async function replaySession(owner: GenerationOwner): Promise<boolean> {
    await Promise.resolve(); // out of the update that asked for it
    const facts = { ...ownerRuntime, lifecycle: () => lifecycle, binding: () => binding };
    if (!readyEstablished(facts, owner) || !canReplay(owner.capabilities)) return false;
    if (turn.phase !== "idle" || owner.operation !== undefined || owner.interactions.length > 0) return false;
    chatLog(deps, owner.identity, "info", "loading the transcript again: the agent rewound to a position this chat does not hold");
    await restoration.restore(owner, { mode: "load", sessionId: owner.sessionId!, intent: { kind: "reconnect-restore" } });
    if (owns(owner)) promptDelivery.scheduleQueueDrain(owner);
    return true; // a failure has its own row and recovery card
  }
  function forgetUnsentFirstSend(): void {
    if (binding.state === "failed-open" && binding.intent.kind === "first-send" && binding.sessionId === undefined) {
      setBinding(provisionalBinding());
    }
  }

  const api: ChatLifecycle["api"] = {
    async start() {
      if (disposed) throw new Error("chat disposed");
      if (current) throw new Error("chat already started");
      const owner = reserve();
      chatDebug(deps, owner.identity, "chat opened (new chat)");
      setState(lifecycleEvent(lifecycle, { type: "spawnStarted" }, deps), turn);
      const init = await establish(owner, true);
      if (init !== undefined) {
        sessionOptionsCache.requestInitial(owner, initialOptionsGate);
      }
    },
    async loadExisting(sessionId) { return openExisting("load", sessionId); },
    async resumeExisting(sessionId) { return openExisting("resume", sessionId); },
    applyAuthEvent(event) {
      chatDebug(deps, current?.identity ?? { chatId }, `authentication event: ${event.type}`);
      // A cancelled/failed auth flow keeps the retained
      // establishment as an inspectable, retryable failed-open — the tab,
      // transcript and draft survive; only the auth card retires.
      if (event.type === "authFailed" && binding.state === "auth-required") {
        const retained: SessionBinding = {
          state: "failed-open",
          ...(binding.sessionId !== undefined ? { sessionId: binding.sessionId } : {}),
          reason: "error",
          intent: binding.intent,
        };
        setBinding(retained);
      }
      // A first send that failed before any session id existed (the auth gate on
      // session/new) is resolved by a successful sign-in: the next explicit send
      // creates the session, so the stale failed-open must not surface as a
      // recovery card that blocks the composer.
      if (event.type === "authSucceeded") forgetUnsentFirstSend();
      // Nothing is connected behind the gate: signing in leads to a new launch, never to "ready".
      const applied = event.type === "authSucceeded" && atSignInGate() ? { ...event, freshConnection: true } : event;
      if (!disposed && (!current || owns(current))) setState(lifecycleEvent(lifecycle, applied, deps), turn);
      if (applied.type === "authSucceeded" && !applied.freshConnection && current !== undefined
        && owns(current)) {
        if (current.sessionId === undefined) sessionOptionsCache.rearmInitial(current, initialOptionsGate);
        if (!disposed && lifecycle.phase === "ready") promptDelivery.scheduleQueueDrain(current);
      }
    },
    async reconnect() {
      if (disposed) {
        const error = new Error("chat disposed");
        logExistingFailure(undefined, error);
        throw error;
      }
      const old = current;
      const prevSessionId = retainedSessionId(old);
      // The user signed in outside this host and reconnects from the sign-in gate.
      const fromGate = lifecycle.phase === "auth-required" || atSignInGate();
      // A superseding reconnect ends the old generation's staged restore
      // synchronously, before the new generation captures its base.
      restoration.abandon(old);
      const owner = reserve();
      ctx.syncForkActions();
      chatLog(deps, owner.identity, "info", `reconnect started (previousSessionBound=${prevSessionId !== undefined})`);
      if (old) {
        await retire(old, "auth-replacement");
        if (!owns(owner)) return;
      }
      if (!owns(owner)) return;
      reducer.boundary(); authMethods = [];
      turnLog.end(old?.identity ?? owner.identity, "reconnect");
      if (fromGate) {
        forgetUnsentFirstSend();
        // A gate reached before any session existed has nothing to restore.
        if (prevSessionId === undefined && binding.intent.kind === "reconnect-restore") setBinding(provisionalBinding());
      }
      // Replacing a working connection: not ready meanwhile.
      setState(
        lifecycle.phase === "ready" || fromGate
          ? { phase: "connecting" }
          : lifecycleEvent(lifecycle, { type: "authSucceeded", freshConnection: true }, deps),
        { phase: "idle" },
      );
      if (!owns(owner)) return;
      setState(lifecycleEvent(lifecycle, { type: "spawnStarted" }, deps), turn);
      if (!owns(owner)) return;
      try {
        const init = await establish(owner, false, true);
        // A prior session is restored through THIS
        // connection's advertised load/resume — resume preferred while the
        // transcript is retained; otherwise the fallback is a visible, explicit
        // recovery fact, never a silent new-session swap.
        if (init !== undefined && prevSessionId === undefined) {
          sessionOptionsCache.requestInitial(owner, initialOptionsGate);
        }
        if (init !== undefined && prevSessionId !== undefined) {
          // v2: a crash recovery replays the transcript; v1 prefers resume
          // only while this chat still holds its transcript.
          const gate = restoreCapabilityGate("reconnect", init.capabilities, prevSessionId, {
            preferReplay: protocolVersionOf(owner) === 2 || !restoration.transcriptHeld(),
          });
          if (gate.ok) {
            await restoration.restore(owner, { mode: gate.plan.action, sessionId: gate.plan.sessionId, intent: { kind: "reconnect-restore" } });
            return;
          }
          setBinding({ state: "failed-open", sessionId: prevSessionId, reason: "unsupported", intent: { kind: "reconnect-restore" } });
          emitHostRow({
            type: "notice",
            id: nextRowId("notice"),
            text: messageTextUnchecked(gate.messageKey, undefined),
          });
        }
      } finally {
        // Reconnection completes — held queue items deliver
        // once the fresh connection is ready (the drain gate re-checks).
        if (owns(owner)) promptDelivery.scheduleQueueDrain(owner);
      }
    },
    async retryEstablishment() {
      if (atSignInGate()) {
        await (deps.relaunch !== undefined ? deps.relaunch() : api.reconnect());
        if (atSignInGate()) throw new Error("the agent still requires sign-in");
        const reopened = current;
        if (lifecycle.phase === "ready" && liveOwner(ownerRuntime, reopened)) {
          promptDelivery.scheduleQueueDrain(reopened);
        }
        return;
      }
      const owner = current;
      if (!connectedOwner(ownerRuntime, owner)) {
        const error = new Error("chat disposed or not started");
        logExistingFailure(owner, error);
        throw error;
      }
      const retention = retainedEstablishmentIntent();
      if (retention === undefined) {
        const error = new Error("no retained establishment intent to retry");
        logExistingFailure(owner, error);
        throw error;
      }
      const sessionId = retention.sessionId;
      const intent = binding.intent;
      if (intent.kind === "reconnect-restore" || intent.kind === "first-send") {
        const gate = restoreCapabilityGate("reconnect", owner.capabilities, sessionId, {
          preferReplay: protocolVersionOf(owner) === 2 || !restoration.transcriptHeld(),
          refusal: "session.restore-unsupported-retry",
        });
        if (!gate.ok) {
          setBinding({ state: "failed-open", sessionId, reason: "unsupported", intent });
          const error = new Error(messageTextUnchecked(gate.messageKey, undefined));
          logExistingFailure(owner, error);
          throw error;
        }
        ensureLiveReady();
        const outcome = await restoration.restore(owner, { mode: gate.plan.action, sessionId, intent: { kind: "reconnect-restore" } });
        if (outcome.kind === "failed") throw outcome.error;
        if (outcome.kind === "established" && owns(owner)) promptDelivery.scheduleQueueDrain(owner);
        return;
      }
      if (intent.kind !== "historical-open") {
        const error = new Error("no retained establishment intent to retry");
        logExistingFailure(owner, error);
        throw error;
      }
      // historical-open: re-check THIS connection's record next to the
      // request site — the capability gate is never inferred.
      const gate = restoreCapabilityGate(intent.mode, owner.capabilities, sessionId, {
        v2: protocolVersionOf(owner) === 2,
      });
      if (!gate.ok) {
        setBinding({ state: "failed-open", sessionId, reason: "unsupported", intent });
        const error = new Error(messageTextUnchecked(gate.messageKey, undefined));
        logExistingFailure(owner, error);
        throw error;
      }
      ensureLiveReady();
      await openSession(owner, intent.mode, sessionId);
      if (owns(owner) && binding.state === "established") promptDelivery.scheduleQueueDrain(owner);
    },
    retainedEstablishment: () => atSignInGate() || retainedEstablishmentIntent() !== undefined,
  };
  return {
    lifecycle: () => lifecycle,
    turn: () => turn,
    binding: () => binding,
    background: () => background,
    current: () => current,
    isDisposed: () => disposed,
    restoreInFlight: () => restoration.inFlight(),
    authMethods: () => authMethods,
    agentDefinition: () => activeAgentDefinition,
    owns,
    liveTurnIdentity,
    publishState,
    setState,
    setBinding,
    setCreatingSession,
    noteBackground: (list) => {
      const previous = background;
      background = list;
      return JSON.stringify(list) !== JSON.stringify(previous);
    },
    endRestoreInFlight: () => restoration.replayEnded(),
    replaySession,
    teardown,
    api,
  };
}
