// The standalone browser sign-in flow (host adapter). One flow per chat,
// owned by the chat's ProjectRuntime and shared by every tab that views it.
// It runs the shared sign-in core (`connection/authFlow.ts`) under the browser
// policy: no terminal seam and no chat close; terminal-type methods become
// manual guidance (shown on the card), agent-type methods call `authenticate`
// on the owning connection, and a successful sign-in retries only the retained
// establishment. This module adds what only the browser card has: the
// `dismissed` overlay, the explicit retry, cancel's re-projection and the
// listener fan-out.

import { createAuthFlowCore } from "../connection/authFlow.js";
import type { AuthFlow, AuthFlowFailure, AuthFlowHandle, AuthFlowPhase } from "../connection/authFlow.js";
import type { AuthMethodView } from "../connection/initializeTypes.js";
import { createEmitter } from "../util/emitter.js";
import type { Log } from "../util/log.js";

/** Browser flow states. `dismissed` is a presentation overlay on a flow whose
 * underlying facts are retained. */
export type StandaloneFlowState = AuthFlowPhase | "dismissed";

/** What the flow needs from the owning chat. Deliberately narrower than the
 * VS Code handle: no reconnect, no close, no retainOnFailure, no terminal seam. */
export type StandaloneAuthHandle = AuthFlowHandle &
  Required<Pick<AuthFlowHandle, "retryEstablishment" | "retainedEstablishment">>;

export type StandaloneAuthDescription = {
  state: StandaloneFlowState;
  /** Selectable ids only: always agent-type methods. */
  methodIds: string[];
  /** Agent-type methods (the one executable path), full views for the card. */
  methods: AuthMethodView[];
  /** Terminal-type methods: manual guidance only, never selectable. */
  terminalMethods: AuthMethodView[];
  failure?: AuthFlowFailure;
  /** Read live from the aggregate on every projection; never cached. */
  retainedEstablishment: boolean;
};

export type StandaloneAuthRetry = "retried" | "no-flow" | "in-flight" | "no-retained-establishment";

export type StandaloneAuthFlow = {
  notifyRpcError(handle: StandaloneAuthHandle, error: unknown): void;
  /** Show the card without a failed request; no method starts by itself. */
  offer(handle: StandaloneAuthHandle): void;
  withdrawOffer(chatId: string): void;
  /** Manual sign-in ends with a reconnect; the new connection raises a card if it still needs one. */
  connectionReplaced(chatId: string): void;
  /** Runs one agent method. False = the id is not selectable on this flow. */
  pick(chatId: string, methodId: string): boolean;
  /** Aborts only the current attempt; the flow (and chat) survive. */
  cancel(chatId: string): void;
  /** Presentation overlay only; the flow facts are retained. */
  dismiss(chatId: string): void;
  open(chatId: string): void;
  /** Explicit retry of the retained establishment; never a prompt replay. */
  retry(chatId: string): StandaloneAuthRetry;
  retire(chatId: string): void;
  describe(chatId: string): StandaloneAuthDescription | undefined;
  state(chatId: string): StandaloneFlowState | undefined;
  subscribe(
    listener: (chatId: string, flow: StandaloneAuthDescription | undefined) => void,
  ): () => void;
  dispose(): void;
};

export type StandaloneAuthDeps = {
  isAuthIntent(error: unknown): boolean;
  log: Log;
};

