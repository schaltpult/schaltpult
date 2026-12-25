// N-6: the connection lifecycle out of createChatAggregate. One factory owns the
// generation owner (`reserve`, `current`, `generation`), the published
// lifecycle/turn/binding/creating-session state and its publication, the
// establishment and restoration flows (`establish`, `openExisting`,
// `runEstablishment`, `restoreOnReconnect`), and teardown (`handleCrash`,
// `teardown`); retirement (`retire`, `retirePendingAttempt`) lives in
// `chatRetirement.ts`. The aggregate reads that state through accessors and
// supplies every non-lifecycle fact through the typed ctx. Moved bodies are
// the pre-extraction text; only the closure access to the aggregate's own facts
// became `ctx.*`. No module-scope mutable state anywhere in this family.

import type { AuthAccountView, BackgroundItemView } from "../wire/protocol.js";
import { canReplay } from "../protocol/peer.js";
import type { ProtocolVersion, NegotiatedProtocol } from "../domain/agentProtocol.js";
import { negotiateProtocol, type NegotiateAttempt } from "../protocol/negotiate.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { AuthMethodView, InitializeResult } from "../connection/initializeTypes.js";
import type { SessionMetaOp, TimelineItem, TimelineOp, UsageInfo } from "../timeline/types.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import { lifecycleEvent, type LifecycleState } from "../connection/lifecycle.js";
import { oneLine } from "../util/log.js";
import { isSessionGone, isUserCancellation } from "../util/errors.js";
import { chatDebug, chatLog, chatNow, chatTag, describeCapabilities, type TurnLog } from "./chatDebug.js";
import type { RetirementReason } from "../host/ownedRetirement.js";
import { createRetirement } from "./chatRetirement.js";
import {
  mayCreateSession,
  planRestoration,
  provisionalBinding,
  type BindingIntent,
  type RestorationPlan,
  type SessionBinding,
} from "../connection/sessionBinding.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { InitialOptionsGate, SessionOptionsCache } from "./sessionOptionsCache.js";
import type { PromptDelivery } from "./promptDelivery.js";
import { createRequestTracker } from "./requestTracker.js";
import { createSessionRouter } from "../subagents/router.js";
import { messageText } from "../messages/catalog.js";
import type { ChatHealth } from "./chatHealth.js";
import type { ChatAggregate, ChatAggregateDeps, ChatHooks, GenerationOwner, LaunchAgentDefinitionResolution } from "./chatTypes.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import { prefixLog } from "../util/log.js";
import type { ChatDiagnosticKind } from "../subagents/diagnostic.js";
import type { SessionOptionsView, SlashCommandView } from "../domain/acpProjection.js";

/** The aggregate-level session facts a failed restoration rolls back. */
type SessionMeta = {
  title: string | undefined;
  usage: UsageInfo | undefined;
  updatedAt: number | undefined;
};

/** Every session fact a failed load/resume restores. */
type SessionFacts = SessionMeta & {
  commands: SlashCommandView[] | undefined;
  options: SessionOptionsView | undefined;
};

/** One in-flight load/resume attempt; rollback is idempotent and only touches
 * its own generation's state. */
type RestoreAttempt = {
  readonly owner: GenerationOwner;
  readonly sessionId: string;
  readonly intent: BindingIntent;
  rollback(discardReplay?: boolean): void;
  closeWindow(): void;
};

/** Every non-lifecycle aggregate fact the moved bodies read. Functions that
 * the aggregate declares are passed directly; its reassigned variables are
 * functions, so the call site reads the live value. */
export type ChatLifecycleCtx = {
  readonly chatId: string;
  readonly cwd: string;
  /** The agent definition captured at construction (the fallback resolution). */
  readonly agentDefinition: AgentDefinition;
  readonly deps: ChatAggregateDeps;
  readonly reducer: Pick<
    ReturnType<typeof createTimelineReducer>,
    "boundary" | "snapshot" | "closeOpenRuns" | "restore" | "settleEcho" | "invalidatePresentation" | "markToolsCancelRequested" | "setBackgroundTools"
  >;
  readonly watchdog: TurnWatchdog | null;
  readonly health: Pick<
    ChatHealth,
    "endStallEpisode" | "raiseCrashMessage" | "clearCrashMessage" | "syncRecoveryCardMessage"
  >;
  readonly subagents: Pick<
    SubagentTree,
    | "invalidateForRecovery"
    | "beginChildStaging"
    | "abandonChildStaging"
    | "pinRequestOnlyContexts"
    | "rollbackChildStaging"
    | "commitRestoration"
    | "disposeAll"
    | "rootDirected"
    | "child"
    | "settleCancelledChild"
  >;
  readonly promptDelivery: Pick<
    PromptDelivery,
    "waitingCount" | "queuePaused" | "discardForClose" | "notifyQueuedChange" | "settleDroppedQueued" | "settleInFlightDelivery" | "scheduleQueueDrain"
  >;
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
  readonly rootMessageIds: Set<string>;
  turnToken(): number;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  nextRowId(prefix: string): string;
  emitOp(op: TimelineOp | SessionMetaOp): void;
  emitHostRow(item: TimelineItem): void;
  redactAgentText(text: string): string;
  diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void;
  /** The shared "turn ended" debug line writer (idempotent per turn). */
  readonly turnLog: TurnLog;
  applyTurn(owner: GenerationOwner, event: Parameters<typeof import("./turnState.js").turnEvent>[1]): boolean;
  drainPending(owner: GenerationOwner): void;
  hooksFor(owner: GenerationOwner): ChatHooks;
  clearRecordMessages(): void;
  sendCancel(owner: GenerationOwner): void;
  rollbackRootStaging(pre: TimelineItem[], replayFresh?: boolean): void;
  routeAuthError(owner: GenerationOwner, error: unknown): void;
  /** The root staging window closes (restore finished, whatever its outcome). */
  endRootStaging(): void;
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
  onConnected(owner: GenerationOwner): void;
  /** The reported background work, joined with the live rows. */
  backgroundItems(): readonly BackgroundItemView[];
  /** A full replay is about to rebuild the session's cursors. */
  beginCursorReplay(): void;
};

