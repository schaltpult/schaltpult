// Brings an existing session back over `session/load` or `session/resume`: when
// the user opens it, and when a reconnect restores it. Both are one `restore`:
// the replay is staged, and it stays only when the agent confirms the session.
// The intent decides which binding is left and what the user reads.

import { provisionalBinding, type BindingIntent, type SessionBinding } from "../connection/sessionBinding.js";
import type { SessionOptionsView, SlashCommandView } from "../domain/acpProjection.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import { messageText } from "../messages/catalog.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { ReplayLog } from "../timeline/replayLog.js";
import type { SessionMetaOp, TimelineItem, TimelineOp, UsageInfo } from "../timeline/types.js";
import { isSessionGone, isUserCancellation } from "../util/errors.js";
import { chatDebug, chatLog, chatNow } from "./chatDebug.js";
import type { ChatAggregateDeps, GenerationOwner } from "./chatTypes.js";
import type { ForkCursors } from "./forkCursors.js";
import type { SessionOptionsCache } from "./sessionOptionsCache.js";

/** The aggregate-level session facts a failed restoration rolls back. */
export type SessionMeta = {
  title: string | undefined;
  usage: UsageInfo | undefined;
  updatedAt: number | undefined;
};

type RestoreIntent = Extract<BindingIntent, { kind: "historical-open" | "reconnect-restore" }>;

export type RestoreRequest = {
  readonly mode: "load" | "resume";
  readonly sessionId: string;
  readonly intent: RestoreIntent;
};

export type RestoreOutcome =
  | { readonly kind: "established" }
  | { readonly kind: "cancelled" }
  /** The generation was retired or a newer attempt took over: nothing to report. */
  | { readonly kind: "superseded" }
  /** The chat already shows it; for the caller that has to report it too. */
  | { readonly kind: "failed"; readonly error: unknown };

export type ChatRestorationCtx = {
  readonly cwd: string;
  readonly deps: ChatAggregateDeps;
  readonly reducer: Pick<ReturnType<typeof createTimelineReducer>, "boundary" | "snapshot" | "closeOpenRuns" | "restore">;
  readonly subagents: Pick<
    SubagentTree,
    "invalidateForRecovery" | "beginStaging" | "endStaging" | "rollbackStaging" | "pinRequestOnlyContexts" | "commitRestoration" | "rootDirected"
  >;
  readonly sessionOptionsCache: Pick<
    SessionOptionsCache,
    "adoptOpened" | "sessionOptions" | "availableCommands" | "setSessionOptions" | "setAvailableCommands"
  >;
  /** The live per-session replay windows (shared sets). */
  readonly replayingSessions: Set<string>;
  readonly replayCompletedSessions: Set<string>;
  readonly rootReplay: ReplayLog;
  readonly cursors: Pick<ForkCursors, "beginReplay" | "rollbackReplay">;
  owns(owner: GenerationOwner): boolean;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  setBinding(next: SessionBinding): void;
  nextRowId(prefix: string): string;
  emitOp(op: TimelineOp | SessionMetaOp): void;
  emitHostRow(item: TimelineItem): void;
  redactAgentText(text: string): string;
  /** The reason part of an error-level log line. */
  failureReason(error: unknown): string;
  drainPending(owner: GenerationOwner): void;
  routeAuthError(owner: GenerationOwner, error: unknown): void;
  /** The aggregate's title/usage/updatedAt. */
  sessionMeta(): SessionMeta;
  restoreSessionMeta(meta: SessionMeta): void;
};

export type ChatRestoration = {
  restore(owner: GenerationOwner, request: RestoreRequest): Promise<RestoreOutcome>;
  /** Ends the attempt that belongs to `owner` at once and puts the old state
   * back: before the generation's crash row, or before a newer generation.
   * Returns what was being restored; undefined when nothing was. */
  abandon(owner: GenerationOwner | undefined): RestoreRequest | undefined;
  /** True while frames may be replayed history: until the response, or until
   * the agent reports the end of the replay. */
  inFlight(): boolean;
  /** `replay_complete`; true when a replay was still open. */
  replayEnded(): boolean;
  /** False only while an existing session was opened and no load/resume of it
   * succeeded: a reconnect then prefers load, on v1 too. */
  transcriptHeld(): boolean;
  /** An existing session is about to be opened; its transcript is not here yet. */
  expectTranscript(): void;
};

type SessionFacts = SessionMeta & {
  commands: SlashCommandView[] | undefined;
  options: SessionOptionsView | undefined;
};

