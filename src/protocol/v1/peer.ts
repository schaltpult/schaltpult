// ACP v1 implementation of the protocol port. Every call is the same SDK
// request the call sites made before the seam existed:
// same method, same params, same cancellation options.

import { methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import {
  initializeConnection,
  type ClientProfile,
  type InitializeDeps,
} from "../../connection/connection.js";
import {
  type AcpPeer,
  type NewSessionResult,
  type PromptResult,
} from "../peer.js";
import {
  notifySessionCancel,
  requestAuthStatus,
  requestAuthenticate,
  requestCloseSession,
  requestDeleteSession,
  requestForkSession,
  requestListSessions,
  requestLogout,
  requestNewSession,
  requestQuotaStatus,
  requestSessionOptions,
  requestSetConfigOption,
  requestSetTitle,
} from "../sessionRequests.js";

type V1PeerDeps = InitializeDeps & { clientVersion: string };

const V1_REQUESTS = { mcpServers: true, optionTypeTag: false } as const;
const V1_AUTH = { login: methods.agent.authenticate, logout: methods.agent.logout } as const;

export function createV1Peer(
  conn: ClientConnection,
  profile: ClientProfile | undefined,
  deps: V1PeerDeps,
): AcpPeer {
  return {
    protocolVersion: 1,
    get signal() {
      return conn.signal;
    },
    get closed() {
      return conn.closed;
    },
    initialize: () => initializeConnection(conn, deps, deps.clientVersion, profile),
    newSession: (params): Promise<NewSessionResult> =>
      requestNewSession(conn.agent, methods.agent, params, V1_REQUESTS),
    sessionOptions: (params) => requestSessionOptions(conn.agent, methods.agent, params),
    openSession: (params) =>
      params.mode === "load"
        ? conn.agent.request(
            methods.agent.session.load,
            { sessionId: params.sessionId, cwd: params.cwd, mcpServers: [] },
            { cancellationSignal: params.signal },
          )
        : conn.agent.request(
            methods.agent.session.resume,
            { sessionId: params.sessionId, cwd: params.cwd, mcpServers: [] },
            { cancellationSignal: params.signal },
          ),
    listSessions: (params, signal) => requestListSessions(conn.agent, methods.agent, params, signal),
    closeSession: (sessionId) => requestCloseSession(conn.agent, methods.agent, sessionId),
    forkSession: (params) => requestForkSession(conn.agent, methods.agent, params, V1_REQUESTS),
    setTitle: (sessionId, title, signal) => requestSetTitle(conn.agent, methods.agent, sessionId, title, signal),
    deleteSession: (sessionId, signal) => requestDeleteSession(conn.agent, methods.agent, sessionId, signal),
    prompt: async (params): Promise<PromptResult> => {
      const response = await conn.agent.request(
        methods.agent.session.prompt,
        { sessionId: params.sessionId, prompt: params.prompt },
        { cancellationSignal: params.signal },
      );
      return { accepted: {}, completion: "response", stopReason: response.stopReason };
    },
    cancel: (sessionId) => notifySessionCancel(conn.agent, methods.agent, sessionId),
    setMode: async (sessionId, modeId, signal) => {
      await conn.agent.request(
        methods.agent.session.setMode,
        { sessionId, modeId },
        { cancellationSignal: signal },
      );
    },
    setConfigOption: (params) => requestSetConfigOption(conn.agent, methods.agent, params, V1_REQUESTS),
    authenticate: (methodId, signal) => requestAuthenticate(conn.agent, V1_AUTH, methodId, signal),
    authStatus: (signal) => requestAuthStatus(conn.agent, methods.agent, signal),
    quotaStatus: (signal) => requestQuotaStatus(conn.agent, methods.agent, signal),
    logout: (signal) => requestLogout(conn.agent, V1_AUTH, signal),
    close: (error) => conn.close(error),
  };
}
