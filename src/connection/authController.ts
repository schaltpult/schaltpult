// Auth engine (VS Code host adapter): the shared sign-in core (`authFlow.ts`)
// under the VS Code policy. Agent-type methods call `authenticate` on the
// chat's own connection; terminal-type methods relaunch the configured agent
// in a named interactive terminal and reconnect on exit 0; a failed flow
// closes the chat unless it retains an establishment. All VS Code seams
// (terminal creation/close events, shell env) are injected; env values are
// never logged.

import { createAuthFlowCore } from "./authFlow.js";
import type { AuthFlow, AuthFlowHandle, AuthFlowPhase, AuthTerminal, TerminalLaunch } from "./authFlow.js";
import type { ConfirmTerminalLaunch } from "./terminalLaunchReview.js";
import type { Log } from "../util/log.js";

/** What the controller needs from the owning chat. */
export type AuthChatHandle = AuthFlowHandle & Required<Pick<AuthFlowHandle, "reconnect" | "close">>;

type AuthControllerDeps = {
  isAuthIntent(error: unknown): boolean;
  log: Log;
  createTerminal(launch: TerminalLaunch): AuthTerminal;
  onDidCloseTerminal(callback: (terminal: AuthTerminal) => void): void;
  captureShellEnv(): NodeJS.ProcessEnv;
  /** Asks before a terminal method that adds arguments or variables runs. */
  confirmLaunch?: ConfirmTerminalLaunch;
  /** Card updates: fired on flow create/state change/retire (undefined). */
  onFlowChange?(
    chatId: string,
    flow: { state: AuthFlowPhase; methodIds: string[] } | undefined,
  ): void;
};

export type AuthController = {
  /** Aggregate RPC-error hook: begins a flow when the error is auth-required. */
  notifyRpcError(chat: AuthChatHandle, error: unknown): void;
  /** Show the card without a failed request; no method starts by itself. */
  offer(chat: AuthChatHandle): void;
  withdrawOffer(chatId: string): void;
  /** User picked a method from the card. */
  selectMethod(chatId: string, methodId: string): void;
  /** Card Cancel: aborts a running flow (closing the chat) or clears a pick. */
  cancel(chatId: string): void;
  /** Synchronous authority revocation; never closes the chat or settles auth. */
  retire(chatId: string): void;
  state(chatId: string): AuthFlowPhase | undefined;
  /** Current flow snapshot for the auth card. */
  describe(chatId: string): { state: AuthFlowPhase; methodIds: string[] } | undefined;
};

const project = (flow: AuthFlow): { state: AuthFlowPhase; methodIds: string[] } => ({
  state: flow.state,
  methodIds: flow.methods.map((method) => method.id),
});

export function createAuthController(deps: AuthControllerDeps): AuthController {
  const core = createAuthFlowCore(
    {
      isAuthIntent: (error) => deps.isAuthIntent(error),
      log: deps.log,
      logPrefix: "authController",
      publish: (chatId, flow) => deps.onFlowChange?.(chatId, flow && project(flow)),
    },
    {
      terminal: {
        createTerminal: (launch) => deps.createTerminal(launch),
        onDidCloseTerminal: (callback) => deps.onDidCloseTerminal(callback),
        captureShellEnv: () => deps.captureShellEnv(),
        ...(deps.confirmLaunch !== undefined ? { confirmLaunch: deps.confirmLaunch } : {}),
      },
      manualGuidance: false,
      onFailure: "close-unless-retained",
      cancel: "fail-unless-retained",
      autoRetryAfterSignIn: true,
    },
  );

  return {
    notifyRpcError: core.notifyRpcError,
    offer: core.offer,
    withdrawOffer: core.withdrawOffer,

    selectMethod(chatId, methodId) {
      core.select(chatId, methodId);
    },

    cancel: core.cancel,

    retire: core.retire,

    state(chatId) {
      return core.describe(chatId)?.state;
    },

    describe(chatId) {
      const flow = core.describe(chatId);
      return flow ? project(flow) : undefined;
    },
  };
}
