// Establishment wiring for the chat lifecycle: spawn, protocol negotiation,
// stderr/crash hooks, telemetry and the failure policy. Owns no lifecycle
// state itself; every fact arrives through the typed ctx.

import { negotiateProtocol, type NegotiateAttempt } from "../protocol/negotiate.js";
import type { ProtocolVersion, NegotiatedProtocol } from "../domain/agentProtocol.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { AuthMethodView, InitializeResult } from "../connection/initializeTypes.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import { lifecycleEvent, type LifecycleState } from "../connection/lifecycle.js";
import { oneLine, prefixLog } from "../util/log.js";
import { isUserCancellation } from "../util/errors.js";
import { messageText } from "../messages/catalog.js";
import { errorMessage } from "../util/errorMessage.js";
import { chatDebug, chatLog, chatNow, chatTag, describeCapabilities } from "./chatDebug.js";
import type { QueueDeliveryLifecycle } from "./queueDelivery.js";
import type { ChatAggregateDeps, ChatHooks, GenerationOwner, LaunchAgentDefinitionResolution } from "./chatTypes.js";
import type { TurnState } from "../domain/turn.js";
import type { ChatDiagnosticKind } from "../subagents/diagnostic.js";
import type { SpawnedAgent } from "../connection/spawnTypes.js";

/** An establishment whose agent definition no longer resolves. */
export class LaunchAgentDefinitionMissing extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "LaunchAgentDefinitionMissing";
  }
}

export function agentErrorEvent(deps: ChatAggregateDeps, owner: GenerationOwner, error: unknown): void {
  deps.telemetry?.event("agent_error", { generation: owner.identity.generation });
  void error; // the error class itself is not a telemetry payload value
}

export type EstablishmentCtx = {
  readonly deps: ChatAggregateDeps;
  readonly cwd: string;
  /** The agent definition captured at construction (the fallback resolution). */
  readonly agentDefinition: AgentDefinition;
  readonly promptDelivery: Pick<QueueDeliveryLifecycle, "scheduleQueueDrain">;
  owns(owner: GenerationOwner): boolean;
  isDisposed(): boolean;
  lifecycle(): LifecycleState;
  turn(): TurnState;
  setState(nextLifecycle: LifecycleState, nextTurn: TurnState): void;
  setBinding(next: SessionBinding): void;
  setAuthMethods(methods: AuthMethodView[]): void;
  setTerminalMethods(methods: AuthMethodView[]): void;
  terminalMethods(): AuthMethodView[];
  setSignInGate(owner: GenerationOwner): void;
  setActiveAgentDefinition(definition: AgentDefinition): void;
  handleCrash(owner: GenerationOwner, stderr: string, exit?: { code: number | null; signal: string | null }): void;
  handleCleanExit(owner: GenerationOwner): void;
  enterCrashed(owner: GenerationOwner, stderr: string): Promise<void> | undefined;
  retainedSessionId(old: GenerationOwner | undefined): string | undefined;
  failureReason(error: unknown): string;
  discardAttempt(owner: GenerationOwner, process: SpawnedAgent, connection: import("./chatTypes.js").ChatConnection): Promise<void>;
  teardown(): Promise<void>;
  hooksFor(owner: GenerationOwner): ChatHooks;
  nextRowId(prefix: string): string;
  emitHostRow(item: import("../timeline/types.js").TimelineItem): void;
  redactAgentText(text: string): string;
  diagnostic(owner: GenerationOwner, kind: ChatDiagnosticKind, text: string): void;
  routeAuthError(owner: GenerationOwner, error: unknown): void;
  onConnected(owner: GenerationOwner): void;
};

export type Establishment = {
  /** `callerLogs`: the caller already logs the thrown failure at error (chatService for start), so it is not repeated here.
   * `survive`: a reconnect failure retires only the failed generation and
   * leaves the chat in the recoverable crashed state, or at the sign-in card,
   * instead of tearing it down. */
  establish(owner: GenerationOwner, callerLogs?: boolean, survive?: boolean): Promise<InitializeResult | undefined>;
};

