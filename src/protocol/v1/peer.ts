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
  listSessionsParams,
  type AcpPeer,
  type NewSessionResult,
  type PromptResult,
} from "../peer.js";

export type V1PeerDeps = InitializeDeps & { clientVersion: string };

/** An on/off value carries its type; an id-valued one has none on v1. */
const optionValue = (configId: string, value: string | boolean) =>
  typeof value === "boolean" ? { configId, type: "boolean" as const, value } : { configId, value };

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
      conn.agent.request(
        methods.agent.session.new,
        {
          cwd: params.cwd,
          mcpServers: [],
          ...(params.configOptions !== undefined
            ? { configOptions: params.configOptions.map(({ configId, value }) => optionValue(configId, value)) }
            : {}),
        },
        { cancellationSignal: params.signal },
      ),
    sessionOptions: (params) =>
      conn.agent.request(
        methods.agent.session.options,
        { cwd: params.cwd },
        { cancellationSignal: params.signal },
      ),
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
    listSessions: (params, signal) =>
      conn.agent.request(
        methods.agent.session.list,
        listSessionsParams(params),
        { cancellationSignal: signal },
      ),
    closeSession: async (sessionId) => {
      await conn.agent.request(methods.agent.session.close, { sessionId });
    },
    forkSession: async (params) => {
      const response = await conn.agent.request(
        methods.agent.session.fork,
        {
          sessionId: params.sessionId,
          cwd: params.cwd,
          mcpServers: [],
          ...(params.cursorId !== undefined ? { cursorId: params.cursorId } : {}),
        },
        { cancellationSignal: params.signal },
      );
      return response.sessionId;
    },
    setTitle: async (sessionId, title, signal) => {
      const response = await conn.agent.request(
        methods.agent.session.setTitle,
        { sessionId, title },
        { cancellationSignal: signal },
      );
      return response.title;
    },
    deleteSession: async (sessionId, signal) => {
      await conn.agent.request(methods.agent.session.delete, { sessionId }, { cancellationSignal: signal });
    },
    prompt: async (params): Promise<PromptResult> => {
      const response = await conn.agent.request(
        methods.agent.session.prompt,
        { sessionId: params.sessionId, prompt: params.prompt },
        { cancellationSignal: params.signal },
      );
      return { accepted: {}, completion: "response", stopReason: response.stopReason };
    },
    cancel: (sessionId) => conn.agent.notify(methods.agent.session.cancel, { sessionId }),
    setMode: async (sessionId, modeId, signal) => {
      await conn.agent.request(
        methods.agent.session.setMode,
        { sessionId, modeId },
        { cancellationSignal: signal },
      );
    },
    setConfigOption: (params) => conn.agent.request(
      methods.agent.session.setConfigOption,
      { sessionId: params.sessionId, ...optionValue(params.configId, params.value) },
      { cancellationSignal: params.signal },
    ),
    authenticate: async (methodId, signal) => {
      await conn.agent.request(methods.agent.authenticate, { methodId }, { cancellationSignal: signal });
    },
    authStatus: (signal) => conn.agent.request(methods.agent.auth.status, {}, { cancellationSignal: signal }),
    quotaStatus: (signal) => conn.agent.request(methods.agent.quota.status, {}, { cancellationSignal: signal }),
    logout: async (signal) => {
      await conn.agent.request(methods.agent.logout, {}, { cancellationSignal: signal });
    },
    close: (error) => conn.close(error),
  };
}
