// An AcpPeer double that answers every call with an empty success, shared by
// the prompt-delivery and session-options suites.
import type { AcpPeer, PromptParams, PromptResult } from "../../src/protocol/peer.js";
import type { InitializeResult, PeerCapabilities } from "../../src/connection/initializeTypes.js";
import { deferred, type Deferred } from "./deferred.js";

/** Every capability off/on as the shared fake advertises them; copy before mutating. */
export const BASE_CAPABILITIES: PeerCapabilities = {
  loadSession: true,
  prompt: true,
  mcp: true,
  session: true,
  sessionList: true,
  sessionResume: true,
  sessionClose: true,
  auth: false,
  providers: false,
  nes: false,
  promptImage: true,
  promptAudio: true,
  promptEmbeddedContext: true,
  sessionDelete: false,
  sessionTitle: false,
  sessionFork: false,
  sessionOptions: false,
  authStatus: false,
  authLogout: false, quota: false,
  additionalDirectories: true,
  mcpStdio: true,
  mcpHttp: true,
  heldPromptCancel: false,
};

/** A fresh PeerCapabilities with `overrides` applied. */
export function peerCapabilities(overrides: Partial<PeerCapabilities> = {}): PeerCapabilities {
  return { ...BASE_CAPABILITIES, ...overrides };
}

/** A v1 or v2 peer that never closes and accepts every request. */
export function fakePeer(
  version: 1 | 2,
  overrides: Partial<AcpPeer> = {},
  capabilities: Partial<PeerCapabilities> = {},
): AcpPeer {
  return {
    protocolVersion: version,
    signal: new AbortController().signal,
    closed: new Promise<void>(() => {}),
    initialize: async (): Promise<InitializeResult> => ({
      protocolVersion: version,
      agentInfo: { name: "fake", version: "1" },
      capabilities: peerCapabilities(capabilities),
      authMethods: [],
    }),
    newSession: async () => ({ sessionId: "s1" }),
    sessionOptions: async () => ({}),
    openSession: async () => ({}),
    listSessions: async () => ({ sessions: [] }),
    closeSession: async () => {},
    forkSession: async () => "s1-fork",
    ...(version === 2 ? { rewindSession: async () => {} } : {}),
    setTitle: async (_sessionId, title) => title,
    prompt: async (): Promise<PromptResult> => ({ accepted: {}, completion: "response", stopReason: "end_turn" }),
    cancel: async () => {},
    setConfigOption: async () => ({}),
    authenticate: async () => {},
    authStatus: async () => ({ state: "unknown" }),
    quotaStatus: async () => ({ pools: [] }),
    logout: async () => {},
    close: () => {},
    ...overrides,
  };
}

export type RecordedPrompt = PromptParams & { deferred: Deferred<PromptResult> };

export type PromptRecorder = {
  /** Peer overrides deferring each `prompt` call and recording its params. */
  peerOverrides: { prompt(params: PromptParams): Promise<PromptResult> };
  /** Every prompt in call order; resolve or reject its deferred to settle it. */
  prompts: RecordedPrompt[];
};

/** The deferred-prompt recorder shared by the queue/lifecycle suites. */
export function promptRecorder(): PromptRecorder {
  const prompts: RecordedPrompt[] = [];
  return {
    prompts,
    peerOverrides: {
      prompt(params: PromptParams): Promise<PromptResult> {
        const pending = deferred<PromptResult>();
        prompts.push({ ...params, deferred: pending });
        return pending.promise;
      },
    },
  };
}