export function createEstablishment(ctx: EstablishmentCtx): Establishment {
  const { deps, cwd, agentDefinition } = ctx;

  async function establish(owner: GenerationOwner, callerLogs = false, survive = false): Promise<InitializeResult | undefined> {
    if (!ctx.owns(owner)) return;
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
        ctx.setActiveAgentDefinition(definition);
        deps.telemetry?.event("spawn_mechanism", { mechanism: process.mechanism });
        if (!ctx.owns(owner)) {
          void process.kill().catch((error: unknown) => ctx.diagnostic(owner, "cleanup failure", String(error)));
          throw new Error("chat retired during spawn");
        }
        process.onStderrLine((line) => {
          if (!ctx.owns(owner)) { ctx.diagnostic(owner, "stderr", line); return; }
          const text = ctx.redactAgentText(line);
          deps.log.debug(`${chatTag(owner.identity)} agent stderr: ${text}`);
          ctx.emitHostRow({ type: "stderr", id: ctx.nextRowId("stderr"), text });
        });
        process.onCrash((info) => {
          if (owner.process === process) exitText = info.stderr;
          ctx.handleCrash(owner, info.stderr, info);
        });
        process.onCleanExit?.(() => {
          if (owner.process !== process) return;
          exitText = "The agent ended by itself (exit code 0).";
          ctx.handleCleanExit(owner);
        });
        if (!ctx.owns(owner)) {
          void process.kill().catch((error: unknown) => ctx.diagnostic(owner, "cleanup failure", String(error)));
          throw new Error("chat retired before connect");
        }
        const connection = deps.createConnection(process.child, ctx.hooksFor(owner), owner.identity, effective);
        owner.connection = connection;
        return {
          initialize: () => {
            chatDebug(deps, owner.identity, `initialize started (protocol=v${version})`);
            return deps.initialize(connection.peer, negotiated);
          },
          discard: () => ctx.discardAttempt(owner, process, connection),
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
          if (!ctx.owns(owner)) return;
          ctx.emitHostRow({
            type: "notice",
            id: ctx.nextRowId("notice"),
            text: messageText("agent.v1-fallback"),
          });
        },
        log: prefixLog(deps.log, "chatAggregate"),
      });
      if (!ctx.owns(owner)) {
        chatDebug(deps, owner.identity, "establishment abandoned: generation retired during initialize");
        if (survive && !ctx.isDisposed() && exitText !== undefined) {
          throw new Error(oneLine(exitText) || "the agent process exited during initialize");
        }
        return;
      }
      const init = negotiated.init;
      const agent = init.agentInfo;
      // A v1 agent may omit agentInfo.
      const shown = (text: string | undefined): string => ctx.redactAgentText(oneLine(text ?? "?")).slice(0, 80);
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
      ctx.setAuthMethods(init.authMethods);
      ctx.setTerminalMethods((init.authMethods ?? []).filter((method) => method.type === "terminal"));
      owner.capabilities = init.capabilities;
      deps.telemetry?.event("connect_end", { durationMs: chatNow(deps) - startedAt });
      ctx.setState(lifecycleEvent(ctx.lifecycle(), { type: "connectionEstablished" }, deps), ctx.turn());
      if (owner.exitedEarly === true) {
        ctx.handleCleanExit(owner);
        if (survive && !ctx.isDisposed() && exitText !== undefined && !ctx.owns(owner)) {
          throw new Error(oneLine(exitText) || "the agent process exited during initialize");
        }
        return;
      }
      if (ctx.owns(owner)) ctx.onConnected(owner);
      // establish() also arms the drain so items enqueued
      // BEFORE start() (or before a reconnect) deliver on readiness — a
      // no-op when the queue is empty.
      if (ctx.owns(owner)) ctx.promptDelivery.scheduleQueueDrain(owner);
      return init;
    } catch (error) {
      const errorName = error instanceof Error ? error.name : typeof error;
      const quiet = callerLogs || !ctx.owns(owner) || deps.isAuthIntent(error) || isUserCancellation(error);
      chatLog(
        deps,
        owner.identity,
        quiet ? "debug" : "error",
        ctx.owns(owner)
          ? `establishment failed (${errorName}) after ${chatNow(deps) - startedAt}ms${quiet ? "" : ctx.failureReason(error)}`
          : `establishment abandoned: generation retired (${errorName}) after ${chatNow(deps) - startedAt}ms`,
      );
      if (!ctx.owns(owner)) {
        if (survive && !ctx.isDisposed() && exitText !== undefined) throw error;
        return;
      }
      if (survive && deps.isAuthIntent(error) && (ctx.terminalMethods().length > 0 || deps.signInWithoutMethods === true)) {
        ctx.setSignInGate(owner);
        ctx.setAuthMethods(ctx.terminalMethods());
        const sessionId = ctx.retainedSessionId(undefined);
        ctx.setBinding({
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
        const failure = oneLine(errorMessage(error));
        await ctx.enterCrashed(owner, failure)?.catch((cleanup) => ctx.diagnostic(owner, "cleanup failure", String(cleanup)));
        throw error;
      }
      agentErrorEvent(deps, owner, error);
      ctx.setState(lifecycleEvent(ctx.lifecycle(), { type: "errorRaised", error }, deps), ctx.turn());
      if (!ctx.owns(owner)) return;
      await ctx.teardown();
      throw error;
    }
  }

  return { establish };
}
