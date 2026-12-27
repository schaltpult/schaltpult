// An AcpPeer double that answers every call with an empty success, shared by
// the prompt-delivery and session-options suites.
import type { AcpPeer, PromptResult } from "../../src/protocol/peer.js";
import type { InitializeResult, PeerCapabilities } from "../../src/connection/initializeTypes.js";

const CAPABILITIES: PeerCapabilities = {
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
      capabilities: { ...CAPABILITIES, ...capabilities },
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