export type ChatLifecycle = {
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
export class LaunchAgentDefinitionMissing extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "LaunchAgentDefinitionMissing";
  }
}

function agentErrorEvent(deps: ChatAggregateDeps, owner: GenerationOwner, error: unknown): void {
  deps.telemetry?.event("agent_error", { generation: owner.identity.generation });
  void error; // the error class itself is not a telemetry payload value
}

export function createChatLifecycle(ctx: ChatLifecycleCtx): ChatLifecycle {
  const { chatId, cwd, agentDefinition, deps, reducer, watchdog, subagents, promptDelivery, sessionOptionsCache } = ctx;
  const { protocolVersionOf, nextRowId, emitOp, emitHostRow, redactAgentText, diagnostic, applyTurn, turnLog } = ctx;
  const { drainPending, hooksFor, clearRecordMessages, sendCancel, rollbackRootStaging, routeAuthError } = ctx;
  const { replayingSessions, replayCompletedSessions, rootMessageIds } = ctx;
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
  /** True while a load/resume RPC is in flight — the
   * restoration staging window. Replay parity with the root (push-then-
   * rollback): staged frames reduce and schedule child changes normally; no
   * separate suppression mechanism exists. */
  let restoreInFlight = false;
  /** The restore staging window currently owning the shared replay/staging state. */
  let restoreWindowToken: object | undefined;
  /** The load/resume attempt whose replay is staged; undefined = none. */
  let activeRestore: RestoreAttempt | undefined;
  /** False only while an existing session was opened and no load/resume of it
   * succeeded: a reconnect then prefers load, on v1 too. */
  let transcriptHeld = true;
  const owns = (owner: GenerationOwner) => current === owner && !owner.retired && !disposed;
  const initialOptionsGate: InitialOptionsGate = {
    phase: () => lifecycle.phase,
    mayCreate: () => mayCreateSession(binding),
    // A paused queue creates no session by itself.
    waiting: () => promptDelivery.queuePaused() ? 0 : promptDelivery.waitingCount(),
  };
  const retirementCtl = createRetirement({ deps, reducer, watchdog, subagents, health: ctx.health });
  const { retire, retirePendingAttempt } = retirementCtl;

  function reserve(): GenerationOwner {
    const owner: GenerationOwner = {
      identity: Object.freeze({ chatId, generation: ++generation }),
      tracker: createRequestTracker(deps.log), cancellation: new AbortController(), retired: false, pendingUpdates: [],
      foregroundSeen: false,
      cancelRequested: new Set<string>(),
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
    deps.onStateChange({
      lifecycle,
      turn,
      binding,
      creatingSession,
      turnIdentity: liveTurnIdentity(),
      background: ctx.backgroundItems(),
      sendNowOffered: ctx.sendNowOffered(),
      sendNowDefault: ctx.sendNowDefault(),
      ...(forkOffered !== undefined ? { forkOffered } : {}),
      ...(account !== undefined ? { account } : {}),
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
  function captureSessionFacts(): SessionFacts {
    return {
      ...ctx.sessionMeta(),
      commands: sessionOptionsCache.availableCommands(),
      options: sessionOptionsCache.sessionOptions(),
    };
  }
  function restoreSessionFacts(facts: SessionFacts): void {
    ctx.restoreSessionMeta(facts);
    // Only this chat's facts: the per-agent caches keep what the agent advertised.
    sessionOptionsCache.setSessionOptions(facts.options);
    sessionOptionsCache.setAvailableCommands(facts.commands);
    const { title } = ctx.sessionMeta();
    if (title !== undefined) deps.onSessionInfo?.({ title });
    deps.onSessionInfo?.({ meta: true });
  }
  /** An in-flight restore attempt belongs to `owner`; finish it synchronously
   * before the generation's crash row or a superseding generation. */
  function settleRestoreForGeneration(owner: GenerationOwner | undefined): RestoreAttempt | undefined {
    const attempt = activeRestore;
    if (attempt === undefined || attempt.owner !== owner) return undefined;
    attempt.rollback(true);
    attempt.closeWindow();
    return attempt;
  }
  function registerRestoreAttempt(args: {
    owner: GenerationOwner;
    sessionId: string;
    intent: BindingIntent;
    preReplay: TimelineItem[];
    preFacts: SessionFacts;
    closeWindow: () => void;
  }): RestoreAttempt {
    let rolledBack = false;
    const attempt: RestoreAttempt = {
      owner: args.owner,
      sessionId: args.sessionId,
      intent: args.intent,
      rollback: (discardReplay = false) => {
        if (rolledBack) return;
        rolledBack = true;
        if (activeRestore !== attempt) return;
        activeRestore = undefined;
        subagents.rollbackChildStaging(discardReplay);
        rollbackRootStaging(args.preReplay, !discardReplay);
        restoreSessionFacts(args.preFacts);
      },
      closeWindow: args.closeWindow,
    };
    activeRestore = attempt;
    return attempt;
  }
  /** The live turn's identity — active only while a live
   * generation owns an unsettled turn; absent is an explicit state. */
  function liveTurnIdentity(): TurnIdentity {
    const owner = current;
    if (owner === undefined || !owns(owner) || turn.phase === "idle") return { status: "absent" };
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
    const endedRestore = settleRestoreForGeneration(owner);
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

  /** A restore failure is an error line unless it was cancelled, needs sign-in or was superseded. */
  const loggedAtError = (owned: boolean, op: { controller: AbortController }, error: unknown): boolean =>
    owned && !op.controller.signal.aborted && !isUserCancellation(error) && !deps.isAuthIntent(error);
  /** The failure reason for an error-level line: redacted like agent text, one line, at most 300 characters. */
  const failureReason = (error: unknown): string =>
    `: ${redactAgentText(oneLine(error instanceof Error ? error.message : String(error))).slice(0, 300)}`;
  /** One session-RPC failure/abandonment line; the level and reason follow loggedAtError. */
  function logSessionRpcFailure(
    owner: GenerationOwner,
    operation: string,
    error: unknown,
    details: {
      readonly owned: boolean;
      readonly op: { controller: AbortController };
      readonly startedAt: number;
      readonly reconnectRestore: boolean;
    },
  ): void {
    const logged = loggedAtError(details.owned, details.op, error);
    const restoration = details.reconnectRestore ? "reconnect restore, " : "";
    chatLog(
      deps,
      owner.identity,
      logged ? "error" : "debug",
      `session/${operation} ${details.owned ? "failed" : "abandoned (generation retired or superseded)"} (${restoration}${error instanceof Error ? error.name : typeof error}) after ${chatNow(deps) - details.startedAt}ms${logged ? failureReason(error) : ""}`,
    );
  }
  type EstablishmentFailure =
    | { readonly kind: "gone" }
    | { readonly kind: "error"; readonly error: unknown };
  type EstablishmentFailureKeys = {
    readonly gone: "session.gone-open" | "session.gone-restore";
    readonly failed: "session.open-failed" | "session.restore-failed";
  };
  /** The failed-open binding plus its notice for a gone or other open/restore failure. */
  function emitEstablishmentFailure(
    sessionId: string,
    intent: BindingIntent,
    failure: EstablishmentFailure,
    keys: EstablishmentFailureKeys,
  ): void {
    if (failure.kind === "gone") {
      setBinding({ state: "failed-open", sessionId, reason: "gone", intent });
      emitHostRow({
        type: "notice",
        id: nextRowId("notice"),
        text: messageText(keys.gone),
        tone: "error",
      });
      return;
    }
    const reason = redactAgentText(failure.error instanceof Error ? failure.error.message : String(failure.error));
    setBinding({ state: "failed-open", sessionId, reason: "error", intent });
    emitHostRow({
      type: "notice",
      id: nextRowId("notice"),
      text: messageText(keys.failed, { reason }),
      tone: "error",
    });
  }
  /** One error line for a refused existing-session open/retry; callers log the same failure at debug. */
  const logExistingFailure = (owner: GenerationOwner | undefined, error: unknown): void => {
    chatLog(
      deps,
      owner?.identity ?? { chatId },
      "error",
      `existing session establishment failed (${error instanceof Error ? error.name : typeof error})${failureReason(error)}`,
    );
  };
  /** The session a reconnect must restore: the retiring owner's, else the
   * retained binding's when that binding names a real session. */
  function retainedSessionId(old: GenerationOwner | undefined): string | undefined {
    if (old?.sessionId !== undefined) return old.sessionId;
    if (binding.state === "provisional") return undefined;
    return binding.sessionId;
  }
  /** `callerLogs`: the caller already logs the thrown failure at error (chatService for start), so it is not repeated here.
   * `survive`: a reconnect failure retires only the failed generation and
   * leaves the chat in the recoverable crashed state, or at the sign-in card,
   * instead of tearing it down. */
  async function establish(owner: GenerationOwner, callerLogs = false, survive = false): Promise<InitializeResult | undefined> {
    if (!owns(owner)) return;
    const startedAt = chatNow(deps);
    let exitText: string | undefined;
    deps.telemetry?.event("connect_start");
    try {
      // Every (re)launch resolves the CURRENT
      // effective agent definition through the seam. Missing → no spawn at all; the
      // captured cwd is never re-resolved.
      const resolved: LaunchAgentDefinitionResolution = deps.resolveLaunchAgentDefinition?.() ?? { kind: "available", agentDefinition };
      if (resolved.kind === "missing") throw new LaunchAgentDefinitionMissing(resolved.reason);
      const definition = resolved.agentDefinition;
      const attemptFor = (version: ProtocolVersion, negotiated: NegotiatedProtocol): NegotiateAttempt => {
        // The connection factory selects its SDK from the concrete version;
        // the definition's `auto` is resolved here, never inside the factory.
        // The spawn seam receives the resolved definition unchanged.
        const effective: AgentDefinition = { ...definition, protocol: version === 2 ? "v2" : "v1" };
        const process = deps.spawnAgent(definition, cwd);
        owner.process = process;
        chatDebug(deps, owner.identity, `agent process spawned (protocol=v${version}, mechanism=${process.mechanism}, pid=${process.child.pid ?? "none"}) in ${cwd}`);
        void process.exited.then(
          (info) => chatDebug(deps, owner.identity, `agent process exited (code=${info.code}, signal=${info.signal})`),
          (error: unknown) => chatDebug(deps, owner.identity, `agent process did not start (${error instanceof Error ? error.name : typeof error})`),
        );
        const launchRedactor = deps.launchRedactor?.();
        if (launchRedactor !== undefined) owner.redact = launchRedactor;
        // Only a process that actually exists is reported as the running agent definition.
        activeAgentDefinition = definition;
        deps.telemetry?.event("spawn_mechanism", { mechanism: process.mechanism });
        if (!owns(owner)) {
          void process.kill().catch((error: unknown) => diagnostic(owner, "cleanup failure", String(error)));
          throw new Error("chat retired during spawn");
        }
        process.onStderrLine((line) => {
          if (!owns(owner)) { diagnostic(owner, "stderr", line); return; }
          const text = redactAgentText(line);
          deps.log.debug(`${chatTag(owner.identity)} agent stderr: ${text}`);
          emitHostRow({ type: "stderr", id: nextRowId("stderr"), text });
        });
        process.onCrash((info) => {
          if (owner.process === process) exitText = info.stderr;
          handleCrash(owner, info.stderr, info);
        });
        process.onCleanExit?.(() => {
          if (owner.process !== process) return;
          exitText = "The agent ended by itself (exit code 0).";
          handleCleanExit(owner);
        });
        if (!owns(owner)) {
          void process.kill().catch((error: unknown) => diagnostic(owner, "cleanup failure", String(error)));
          throw new Error("chat retired before connect");
        }
        const connection = deps.createConnection(process.child, hooksFor(owner), owner.identity, effective);
        owner.connection = connection;
        return {
          initialize: () => {
            chatDebug(deps, owner.identity, `initialize started (protocol=v${version})`);
            return deps.initialize(connection.peer, negotiated);
          },
          discard: () => retirePendingAttempt(owner, process, connection),
        };
      };
      const negotiated = await negotiateProtocol({
        protocol: definition.protocol,
        agentName: deps.agentName ?? "",
        definition,
        ...(deps.agentName !== undefined && deps.protocolVersions !== undefined
          ? { cache: deps.protocolVersions }
          : {}),
        attempt: attemptFor,
        onFallback: () => {
          if (!owns(owner)) return;
          emitHostRow({
            type: "notice",
            id: nextRowId("notice"),
            text: messageText("agent.v1-fallback"),
          });
        },
        log: prefixLog(deps.log, "chatAggregate"),
      });
      if (!owns(owner)) {
        chatDebug(deps, owner.identity, "establishment abandoned: generation retired during initialize");
        if (survive && !disposed && exitText !== undefined) {
          throw new Error(oneLine(exitText) || "the agent process exited during initialize");
        }
        return;
      }
      const init = negotiated.init;
      const agent = init.agentInfo;
      // A v1 agent may omit agentInfo.
      const shown = (text: string | undefined): string => redactAgentText(oneLine(text ?? "?")).slice(0, 80);
      chatLog(
        deps,
        owner.identity,
        "info",
        `agent ready (${shown(agent?.name)} ${shown(agent?.version)}, ACP v${negotiated.version}) in ${chatNow(deps) - startedAt}ms`,
      );
      chatDebug(
        deps,
        owner.identity,
        `initialize negotiated (fellBackFromV2=${negotiated.fellBackFromV2}, authMethods=${(init.authMethods ?? []).length})`,
      );
      chatDebug(deps, owner.identity, `recognised agent capabilities: ${describeCapabilities(init.capabilities)}`);
      authMethods = init.authMethods;
      terminalMethods = (init.authMethods ?? []).filter((method) => method.type === "terminal");
      owner.capabilities = init.capabilities;
      deps.telemetry?.event("connect_end", { durationMs: chatNow(deps) - startedAt });
      setState(lifecycleEvent(lifecycle, { type: "connectionEstablished" }, deps), turn);
      if (owner.exitedEarly === true) {
        handleCleanExit(owner);
        if (survive && !disposed && exitText !== undefined && !owns(owner)) {
          throw new Error(oneLine(exitText) || "the agent process exited during initialize");
        }
        return;
      }
      if (owns(owner)) ctx.onConnected(owner);
      // establish() also arms the drain so items enqueued
      // BEFORE start() (or before a reconnect) deliver on readiness — a
      // no-op when the queue is empty.
      if (owns(owner)) promptDelivery.scheduleQueueDrain(owner);
      return init;
    } catch (error) {
      const errorName = error instanceof Error ? error.name : typeof error;
      const quiet = callerLogs || !owns(owner) || deps.isAuthIntent(error) || isUserCancellation(error);
      chatLog(
        deps,
        owner.identity,
        quiet ? "debug" : "error",
        owns(owner)
          ? `establishment failed (${errorName}) after ${chatNow(deps) - startedAt}ms${quiet ? "" : failureReason(error)}`
          : `establishment abandoned: generation retired (${errorName}) after ${chatNow(deps) - startedAt}ms`,
      );
      if (!owns(owner)) {
        if (survive && !disposed && exitText !== undefined) throw error;
        return;
      }
      if (survive && deps.isAuthIntent(error) && (terminalMethods.length > 0 || deps.signInWithoutMethods === true)) {
        signInGate = owner;
        authMethods = terminalMethods;
        const sessionId = retainedSessionId(undefined);
        setBinding({
          state: "auth-required",
          ...(sessionId !== undefined ? { sessionId } : {}),
          intent: { kind: "reconnect-restore" },
        });
        ctx.routeAuthError(owner, error);
        return;
      }
      if (survive) {
        // A failed reconnect retires only its generation; the chat keeps its
        // transcript, binding, options and held queue in the crashed state.
        const failure = oneLine(error instanceof Error ? error.message : String(error));
        await enterCrashed(owner, failure)?.catch((cleanup) => diagnostic(owner, "cleanup failure", String(cleanup)));
        throw error;
      }
      agentErrorEvent(deps, owner, error);
      setState(lifecycleEvent(lifecycle, { type: "errorRaised", error }, deps), turn);
      if (!owns(owner)) return;
      await teardown();
      throw error;
    }
  }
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
    transcriptHeld = false;
    const owner = reserve();
    chatDebug(deps, owner.identity, `chat opened (existing session, mode=${mode})`);
    setState(lifecycleEvent(lifecycle, { type: "spawnStarted" }, deps), turn);
    const init = await establish(owner); // throws → already torn down inside
    void init;
    if (!owns(owner)) return;
    // Call-site gate: only THIS connection's initialize record
    // authorizes the RPC — never an inference from cache or siblings. The
    // fallback is visible (host notice), mirroring session/close.
    const v2 = protocolVersionOf(owner) === 2;
    const advertised = mode === "load"
      ? canReplay(owner.capabilities)
      : owner.capabilities?.sessionResume === true;
    if (!advertised) {
      const text = mode === "load"
        ? (v2
          ? messageText("session.reopen-unsupported-v2")
          : messageText("session.reopen-unsupported-v1"))
        : messageText("session.resume-unsupported");
      const error = new Error(text);
      logExistingFailure(owner, error);
      emitHostRow({ type: "notice", id: nextRowId("notice"), text, tone: "error" });
      setBinding({ state: "failed-open", sessionId, reason: "unsupported", intent: { kind: "historical-open", mode } });
      await teardown();
      throw error;
    }
    await runEstablishment(owner, mode, sessionId);
  }
  /** The restore staging window as a begin/end pair — setup and the
   * whole former finally body live here so the cleanup cannot drift between
   * the two restore flows. */
  function openRestoreWindow(
    sessionId: string,
    replaying: boolean,
    owner: GenerationOwner,
    op: { controller: AbortController },
  ): () => void {
    if (replaying) replayingSessions.add(sessionId);
    restoreInFlight = true;
    const token = {};
    restoreWindowToken = token;
    return () => {
      // A superseded attempt's late cleanup never clears a newer window.
      if (restoreWindowToken !== token) return;
      restoreWindowToken = undefined;
      restoreInFlight = false;
      // All replay is sent before the response; a window still open here is a
      // truncated replay and must not keep gating later state.
      if (replaying) {
        replayingSessions.clear();
        replayCompletedSessions.clear();
      }
      subagents.abandonChildStaging();
      ctx.endRootStaging();
      if (owner.operation === op) owner.operation = undefined;
    };
  }
  /** The load/resume RPC core: openExisting and the retained-intent
   * retry share one path — rollback, auth routing and binding transitions are
   * identical whichever side entered. */
  async function runEstablishment(owner: GenerationOwner, mode: "load" | "resume", sessionId: string): Promise<void> {
    // The sweep at load/resume START — a pre-response
    // child state from the superseded generation never authorizes on the
    // restoring one. Idempotent and a verified no-op on an empty tree.
    // A pinned request-only context survives a NEW restore
    // attempt (still-usable transport) — the sweep settles everything else.
    subagents.invalidateForRecovery(owner, { settleRequestOnly: false });
    // Pre-bind the session id BEFORE the RPC (replay race).
    setBinding({ state: "opening-existing", sessionId, intent: { kind: "historical-open", mode } });
    owner.sessionId = sessionId;
    drainPending(owner);
    const preReplay = reducer.snapshot();
    const preFacts = captureSessionFacts();
    subagents.beginChildStaging(mode === "load"); // Per-child pre-RPC capture
    if (mode === "load") ctx.beginCursorReplay();
    const op = { controller: new AbortController() }; owner.operation = op;
    const ownsOperation = () => owns(owner) && owner.operation === op;
    // The restore staging window — replayed child frames
    // inside it are pre-response observations: historical, pending, grantless.
    // V7: on v2 the replay is per session; the root's window opens here and
    // each announced child's opens with its replayed announcement.
    const replaying = mode === "load" && protocolVersionOf(owner) === 2;
    const closeRestoreWindow = openRestoreWindow(sessionId, replaying, owner, op);
    const attempt = registerRestoreAttempt({
      owner,
      sessionId,
      intent: { kind: "historical-open", mode },
      preReplay,
      preFacts,
      closeWindow: closeRestoreWindow,
    });
    let requestInitialAfterCancel = false;
    const openStartedAt = chatNow(deps);
    chatDebug(deps, owner.identity, `session/${mode} requested (sessionId=${sessionId})`);
    try {
      // The caller (openExisting / retryEstablishment) verified
      // owner.capabilities immediately before entering this shared core.
      const response = await owner.connection!.peer.openSession({
        mode,
        sessionId,
        cwd,
        signal: op.controller.signal,
      });
      if (!ownsOperation()) {
        chatDebug(deps, owner.identity, `session/${mode} response ignored: generation retired or superseded`);
        return;
      }
      chatLog(deps, owner.identity, "info", `session ready (mode=${mode}, sessionId=${sessionId}) in ${chatNow(deps) - openStartedAt}ms`);
      sessionOptionsCache.adoptOpened(owner, response);
      for (const patch of reducer.closeOpenRuns()) emitOp(patch.op);
      reducer.boundary();
      if (mode === "resume") {
        // Empty timeline by contract — the resume notice is the first row.
        emitHostRow({
          type: "notice",
          id: nextRowId("notice"),
          text: messageText("session.earlier-unavailable"),
          tone: "warning",
          subLine: messageText("session.earlier-unavailable-detail"),
        });
      }
    } catch (error) {
      logSessionRpcFailure(owner, mode, error, {
        owned: ownsOperation(),
        op,
        startedAt: openStartedAt,
        reconnectRestore: false,
      });
      if (!ownsOperation()) return;
      const cancelled = op.controller.signal.aborted || isUserCancellation(error);
      // Terminal failures (never the auth-gated retry) pin
      // request-only contexts BEFORE the rollback (live-tree chain).
      if (cancelled || !deps.isAuthIntent(error)) subagents.pinRequestOnlyContexts(owner);
      attempt.rollback();
      // The session was never established, so the id is unbound on
      // every terminal path below — EXCEPT auth-required, where the
      // retained intent keeps it bound for the retry / terminal restore and
      // sends stay blocked through the binding instead.
      if (cancelled) {
        // User-initiated: identical rollback, 11px notice only, no error item.
        owner.sessionId = undefined;
        owner.pendingUpdates = [];
        emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("load.cancelled") });
        setBinding(provisionalBinding());
        transcriptHeld = true; // a new chat from here on
        requestInitialAfterCancel = true;
        return;
      }
      if (deps.isAuthIntent(error)) {
        // Auth owns the failure — the establishment intent is
        // retained, the session id stays bound (a terminal-auth replacement
        // restores the ORIGINAL session), and no prompt is ever replayed.
        // Sends stay blocked through the binding, not the unbound id
        // (mayCreateSession refusing this state upholds it).
        setBinding({ state: "auth-required", sessionId, intent: { kind: "historical-open", mode } });
        routeAuthError(owner, error);
        throw error;
      }
      owner.sessionId = undefined;
      owner.pendingUpdates = [];
      const gone = isSessionGone(error, sessionId);
      if (gone) deps.onSessionGone?.(sessionId); // Prune the local history entry
      emitEstablishmentFailure(
        sessionId,
        { kind: "historical-open", mode },
        gone ? { kind: "gone" } : { kind: "error", error },
        { gone: "session.gone-open", failed: "session.open-failed" },
      );
      throw error;
    } finally {
      if (activeRestore === attempt) activeRestore = undefined;
      closeRestoreWindow();
      if (requestInitialAfterCancel && owns(owner)) sessionOptionsCache.requestInitial(owner, initialOptionsGate);
    }
    // Owned success commits the staged restoration —
    // pending candidates become committed identity and their nodes go
    // current; grants still come only from post-success fresh state.
    subagents.commitRestoration(owner);
    transcriptHeld = true;
    setBinding({ state: "established", sessionId, intent: { kind: "historical-open", mode } });
  }
  function teardown(cancel = false, reason: RetirementReason = "interactive-close"): Promise<void> {
    if (closing) return closing;
    const owner = current;
    settleRestoreForGeneration(owner);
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
        if (notice.key === "queue.cleared-closed") {
          emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("queue.cleared-closed") });
        } else {
          emitHostRow({
            type: "notice",
            id: nextRowId("notice"),
            text: messageText("queue.cleared-next", { count: notice.count }),
          });
        }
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
  /** Reconnect restoration on the fresh connection's own
   * capabilities. Resume keeps the retained transcript; load-only stages a
   * replacement replay committed only on owned success. Failures roll back
   * and become explicit recovery facts — the next prompt never silently
   * creates a different session, and no prompt is ever replayed. */
  async function restoreOnReconnect(
    owner: GenerationOwner,
    plan: Extract<RestorationPlan, { action: "resume" | "load" }>,
  ): Promise<void> {
    // The sweep at load/resume START — see runEstablishment.
    // A pinned request-only context survives a NEW restore
    // attempt (still-usable transport) — see runEstablishment.
    subagents.invalidateForRecovery(owner, { settleRequestOnly: false });
    // Call-site gate: re-check THIS connection's record next to the
    // request sites (the invariant test scans a 30-line window).
    const advertised = plan.action === "resume"
      ? owner.capabilities?.sessionResume === true
      : canReplay(owner.capabilities);
    if (!advertised) return;
    const sessionId = plan.sessionId;
    setBinding({ state: "restoration-required", sessionId, intent: { kind: "reconnect-restore" }, transcript: "retain" });
    owner.sessionId = sessionId; // pre-bind BEFORE the RPC (replay race)
    drainPending(owner);
    const preReplay = reducer.snapshot();
    const preFacts = captureSessionFacts();
    subagents.beginChildStaging(plan.action === "load"); // Per-child pre-RPC capture
    if (plan.action === "load") {
      // The replay builds a FRESH timeline; commit keeps it only on owned
      // success, so the retained transcript is replaced, never duplicated
      // (same-messageId chunks would otherwise append onto retained rows).
      reducer.restore([]);
      ctx.beginCursorReplay();
      subagents.rootDirected.restore([]);
      rootMessageIds.clear();
    }
    const op = { controller: new AbortController() }; owner.operation = op;
    const ownsOperation = () => owns(owner) && owner.operation === op;
    // The restore staging window — resume observations
    // arriving before (and during) the response stage with this attempt.
    const replaying = plan.action === "load" && protocolVersionOf(owner) === 2;
    const closeRestoreWindow = openRestoreWindow(sessionId, replaying, owner, op);
    const attempt = registerRestoreAttempt({
      owner,
      sessionId,
      intent: { kind: "reconnect-restore" },
      preReplay,
      preFacts,
      closeWindow: closeRestoreWindow,
    });
    const restoreStartedAt = chatNow(deps);
    chatDebug(deps, owner.identity, `session/${plan.action} requested (reconnect restore, sessionId=${sessionId})`);
    try {
      const response = await owner.connection!.peer.openSession({
        mode: plan.action,
        sessionId,
        cwd,
        signal: op.controller.signal,
      });
      if (!ownsOperation()) { // aborted/neutralized — the late response dies here
        chatDebug(deps, owner.identity, `session/${plan.action} response ignored: generation retired or superseded`);
        return;
      }
      chatLog(deps, owner.identity, "info", `session ready (mode=${plan.action}, reconnect restore, sessionId=${sessionId}) in ${chatNow(deps) - restoreStartedAt}ms`);
      if (plan.action === "load") {
        // Staged replacement commit: the replayed transcript (merged by
        // messageId identity) replaces the retained one — never duplicated.
        for (const patch of reducer.closeOpenRuns()) emitOp(patch.op);
      }
      reducer.boundary();
      if (plan.action === "resume" && !transcriptHeld) {
        emitHostRow({
          type: "notice",
          id: nextRowId("notice"),
          text: messageText("session.earlier-unavailable"),
          tone: "warning",
          subLine: messageText("session.earlier-unavailable-detail"),
        });
      }
      sessionOptionsCache.adoptOpened(owner, response);
      // Owned success commits the staged restoration before
      // the binding flips — controls enable only from post-success state.
      subagents.commitRestoration(owner);
      transcriptHeld = true;
      setBinding({ state: "established", sessionId, intent: { kind: "reconnect-restore" } });
    } catch (error) {
      logSessionRpcFailure(owner, plan.action, error, {
        owned: ownsOperation(),
        op,
        startedAt: restoreStartedAt,
        reconnectRestore: true,
      });
      if (!ownsOperation()) return;
      const cancelledEarly = op.controller.signal.aborted || isUserCancellation(error);
      // Terminal failures (never the auth-gated retry) pin
      // request-only contexts BEFORE the rollback (live-tree chain).
      if (cancelledEarly || !deps.isAuthIntent(error)) subagents.pinRequestOnlyContexts(owner);
      attempt.rollback();
      const cancelled = cancelledEarly;
      if (cancelled) {
        // An explicit failed restore, so the recovery card offers Retry and
        // New session; an unsettled binding here would block every action.
        owner.sessionId = undefined;
        owner.pendingUpdates = [];
        setBinding({ state: "failed-open", sessionId, reason: "error", intent: { kind: "reconnect-restore" } });
        emitHostRow({ type: "notice", id: nextRowId("notice"), text: messageText("session.restore-cancelled") });
        return;
      }
      if (isSessionGone(error, sessionId)) {
        deps.onSessionGone?.(sessionId); // Prune through the existing callback
        owner.sessionId = undefined;
        owner.pendingUpdates = [];
        emitEstablishmentFailure(
          sessionId,
          { kind: "reconnect-restore" },
          { kind: "gone" },
          { gone: "session.gone-restore", failed: "session.restore-failed" },
        );
        return;
      }
      if (deps.isAuthIntent(error)) {
        // Route to auth; the restore intent is retained (the
        // session id stays bound so the post-auth retry re-runs the original
        // restoration), never a prompt replay and never a silent new session.
        setBinding({ state: "auth-required", sessionId, intent: { kind: "reconnect-restore" } });
        routeAuthError(owner, error);
        return;
      }
      owner.sessionId = undefined;
      owner.pendingUpdates = [];
      emitEstablishmentFailure(
        sessionId,
        { kind: "reconnect-restore" },
        { kind: "error", error },
        { gone: "session.gone-restore", failed: "session.restore-failed" },
      );
    } finally {
      if (activeRestore === attempt) activeRestore = undefined;
      closeRestoreWindow();
    }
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
        && owns(current) && current.sessionId === undefined) {
        sessionOptionsCache.rearmInitial(current, initialOptionsGate);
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
      settleRestoreForGeneration(old);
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
          const plan = planRestoration(init.capabilities, prevSessionId, protocolVersionOf(owner) === 2 || !transcriptHeld);
          if (plan.action !== "none") {
            await restoreOnReconnect(owner, plan);
            return;
          }
          setBinding({ state: "failed-open", sessionId: prevSessionId, reason: "unsupported", intent: { kind: "reconnect-restore" } });
          emitHostRow({
            type: "notice",
            id: nextRowId("notice"),
            text: messageText("session.restore-unsupported"),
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
        return;
      }
      const owner = current;
      if (!owner || !owns(owner) || !owner.connection) {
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
        const plan = planRestoration(
          owner.capabilities ?? { sessionResume: false, loadSession: false },
          sessionId,
          protocolVersionOf(owner) === 2 || !transcriptHeld,
        );
        if (plan.action === "none") {
          setBinding({ state: "failed-open", sessionId, reason: "unsupported", intent });
          const error = new Error("session/load and session/resume are not advertised on this connection");
          logExistingFailure(owner, error);
          throw error;
        }
        if (lifecycle.phase === "auth-required" || lifecycle.phase === "error") {
          setState({ phase: "ready" }, turn); // the live connection is established; the binding gates sends
        }
        await restoreOnReconnect(owner, plan);
        return;
      }
      if (intent.kind !== "historical-open") {
        const error = new Error("no retained establishment intent to retry");
        logExistingFailure(owner, error);
        throw error;
      }
      // historical-open: re-check THIS connection's record next to the
      // request site — the capability gate is never inferred.
      const v2 = protocolVersionOf(owner) === 2;
      const advertised = intent.mode === "load"
        ? canReplay(owner.capabilities)
        : owner.capabilities?.sessionResume === true;
      if (!advertised) {
        setBinding({ state: "failed-open", sessionId, reason: "unsupported", intent });
        const error = new Error(intent.mode === "load"
          ? (v2
            ? "session/resume is not advertised by this connection — the session cannot be reopened"
            : "session/load is not advertised by this connection — the session cannot be reopened")
          : "session/resume is not advertised by this connection — the session cannot be resumed");
        logExistingFailure(owner, error);
        throw error;
      }
      if (lifecycle.phase === "auth-required" || lifecycle.phase === "error") {
        setState({ phase: "ready" }, turn); // the live connection is established; the binding gates sends
      }
      await runEstablishment(owner, intent.mode, sessionId);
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
    restoreInFlight: () => restoreInFlight,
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
    endRestoreInFlight: () => {
      if (!restoreInFlight) return false;
      restoreInFlight = false;
      return true;
    },
    teardown,
    api,
  };
}
