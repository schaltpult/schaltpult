// Protocol port: every agent request the app makes goes through this interface.
// One implementation per negotiated protocol version; nothing
// outside `src/protocol/` touches the SDK's agent context.

import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { InitializeResult } from "../connection/initializeTypes.js";

/** The concrete connection version a definition selects. `auto` has no static
 * answer; `negotiateProtocol` derives per-attempt definitions and only those
 * reach the connection factories. Anything unresolved stays v1 (frozen). */
export function protocolOf(definition: Pick<AgentDefinition, "protocol">): ProtocolVersion {
  return definition.protocol === "v2" ? 2 : 1;
}

/**
 * Protocol-neutral replay gate (V8): v1 advertises `session/load` as
 * `loadSession`; the v2 initialize maps `capabilities.session` onto the same
 * flag because `session/resume` + `replayFrom: {type:"start"}` is its
 * transcript-carrying reopen. Every `loadSession` reader goes through this.
 */
export function canReplay(capabilities: { loadSession: boolean } | undefined): boolean {
  return capabilities?.loadSession === true;
}

/** One initial config option entry; the peers add the `type` their version asks for. */
export type InitialConfigOption = { configId: string; value: string | boolean };

export type NewSessionParams = {
  cwd: string;
  signal?: AbortSignal;
  configOptions?: readonly InitialConfigOption[];
};

export type SessionOptionsParams = { cwd: string; signal?: AbortSignal };

export type SessionOptionsResult = {
  modes?: unknown;
  configOptions?: unknown;
  availableCommands?: unknown;
};

/** `load` replays history, `resume` reattaches without a transcript. */
export type OpenSessionParams = {
  mode: "load" | "resume";
  sessionId: string;
  cwd: string;
  signal?: AbortSignal;
};

/** `cursorId` names the fork point; without one the agent chooses it. */
export type ForkSessionParams = { sessionId: string; cwd: string; cursorId?: string; signal?: AbortSignal };

export type RewindSessionParams = { sessionId: string; cursorId: string; signal?: AbortSignal };

export type ListSessionsParams = { cwd: string; cursor?: string };

/** v1 and v2 send the same `session/list` params: cwd plus the cursor only when present. */
export function listSessionsParams(params: ListSessionsParams): { cwd: string; cursor?: string } {
  return { cwd: params.cwd, ...(params.cursor !== undefined ? { cursor: params.cursor } : {}) };
}

export type PromptParams = {
  sessionId: string;
  prompt: ContentBlock[];
  signal?: AbortSignal;
  /** v2 (D6c): identifies one submission across retries. Never sent on v1. */
  idempotencyKey?: string;
};

/** The response only acknowledges insertion; `completion` names the settle
 * source. v1: "response" (the response's stopReason ends the turn). v2:
 * "state" (an idle `state_update` ends it; `stopReason` is absent). */
export type PromptResult = {
  accepted: { messageId?: string };
  completion: "response" | "state";
  stopReason?: string;
};

export type NewSessionResult = {
  sessionId: string;
  modes?: unknown;
  configOptions?: unknown;
  availableCommands?: unknown;
};

export type SetConfigOptionParams = {
  sessionId: string;
  configId: string;
  signal: AbortSignal;
} & (
  /** `type` discriminator from the option's advertised type. */
  | { valueType?: "id"; value: string }
  | { valueType: "boolean"; value: boolean }
);

/** v2 item cancel: exactly one target. The peer never checks the advertised
 *  marker itself — the aggregate re-reads it from the reducer before sending. */
export type CancelItemParams = { sessionId: string } & (
  | { toolCallId: string; terminalId?: never }
  | { terminalId: string; toolCallId?: never }
);

export type AcpPeer = {
  readonly protocolVersion: ProtocolVersion;
  readonly signal: AbortSignal;
  readonly closed: Promise<void>;
  initialize(): Promise<InitializeResult>;
  newSession(params: NewSessionParams): Promise<NewSessionResult>;
  /** `session/options`: returns the options a new session would start with. */
  sessionOptions(params: SessionOptionsParams): Promise<SessionOptionsResult>;
  openSession(params: OpenSessionParams): Promise<unknown>;
  listSessions(params: ListSessionsParams, signal?: AbortSignal): Promise<unknown>;
  closeSession(sessionId: string): Promise<void>;
  /** `session/fork`: resolves with the new session's id. Callers check
   * `capabilities.sessionFork` first. */
  forkSession(params: ForkSessionParams): Promise<string>;
  /** v2 only: `session/rewind`. The agent stops running work, reports `session_rewound`, then
   * answers. Only for a cursor that advertises `rewind`. */
  rewindSession?(params: RewindSessionParams): Promise<void>;
  /** `session/set_title`: resolves with the title the agent stored, which it may
   * have normalized. Callers check `capabilities.sessionTitle` first. */
  setTitle(sessionId: string, title: string, signal?: AbortSignal): Promise<string>;
  /** `session/delete`. Callers check `capabilities.sessionDelete` first. */
  deleteSession?(sessionId: string, signal?: AbortSignal): Promise<void>;
  prompt(params: PromptParams): Promise<PromptResult>;
  /** `session/cancel` notification; completion is reported by the agent. */
  cancel(sessionId: string): Promise<void>;
  /** V1 modes path only; absent when the peer has no mode concept. */
  setMode?(sessionId: string, modeId: string, signal: AbortSignal): Promise<void>;
  setConfigOption(params: SetConfigOptionParams): Promise<{ configOptions?: unknown }>;
  authenticate(methodId: string, signal?: AbortSignal): Promise<void>;
  /** `auth/status`: read-only. Callers check `capabilities.authStatus` first. */
  authStatus(signal?: AbortSignal): Promise<unknown>;
  /** `quota/status`: read-only. Callers check `capabilities.quota` first. */
  quotaStatus(signal?: AbortSignal): Promise<unknown>;
  /** v1 `logout`, v2 `auth/logout`. Callers check `capabilities.authLogout` first. */
  logout(signal?: AbortSignal): Promise<void>;
  /** v2 only: `tool_call/cancel` / `terminal/cancel` for one advertised item. */
  cancelItem?(params: CancelItemParams): Promise<void>;
  close(error?: Error): void;
};