/** One load/resume on the wire and the state it can still take back. */
type Attempt = {
  readonly owner: GenerationOwner;
  readonly request: RestoreRequest;
  replayOpen: boolean;
  /** Idempotent. `discard`: nothing that arrived meanwhile is applied again. */
  rollback(discard: boolean): boolean;
  /** Closes the staging window; a superseded attempt closes nothing. */
  close(): void;
};

export function createChatRestoration(ctx: ChatRestorationCtx): ChatRestoration {
  const { deps, reducer, subagents, sessionOptionsCache, rootReplay, cursors, replayingSessions, replayCompletedSessions, owns, setBinding } = ctx;
  let active: Attempt | undefined;
  let transcriptHeld = true;

  function captureFacts(): SessionFacts {
    return {
      ...ctx.sessionMeta(),
      commands: sessionOptionsCache.availableCommands(),
      options: sessionOptionsCache.sessionOptions(),
    };
  }
  function restoreFacts(facts: SessionFacts): void {
    ctx.restoreSessionMeta(facts);
    // Only this chat's facts: the per-agent caches keep what the agent advertised.
    sessionOptionsCache.setSessionOptions(facts.options);
    sessionOptionsCache.setAvailableCommands(facts.commands);
    const { title } = ctx.sessionMeta();
    if (title !== undefined) deps.onSessionInfo?.({ title });
    deps.onSessionInfo?.({ meta: true });
  }

  /** Captures the state before the request and opens the staging window. Replayed
   * frames inside it are historical: they grant nothing. */
  function begin(owner: GenerationOwner, request: RestoreRequest, op: { controller: AbortController }): Attempt {
    const { mode, sessionId } = request;
    const load = mode === "load";
    const rows = reducer.snapshot();
    const facts = captureFacts();
    subagents.beginStaging(load);
    rootReplay.begin();
    if (load) {
      cursors.beginReplay();
      if (request.intent.kind === "reconnect-restore") {
        // The replay builds the transcript anew, so it replaces the retained
        // rows; it must not append to messages that are already there.
        reducer.restore([]);
        subagents.rootDirected.restore([]);
        rootReplay.forgetMessages();
      }
    }
    // On v2 the replay is per session: the root's window opens here, each
    // subagent's with its replayed announcement.
    const replaying = load && ctx.protocolVersionOf(owner) === 2;
    if (replaying) replayingSessions.add(sessionId);
    let rolledBack = false;
    const attempt: Attempt = {
      owner,
      request,
      replayOpen: true,
      rollback(discard) {
        if (rolledBack || active !== attempt) return false;
        rolledBack = true;
        subagents.rollbackStaging(discard);
        cursors.rollbackReplay();
        if (load) {
          reducer.restore(rows);
          subagents.rootDirected.restore(rows);
          for (const frame of rootReplay.rollback(discard)) frame.apply();
        }
        restoreFacts(facts);
        return true;
      },
      close() {
        if (active !== attempt) return;
        active = undefined;
        // All replay is sent before the response; a window still open here is a
        // truncated replay and must not keep gating later state.
        if (replaying) {
          replayingSessions.clear();
          replayCompletedSessions.clear();
        }
        subagents.endStaging();
        rootReplay.end();
        if (owner.operation === op) owner.operation = undefined;
      },
    };
    active = attempt;
    return attempt;
  }

  function notice(text: string, more: { tone?: "warning" | "error"; subLine?: string } = {}): void {
    ctx.emitHostRow({ type: "notice", id: ctx.nextRowId("notice"), text, ...more });
  }

  /** The agent refused or the user cancelled: the binding and the row that say so. */
  function settleFailure(owner: GenerationOwner, { sessionId, intent }: RestoreRequest, error: unknown, cancelled: boolean): RestoreOutcome {
    const opening = intent.kind === "historical-open";
    // Before the gone check, whose prose match also takes "login session has
    // expired". The session id stays bound: signing in repeats this very
    // restore, and until then the binding blocks every send.
    if (!cancelled && deps.isAuthIntent(error)) {
      setBinding({ state: "auth-required", sessionId, intent });
      ctx.routeAuthError(owner, error);
      return { kind: "failed", error };
    }
    // The session was never established.
    owner.sessionId = undefined;
    owner.pendingUpdates = [];
    if (cancelled) {
      // A cancelled open leaves a new chat. A cancelled reconnect keeps its
      // session, so the recovery card offers Retry and New session.
      setBinding(opening ? provisionalBinding() : { state: "failed-open", sessionId, reason: "error", intent });
      if (opening) transcriptHeld = true;
      notice(messageText(opening ? "load.cancelled" : "session.restore-cancelled"));
      return { kind: "cancelled" };
    }
    if (isSessionGone(error, sessionId)) {
      deps.onSessionGone?.(sessionId); // the local history entry goes
      setBinding({ state: "failed-open", sessionId, reason: "gone", intent });
      notice(messageText(opening ? "session.gone-open" : "session.gone-restore"), { tone: "error" });
    } else {
      const reason = ctx.redactAgentText(error instanceof Error ? error.message : String(error));
      setBinding({ state: "failed-open", sessionId, reason: "error", intent });
      notice(messageText(opening ? "session.open-failed" : "session.restore-failed", { reason }), { tone: "error" });
    }
    return { kind: "failed", error };
  }

  /** The caller checked that this connection advertises `mode`. No prompt is
   * ever repeated, and a failure never becomes a new session. */
  async function restore(owner: GenerationOwner, request: RestoreRequest): Promise<RestoreOutcome> {
    const { mode, sessionId, intent } = request;
    // What the old generation knew of its subagents grants nothing now. A
    // request still pending on this very transport survives.
    subagents.invalidateForRecovery(owner, { settleRequestOnly: false });
    setBinding(intent.kind === "historical-open"
      ? { state: "opening-existing", sessionId, intent }
      : { state: "restoration-required", sessionId, intent, transcript: "retain" });
    owner.sessionId = sessionId; // before the request: the replay can come first
    ctx.drainPending(owner);
    const op = { controller: new AbortController() };
    owner.operation = op;
    const attempt = begin(owner, request, op);
    const ownsOperation = (): boolean => owns(owner) && owner.operation === op;
    const startedAt = chatNow(deps);
    const label = intent.kind === "reconnect-restore" ? "reconnect restore, " : "";
    chatDebug(deps, owner.identity, `session/${mode} requested (${label}sessionId=${sessionId})`);
    try {
      const response = await owner.connection!.peer.openSession({ mode, sessionId, cwd: ctx.cwd, signal: op.controller.signal });
      if (!ownsOperation()) {
        chatDebug(deps, owner.identity, `session/${mode} response ignored: generation retired or superseded`);
        return { kind: "superseded" };
      }
      chatLog(deps, owner.identity, "info", `session ready (mode=${mode}, ${label}sessionId=${sessionId}) in ${chatNow(deps) - startedAt}ms`);
      sessionOptionsCache.adoptOpened(owner, response);
      // What a replay left open is over; after a resume it may still run.
      if (mode === "load") for (const patch of reducer.closeOpenRuns()) ctx.emitOp(patch.op);
      reducer.boundary();
      if (mode === "resume" && !transcriptHeld) {
        notice(messageText("session.earlier-unavailable"), { tone: "warning", subLine: messageText("session.earlier-unavailable-detail") });
      }
    } catch (error) {
      const owned = ownsOperation();
      const cancelled = op.controller.signal.aborted || isUserCancellation(error);
      const terminal = cancelled || !deps.isAuthIntent(error);
      // An error line, unless it was cancelled, needs sign-in or was superseded.
      const loud = owned && !cancelled && terminal;
      chatLog(
        deps,
        owner.identity,
        loud ? "error" : "debug",
        `session/${mode} ${owned ? "failed" : "abandoned (generation retired or superseded)"} (${label}${error instanceof Error ? error.name : typeof error}) after ${chatNow(deps) - startedAt}ms${loud ? ctx.failureReason(error) : ""}`,
      );
      if (!owned) return { kind: "superseded" };
      // Before the rollback: the pins need the live tree.
      if (terminal) subagents.pinRequestOnlyContexts(owner);
      attempt.rollback(false);
      return settleFailure(owner, request, error, cancelled);
    } finally {
      attempt.close();
    }
    // The request slot is free before the binding is published, and a listener
    // that throws cannot roll a good restore back. Subagents go current first:
    // controls appear only from the state after the restore.
    subagents.commitRestoration(owner);
    transcriptHeld = true;
    setBinding({ state: "established", sessionId, intent });
    return { kind: "established" };
  }

  return {
    restore,
    abandon(owner) {
      const attempt = active;
      if (attempt === undefined || attempt.owner !== owner) return undefined;
      const rolledBack = attempt.rollback(true);
      attempt.close();
      return rolledBack ? attempt.request : undefined;
    },
    inFlight: () => active?.replayOpen === true,
    replayEnded() {
      if (active?.replayOpen !== true) return false;
      active.replayOpen = false;
      return true;
    },
    transcriptHeld: () => transcriptHeld,
    expectTranscript: () => { transcriptHeld = false; },
  };
}
