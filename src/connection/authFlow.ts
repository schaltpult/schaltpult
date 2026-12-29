// The shared per-chat sign-in core. One flow per chat, routed from an
// isAuthIntent RPC error. Both hosts run this engine: the VS Code
// controller (`authController.ts`) and the standalone browser flow
// (`server/standaloneAuth.ts`) are thin adapters that pick a policy and
// project the flow to their own card. No vscode, server or DOM imports: every
// host seam (terminal creation, shell env, publishing) is injected.

import type { AuthMethodView } from "./initializeTypes.js";
import type { AuthLifecycleEvent } from "./lifecycle.js";
import type { AgentDefinition } from "./spawnTypes.js";
import { prefixLog, type Log } from "../util/log.js";
import { terminalLaunchReview, type ConfirmTerminalLaunch } from "./terminalLaunchReview.js";

/** Terminal handle (VS Code `window.createTerminal` shape, subset). */
export type AuthTerminal = {
  /** Set once the terminal's process exits; undefined if it was terminated. */
  exitStatus: { code: number } | undefined;
  dispose(): void;
};

/** One interactive auth relaunch: literal argv, never shell-joined. */
export type TerminalLaunch = {
  name: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

/** The injected terminal seam of a host that can relaunch the agent interactively. */
type TerminalSeam = {
  createTerminal(launch: TerminalLaunch): AuthTerminal;
  onDidCloseTerminal(callback: (terminal: AuthTerminal) => void): void;
  captureShellEnv(): NodeJS.ProcessEnv;
  /** Shows what the agent's method adds to the launch. Absent = no review. */
  confirmLaunch?: ConfirmTerminalLaunch;
};

/** What the flow needs from the owning chat. Members only one host uses are optional. */
export type AuthFlowHandle = {
  chatId: string;
  agentDefinition: AgentDefinition;
  cwd: string;
  /** The advertised methods at notification time (parseAuthMethods-guarded). */
  authMethods: AuthMethodView[];
  /** Drives the chat's pure lifecycle machine (auth events only). */
  applyAuthEvent(event: AuthLifecycleEvent): void;
  /** Agent-type: `authenticate(methodId)` on the chat's own connection. */
  authenticate(methodId: string): Promise<void>;
  /** Retry the retained read-only establishment after an agent-type success
   * or on an explicit retry; never a prompt replay, never session/new. Absent =
   * nothing was retained. `auto` names the call kind (true = the single post-auth
   * retry this core guards) for observers; the chat itself ignores it. */
  retryEstablishment?(auto?: boolean): Promise<void>;
  /** The single retention predicate (AE-retainedEstablishment). */
  retainedEstablishment?(): boolean;
  /** Terminal-type: retire the pre-auth connection/process, respawn + initialize once. */
  reconnect?(): Promise<void>;
  /** A cancelled/failed flow keeps the existing context (tab, transcript,
   * retained establishment) instead of closing the chat. */
  retainOnFailure?(): boolean;
  /** Failure path: registry.close(chatId), closes only this chat. */
  close?(): Promise<void>;
};

/** The complete handle the chat service builds for both hosts. */
export type ChatAuthHandle = AuthFlowHandle &
  Required<
    Pick<
      AuthFlowHandle,
      "retryEstablishment" | "retainedEstablishment" | "reconnect" | "retainOnFailure" | "close"
    >
  >;

/** Flow states. `dismissed` is a browser presentation overlay, not a state. */
export type AuthFlowPhase =
  | "waiting-pick"
  | "agent-running"
  | "terminal-waiting"
  | "manual-waiting"
  | "setup-failed"
  | "auth-failed";

export type AuthFlowFailure = "method-failed" | "establishment-failed";

/** The per-host choices of the engine, named once at construction. */
type AuthFlowPolicy = {
  /** Present: terminal-type methods relaunch the agent in a terminal and reconnect on exit 0. */
  terminal?: TerminalSeam;
  /** True: terminal-type methods are manual guidance only, never selectable, and an agent
   * that lists no method still gets a card: sign in with its own CLI, then reconnect. */
  manualGuidance: boolean;
  /**
   * "close-unless-retained": a failed or cancelled flow retires and closes the
   * chat unless it retains an establishment. "keep-card": the flow survives as
   * an `auth-failed` card and the chat is never closed.
   */
  onFailure: "close-unless-retained" | "keep-card";
  /**
   * "fail-unless-retained": cancelling a running flow applies the failure
   * outcome; a waiting-pick or offered flow just retires.
   * "reset-attempt": cancelling aborts only the current attempt and re-projects
   * the same retryable flow; an offered flow retires.
   */
  cancel: "fail-unless-retained" | "reset-attempt";
  /**
   * The single automatic establishment retry after an agent sign-in, guarded
   * once here. True: issued once per flow, only for a retained establishment,
   * and while spent a repeated auth-required error waits for an explicit pick,
   * cancel or retry (a sticky gate must never loop authenticate -> retry ->
   * auth-required). False: never.
   */
  autoRetryAfterSignIn: boolean;
};

type AuthAttempt = { cancelled: boolean };

export type AuthFlow = {
  handle: AuthFlowHandle;
  state: AuthFlowPhase;
  methods: AuthMethodView[];
  terminal?: AuthTerminal;
  failure?: AuthFlowFailure;
  /** Browser overlay: the card is hidden, the facts are retained. */
  dismissed: boolean;
  /** Raised without a failed request: nothing starts by itself, a failure keeps the
   * card, and closing the card never touches the chat. */
  offered: boolean;
  attempt?: AuthAttempt;
};

type AuthFlowDeps = {
  isAuthIntent(error: unknown): boolean;
  log: Log;
  /** Log line prefix naming the host adapter. */
  logPrefix: string;
  /** Card updates: flow create/state change (the flow) and retire (undefined). */
  publish(chatId: string, flow: AuthFlow | undefined): void;
};

type AuthFlowCore = {
  /** Aggregate RPC-error hook: begins (or, on keep-card, refreshes) a flow. */
  notifyRpcError(handle: AuthFlowHandle, error: unknown): void;
  /** Show the card without a failed request, or reopen the one that exists. */
  offer(handle: AuthFlowHandle): void;
  /** Retire a flow that `offer` raised, unless an attempt is running. */
  withdrawOffer(chatId: string): void;
  /** Runs one selectable method. False = not selectable on this flow now. */
  select(chatId: string, methodId: string): boolean;
  /** Cancel transition under the policy's `cancel` mode. */
  cancel(chatId: string): void;
  /** Synchronous authority revocation; never closes the chat or settles auth. */
  retire(chatId: string): void;
  /** The flow's current facts; absent when no flow exists for this chat. */
  describe(chatId: string): AuthFlow | undefined;
  /** Methods the card can run: all of them, or agent-type only under manual guidance. */
  selectable(flow: AuthFlow): AuthMethodView[];
  retainedOf(flow: AuthFlow): boolean;
  /** Browser overlay: hide the card without discarding the flow's facts. */
  dismiss(chatId: string): void;
  /** Browser overlay: show a dismissed card again. */
  open(chatId: string): void;
  /** Explicit retry of the retained establishment; never a prompt replay. */
  retry(chatId: string): AuthFlowRetryOutcome;
  dispose(): void;
};

export type AuthFlowRetryOutcome = "retried" | "no-flow" | "in-flight" | "no-retained-establishment";

export function createAuthFlowCore(deps: AuthFlowDeps, policy: AuthFlowPolicy): AuthFlowCore {
  const flows = new Map<string, AuthFlow>();
  // Per chat sticky gate: set when the single post-success auto retry is issued;
  // guards both the auto-start and a second automatic retry until an explicit
  // pick, cancel, retry or retire re-arms it.
  const autoRetrySpent = new Set<string>();
  // Synchronous completion scopes only; reentrant retirement revokes follow-up actions.
  const completing = new Map<string, { revoked: boolean }>();
  const keepCard = policy.onFailure === "keep-card";
  const log = prefixLog(deps.log, deps.logPrefix);

  const owns = (flow: AuthFlow): boolean => flows.get(flow.handle.chatId) === flow;
  const revoked = (chatId: string): boolean => completing.get(chatId)?.revoked === true;

  function selectable(flow: AuthFlow): AuthMethodView[] {
    return policy.manualGuidance ? flow.methods.filter((method) => method.type === "agent") : flow.methods;
  }

  function publish(flow: AuthFlow): void {
    deps.publish(flow.handle.chatId, flow);
  }

  function retainedOf(flow: AuthFlow): boolean {
    try {
      return flow.handle.retainedEstablishment?.() === true;
    } catch (error) {
      log.warn(`retained-establishment probe failed: ${String(error)}`);
      return false;
    }
  }

  function beginAttempt(flow: AuthFlow): AuthAttempt {
    const attempt: AuthAttempt = { cancelled: false };
    flow.attempt = attempt;
    return attempt;
  }

  function invalidateAttempt(flow: AuthFlow): void {
    if (flow.attempt !== undefined) flow.attempt.cancelled = true;
    flow.attempt = undefined;
  }

  const settles = (flow: AuthFlow, attempt: AuthAttempt): boolean =>
    owns(flow) && flow.attempt === attempt && !attempt.cancelled;

  function retireFlow(flow: AuthFlow, after?: () => void): void {
    if (!owns(flow)) return;
    const id = flow.handle.chatId;
    flows.delete(id);
    invalidateAttempt(flow);
    const terminal = flow.terminal;
    flow.terminal = undefined;
    const completion = { revoked: false };
    completing.set(id, completion);
    try {
      terminal?.dispose();
      deps.publish(id, undefined);
      if (!completion.revoked) after?.();
    } finally {
      if (completing.get(id) === completion) completing.delete(id);
    }
  }

  function retire(chatId: string): void {
    const completion = completing.get(chatId);
    if (completion !== undefined) completion.revoked = true;
    const flow = flows.get(chatId);
    if (flow !== undefined) retireFlow(flow);
    autoRetrySpent.delete(chatId);
  }

  /** close-unless-retained outcome of a retired flow. */
  function failChat(flow: AuthFlow): void {
    const id = flow.handle.chatId;
    if (revoked(id)) return;
    // Asked first: the failure itself moves the binding on to its recovery state.
    const retained = flow.handle.retainOnFailure?.() === true;
    flow.handle.applyAuthEvent({ type: "authFailed" });
    if (revoked(id)) return;
    if (retained) {
      // The auth failure leaves an inspectable, retryable recovery state:
      // the existing context is never destroyed by the cancel.
      log.error("auth flow failed — context retained for recovery");
      return;
    }
    flow.handle.close?.().catch((e) => log.error(`chat close failed: ${String(e)}`));
  }

  function fail(flow: AuthFlow): void {
    retireFlow(flow, () => failChat(flow));
  }

  /** A setup-acquisition/notification throw settles the still-owned flow into
   * an explicit retry/cancel card, never an eternal waiting state, never an
   * unconditional chat close. Reentrant retirement inside the throwing seam
   * already removed ownership; the guard makes it inert. */
  function setupFailed(flow: AuthFlow, error: unknown): void {
    // VS Code logs every setup throw; the browser only one that still owns its flow.
    if (!keepCard || owns(flow)) log.error(`auth setup failed: ${String(error)}`);
    if (!owns(flow)) return;
    invalidateAttempt(flow);
    const terminal = flow.terminal;
    flow.terminal = undefined;
    flow.state = "setup-failed";
    try {
      terminal?.dispose();
    } catch (e) {
      log.error(`partial terminal cleanup failed: ${String(e)}`);
    }
    publish(flow);
  }

  /** A failed automatic retry projects the retained establishment failure (keep-card);
   * a newer flow (the auth-required notification) wins over this continuation. */
  function autoRetryFailed(flow: AuthFlow, error: unknown): void {
    log.debug(`establishment retry failed: ${String(error)}`);
    if (!keepCard) return;
    const chatId = flow.handle.chatId;
    if (flows.has(chatId)) return;
    const current: AuthFlow = {
      handle: flow.handle,
      state: "auth-failed",
      methods: flow.methods,
      failure: "establishment-failed",
      dismissed: false,
      offered: false,
    };
    flows.set(chatId, current);
    publish(current);
  }

  /** The single automatic establishment retry after an agent sign-in: the one guard. */
  function autoRetryAfterSignIn(flow: AuthFlow): void {
    const chatId = flow.handle.chatId;
    if (!policy.autoRetryAfterSignIn || autoRetrySpent.has(chatId)) return;
    if (!retainedOf(flow)) return; // session/new-gated first send: nothing to retry
    autoRetrySpent.add(chatId);
    try {
      flow.handle.retryEstablishment?.(true).catch((error) => autoRetryFailed(flow, error));
    } catch (error) {
      autoRetryFailed(flow, error);
    }
  }

  const attemptRunning = (flow: AuthFlow): boolean =>
    flow.state === "agent-running" || flow.state === "terminal-waiting";

  /** A request may have failed with auth-required after an offered attempt began;
   * its lifecycle must then take the sign-in result too. A no-op otherwise. */
  function rejoinLifecycle(flow: AuthFlow): void {
    if (flow.offered) flow.handle.applyAuthEvent({ type: "authInitiated" });
  }

  function agentSucceeded(flow: AuthFlow): void {
    const id = flow.handle.chatId;
    rejoinLifecycle(flow);
    if (keepCard) {
      // The card's flow settles the chat while it still exists, then retires.
      flow.handle.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
      invalidateAttempt(flow);
      retireFlow(flow, () => autoRetryAfterSignIn(flow));
      return;
    }
    retireFlow(flow, () => {
      flow.handle.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
      if (revoked(id)) return;
      autoRetryAfterSignIn(flow);
    });
  }

  function agentFailed(flow: AuthFlow, error: unknown): void {
    if (keepCard || flow.offered) {
      flow.handle.applyAuthEvent({ type: "authFailed" });
      if (!owns(flow)) return;
      log.error(`authenticate failed: ${String(error)}`);
      invalidateAttempt(flow);
      flow.state = "auth-failed";
      flow.failure = "method-failed";
      publish(flow);
      return;
    }
    log.error(`authenticate failed: ${String(error)}`);
    fail(flow);
  }

  function runAgentMethod(flow: AuthFlow, method: AuthMethodView): void {
    const attempt = beginAttempt(flow);
    flow.state = "agent-running";
    flow.failure = undefined;
    publish(flow);
    if (!settles(flow, attempt)) return;
    // The flow owns attempt settlement, so a cancelled or retired attempt
    // never applies a lifecycle result to the chat.
    flow.handle.applyAuthEvent({ type: "authInitiated" });
    if (!settles(flow, attempt)) return;
    flow.handle
      .authenticate(method.id)
      .then(() => {
        if (!settles(flow, attempt)) return; // retired or cancelled attempt
        agentSucceeded(flow);
      })
      .catch((error) => {
        if (!settles(flow, attempt)) return;
        agentFailed(flow, error);
      });
  }

  function runTerminalMethod(flow: AuthFlow, method: AuthMethodView, seam: TerminalSeam): void {
    flow.state = "terminal-waiting";
    const { agentDefinition } = flow.handle;
    const review = seam.confirmLaunch === undefined
      ? undefined
      : terminalLaunchReview(agentDefinition.displayName ?? agentDefinition.command, method);
    if (review === undefined || seam.confirmLaunch === undefined) {
      launchTerminal(flow, method, seam);
      return;
    }
    const attempt = beginAttempt(flow);
    publish(flow);
    if (!settles(flow, attempt)) return;
    seam.confirmLaunch(review).then(
      (confirmed) => {
        if (!settles(flow, attempt)) return;
        invalidateAttempt(flow);
        if (confirmed) {
          launchTerminal(flow, method, seam);
          return;
        }
        // Declined: nothing ran, so the card offers the methods again.
        flow.state = "waiting-pick";
        publish(flow);
      },
    ).catch((error) => {
      if (owns(flow)) setupFailed(flow, error);
    });
  }

  function launchTerminal(flow: AuthFlow, method: AuthMethodView, seam: TerminalSeam): void {
    const { agentDefinition } = flow.handle;
    const shellEnv = seam.captureShellEnv();
    const baseEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(shellEnv)) {
      if (value !== undefined) baseEnv[key] = value;
    }
    const env: Record<string, string> = {
      ...baseEnv,
      ...(agentDefinition.env ?? {}),
      ...(method.env ?? {}), // method vars override, last (never logged)
    };
    const args = [...(agentDefinition.args ?? []), ...(method.args ?? [])]; // appended elements
    if (!owns(flow)) return;
    flow.handle.applyAuthEvent({ type: "authInitiated" });
    if (!owns(flow)) return;
    const terminal = seam.createTerminal({
      name: `${agentDefinition.displayName ?? agentDefinition.command} (sign in)`,
      cwd: flow.handle.cwd,
      command: agentDefinition.command,
      args,
      env,
    });
    if (!owns(flow)) {
      terminal.dispose();
      return;
    }
    flow.terminal = terminal;
    publish(flow);
  }

  function runMethod(flow: AuthFlow, method: AuthMethodView): void {
    if (!owns(flow)) return;
    // Every synchronous setup step (notification, env capture, terminal
    // acquisition) is guarded: a throw settles the flow explicitly instead of
    // stranding a waiting card with no terminal behind it.
    try {
      if (method.type === "agent") {
        runAgentMethod(flow, method);
      } else if (policy.terminal !== undefined) {
        runTerminalMethod(flow, method, policy.terminal);
      }
    } catch (error) {
      setupFailed(flow, error);
    }
  }

  function startFlow(handle: AuthFlowHandle, offered: boolean): void {
    const chatId = handle.chatId;
    const methods = handle.authMethods;
    if (methods.length === 0 && !policy.manualGuidance) {
      // No advertised methods: surface the error plainly, never a card loop.
      log.warn("authentication required, agent advertised no authMethods");
      return;
    }
    const flow: AuthFlow = { handle, state: "waiting-pick", methods, dismissed: false, offered };
    flows.set(chatId, flow);
    // Ownership is published before any notification; a throwing
    // notification settles the owned flow instead of stranding it.
    try {
      const runnable = selectable(flow);
      if (runnable.length === 0) flow.state = "manual-waiting";
      publish(flow);
      // Exactly one runnable method starts immediately; a sticky gate after the
      // automatic retry waits for an explicit pick instead.
      if (!offered && runnable.length === 1 && !autoRetrySpent.has(chatId)) runMethod(flow, runnable[0]!);
    } catch (error) {
      setupFailed(flow, error);
    }
  }

  function refreshFlow(flow: AuthFlow, handle: AuthFlowHandle): void {
    flow.handle = handle;
    flow.methods = handle.authMethods;
    flow.failure = undefined;
    flow.state = selectable(flow).length > 0 ? "waiting-pick" : "manual-waiting";
    publish(flow);
  }

  policy.terminal?.onDidCloseTerminal((terminal) => {
    for (const flow of [...flows.values()]) {
      if (flow.state !== "terminal-waiting" || flow.terminal !== terminal) continue;
      // Capture the exit status BEFORE disposing.
      const code = terminal.exitStatus?.code;
      if (code !== 0 && flow.offered) {
        log.error(`terminal sign-in failed (exit ${code ?? "terminated"})`);
        flow.terminal = undefined;
        flow.handle.applyAuthEvent({ type: "authFailed" });
        if (!owns(flow)) return;
        flow.state = "auth-failed";
        publish(flow);
        return;
      }
      retireFlow(flow, () => {
        if (code === 0) {
          rejoinLifecycle(flow);
          flow.handle.applyAuthEvent({ type: "authSucceeded", freshConnection: true });
          if (revoked(flow.handle.chatId)) return;
          flow.handle.reconnect?.().catch((e) => {
            log.debug(`post-auth reconnect failed: ${String(e)}`);
          });
        } else {
          log.error(`terminal sign-in failed (exit ${code ?? "terminated"})`);
          failChat(flow);
        }
      });
      return;
    }
  });

  return {
    notifyRpcError(handle, error) {
      if (!deps.isAuthIntent(error)) return;
      const existing = flows.get(handle.chatId);
      if (existing !== undefined) {
        // A request now really failed: the offered card becomes its card.
        if (existing.offered && !attemptRunning(existing)) {
          existing.offered = false;
          refreshFlow(existing, handle);
          return;
        }
        // A kept card meets a repeated notification: it updates the SAME flow,
        // never a competitor, and an in-flight attempt owns its own settlement.
        // Otherwise a flow is already running: no restart.
        if (!keepCard || existing.state === "agent-running") return;
        refreshFlow(existing, handle);
        return;
      }
      if (completing.has(handle.chatId)) return; // retirement in progress
      startFlow(handle, false);
    },

    offer(handle) {
      const existing = flows.get(handle.chatId);
      if (existing !== undefined) {
        if (!existing.dismissed) return;
        existing.dismissed = false;
        publish(existing);
        return;
      }
      if (completing.has(handle.chatId)) return;
      // The chat works without this card, so no outcome of it may close the chat.
      startFlow({ ...handle, retainOnFailure: () => true }, true);
    },

    withdrawOffer(chatId) {
      const flow = flows.get(chatId);
      if (flow !== undefined && flow.offered && !attemptRunning(flow)) retireFlow(flow);
    },

    select(chatId, methodId) {
      const flow = flows.get(chatId);
      // setup-failed keeps the methods for an explicit retry.
      if (flow === undefined || flow.state === "agent-running" || flow.state === "terminal-waiting") return false;
      const method = selectable(flow).find((candidate) => candidate.id === methodId);
      if (method === undefined) return false;
      autoRetrySpent.delete(chatId);
      flow.failure = undefined;
      runMethod(flow, method);
      return true;
    },

    cancel(chatId) {
      const flow = flows.get(chatId);
      if (flow === undefined) return;
      autoRetrySpent.delete(chatId);
      if (policy.cancel === "fail-unless-retained") {
        const running = attemptRunning(flow);
        if (flow.state === "waiting-pick" || (flow.offered && !running)) {
          retire(chatId);
          return;
        }
        // Cancellation of a running flow = auth failure; after a setup failure
        // no terminal is running, so the same explicit outcome applies without
        // a disposal race.
        fail(flow);
        return;
      }
      if (flow.offered && flow.state !== "agent-running") {
        retire(chatId); // nothing waits for this card
        return;
      }
      switch (flow.state) {
        case "agent-running":
          invalidateAttempt(flow);
          flow.state = selectable(flow).length > 0 ? "waiting-pick" : "manual-waiting";
          publish(flow);
          return;
        case "auth-failed":
          if (flow.failure === "method-failed" && selectable(flow).length > 0) {
            flow.state = "waiting-pick";
            flow.failure = undefined;
          }
          publish(flow);
          return;
        default:
          // waiting-pick / setup-failed / manual-waiting: re-project the same
          // retryable projection; the flow and the chat survive.
          publish(flow);
      }
    },

    retire,
    describe: (chatId) => flows.get(chatId),
    selectable,
    retainedOf,

    dismiss(chatId) {
      const flow = flows.get(chatId);
      if (flow === undefined || flow.dismissed) return;
      if (flow.offered && flow.state !== "agent-running") {
        retire(chatId);
        return;
      }
      flow.dismissed = true;
      publish(flow);
    },

    open(chatId) {
      const flow = flows.get(chatId);
      if (flow === undefined || !flow.dismissed) return;
      flow.dismissed = false;
      publish(flow);
    },

    retry(chatId) {
      const flow = flows.get(chatId);
      if (flow === undefined) return "no-flow";
      if (flow.state === "agent-running") return "in-flight";
      if (!retainedOf(flow)) return "no-retained-establishment";
      const attempt = beginAttempt(flow);
      autoRetrySpent.delete(chatId);
      flow.failure = undefined;
      flow.state = "agent-running";
      publish(flow);
      const failed = (error: unknown, level: "debug" | "error" = "debug"): void => {
        if (!settles(flow, attempt)) return;
        log[level](`establishment retry failed: ${String(error)}`);
        invalidateAttempt(flow);
        flow.state = "auth-failed";
        flow.failure = "establishment-failed";
        publish(flow);
      };
      try {
        const retrying = flow.handle.retryEstablishment?.(false);
        if (retrying === undefined) {
          failed(new Error("the handle cannot retry the establishment"), "error");
        } else {
          retrying.then(
            () => {
              if (!settles(flow, attempt)) return;
              invalidateAttempt(flow);
              retireFlow(flow);
            },
            failed,
          );
        }
      } catch (error) {
        failed(error);
      }
      return "retried";
    },

    dispose() {
      for (const flow of [...flows.values()]) retireFlow(flow);
      completing.clear();
    },
  };
}