export function createStandaloneAuthFlow(deps: StandaloneAuthDeps): StandaloneAuthFlow {
  const listeners = createEmitter<[string, StandaloneAuthDescription | undefined]>({
    isolateErrors: (error) => deps.log.warn(`standaloneAuth: flow listener failed: ${String(error)}`),
  });

  const core = createAuthFlowCore(
    {
      isAuthIntent: (error) => deps.isAuthIntent(error),
      log: deps.log,
      logPrefix: "standaloneAuth",
      publish: (chatId, flow) => listeners.emit(chatId, flow && describe(flow)),
    },
    {
      manualGuidance: true,
      onFailure: "keep-card",
      autoRetryAfterSignIn: true,
    },
  );

  function describe(flow: AuthFlow): StandaloneAuthDescription {
    const agent = core.selectable(flow);
    return {
      state: flow.dismissed ? "dismissed" : flow.state,
      methodIds: agent.map((method) => method.id),
      methods: agent,
      terminalMethods: flow.methods.filter((method) => method.type === "terminal"),
      ...(flow.failure !== undefined ? { failure: flow.failure } : {}),
      retainedEstablishment: core.retainedOf(flow),
    };
  }

  const hasAgentMethods = (flow: AuthFlow): boolean => core.selectable(flow).length > 0;

  return {
    notifyRpcError: core.notifyRpcError,
    offer: core.offer,
    withdrawOffer: core.withdrawOffer,
    connectionReplaced(chatId) {
      if (core.flowOf(chatId)?.state === "manual-waiting") core.retire(chatId);
    },

    pick: core.select,

    cancel(chatId) {
      const flow = core.flowOf(chatId);
      if (flow === undefined) return;
      core.releaseAutoRetry(chatId);
      if (flow.offered && flow.state !== "agent-running") {
        core.retire(chatId); // nothing waits for this card
        return;
      }
      switch (flow.state) {
        case "agent-running":
          core.invalidateAttempt(flow);
          flow.state = hasAgentMethods(flow) ? "waiting-pick" : "manual-waiting";
          core.publish(flow);
          return;
        case "auth-failed":
          if (flow.failure === "method-failed" && hasAgentMethods(flow)) {
            flow.state = "waiting-pick";
            flow.failure = undefined;
          }
          core.publish(flow);
          return;
        default:
          // waiting-pick / setup-failed / manual-waiting: re-project the same
          // retryable projection; the flow and the chat survive.
          core.publish(flow);
      }
    },

    dismiss(chatId) {
      const flow = core.flowOf(chatId);
      if (flow === undefined || flow.dismissed) return;
      if (flow.offered && flow.state !== "agent-running") {
        core.retire(chatId);
        return;
      }
      flow.dismissed = true;
      core.publish(flow);
    },

    open(chatId) {
      const flow = core.flowOf(chatId);
      if (flow === undefined || !flow.dismissed) return;
      flow.dismissed = false;
      core.publish(flow);
    },

    retry(chatId) {
      const flow = core.flowOf(chatId);
      if (flow === undefined) return "no-flow";
      if (flow.state === "agent-running") return "in-flight";
      if (!core.retainedOf(flow)) return "no-retained-establishment";
      const attempt = core.beginAttempt(flow);
      core.releaseAutoRetry(chatId);
      flow.failure = undefined;
      flow.state = "agent-running";
      core.publish(flow);
      const failed = (error: unknown, level: "debug" | "error" = "debug"): void => {
        if (!core.settles(flow, attempt)) return;
        deps.log[level](`standaloneAuth: establishment retry failed: ${String(error)}`);
        core.invalidateAttempt(flow);
        flow.state = "auth-failed";
        flow.failure = "establishment-failed";
        core.publish(flow);
      };
      try {
        const retrying = flow.handle.retryEstablishment?.(false);
        if (retrying === undefined) {
          failed(new Error("the handle cannot retry the establishment"), "error");
        } else {
          retrying.then(
            () => {
              if (!core.settles(flow, attempt)) return;
              core.invalidateAttempt(flow);
              core.retireFlow(flow);
            },
            failed,
          );
        }
      } catch (error) {
        failed(error);
      }
      return "retried";
    },

    retire: core.retire,

    describe(chatId) {
      const flow = core.flowOf(chatId);
      return flow === undefined ? undefined : describe(flow);
    },

    state(chatId) {
      const flow = core.flowOf(chatId);
      if (flow === undefined) return undefined;
      return flow.dismissed ? "dismissed" : flow.state;
    },

    subscribe(listener) {
      return listeners.on(listener);
    },

    dispose() {
      core.dispose();
      listeners.clear();
    },
  };
}
