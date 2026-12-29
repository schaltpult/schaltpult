// ACP v2 implementation of the protocol port. Requests go
// through the v2 SDK client context; the session/update and client request
// handlers live in ./handlers.ts. `prompt` resolves at insertion, never at
// turn completion: completion is an idle `state_update`.

import {
  methods,
  type ClientConnection,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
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
import {
  initializeConnectionV2,
  type V2ClientProfile,
  type V2InitializeDeps,
} from "./initialize.js";

type V2PeerDeps = V2InitializeDeps & { clientVersion: string };

const V2_REQUESTS = { mcpServers: false, optionTypeTag: true } as const;
const V2_AUTH = { login: methods.agent.auth.login, logout: methods.agent.auth.logout } as const;

export function createV2Peer(
  conn: ClientConnection,
  profile: V2ClientProfile,
  deps: V2PeerDeps,
): AcpPeer {
  /** `session/delete` cannot be undone, so the port checks the marker again. */
  let sessionDelete = false;
  const peer: AcpPeer = {
    protocolVersion: 2,
    get signal() {
      return conn.signal;
    },
    get closed() {
      return conn.closed;
    },
    initialize: async () => {
      const result = await initializeConnectionV2(conn, deps, profile);
      sessionDelete = result.capabilities.sessionDelete === true;
      return result;
    },
    newSession: async (params): Promise<NewSessionResult> => {
      // No `mcpServers` field at all.
      const response = await requestNewSession(conn.agent, methods.agent, params, V2_REQUESTS);
      return {
        sessionId: response.sessionId,
        ...(response.configOptions !== undefined ? { configOptions: response.configOptions } : {}),
        ...(response.availableCommands !== undefined ? { availableCommands: response.availableCommands } : {}),
      };
    },
    sessionOptions: (params) => requestSessionOptions(conn.agent, methods.agent, params),
    openSession: (params) =>
      conn.agent.request(
        methods.agent.session.resume,
        {
          sessionId: params.sessionId,
          cwd: params.cwd,
          ...(params.mode === "load" ? { replayFrom: { type: "start" as const } } : {}),
        },
        { cancellationSignal: params.signal },
      ),
    listSessions: (params, signal) => requestListSessions(conn.agent, methods.agent, params, signal),
    closeSession: (sessionId) => requestCloseSession(conn.agent, methods.agent, sessionId),
    forkSession: (params) => requestForkSession(conn.agent, methods.agent, params, V2_REQUESTS),
    rewindSession: async ({ sessionId, cursorId, signal }) => {
      await conn.agent.request(methods.agent.session.rewind, { sessionId, cursorId }, { cancellationSignal: signal });
    },
    setTitle: (sessionId, title, signal) => requestSetTitle(conn.agent, methods.agent, sessionId, title, signal),
    prompt: async (params): Promise<PromptResult> => {
      const response = await conn.agent.request(
        methods.agent.session.prompt,
        {
          sessionId: params.sessionId,
          prompt: params.prompt,
          ...(params.idempotencyKey !== undefined ? { idempotencyKey: params.idempotencyKey } : {}),
        },
        { cancellationSignal: params.signal },
      );
      return { accepted: { messageId: response.messageId }, completion: "state" };
    },
    cancel: (sessionId) => notifySessionCancel(conn.agent, methods.agent, sessionId),
    setConfigOption: (params) => requestSetConfigOption(conn.agent, methods.agent, params, V2_REQUESTS),
    authenticate: (methodId, signal) => requestAuthenticate(conn.agent, V2_AUTH, methodId, signal),
    authStatus: (signal) => requestAuthStatus(conn.agent, methods.agent, signal),
    quotaStatus: (signal) => requestQuotaStatus(conn.agent, methods.agent, signal),
    logout: (signal) => requestLogout(conn.agent, V2_AUTH, signal),
    cancelItem: async (params) => {
      if ("terminalId" in params && params.terminalId !== undefined) {
        await conn.agent.request(methods.agent.terminal.cancel, {
          sessionId: params.sessionId,
          terminalId: params.terminalId,
        });
        return;
      }
      if (params.toolCallId === undefined) throw new Error("cancelItem needs a terminal or tool call id");
      await conn.agent.request(methods.agent.toolCall.cancel, {
        sessionId: params.sessionId,
        toolCallId: params.toolCallId,
      });
    },
    close: (error) => conn.close(error),
  };
  // The optional method is present only while the advertised marker is known;
  // a call before initialize or without the marker is a programming error.
  Object.defineProperty(peer, "deleteSession", {
    enumerable: false,
    value: async (sessionId: string, signal?: AbortSignal) => {
      if (!sessionDelete) throw new Error("session/delete is not advertised by this agent");
      await requestDeleteSession(conn.agent, methods.agent, sessionId, signal);
    },
  });
  return peer;
}
