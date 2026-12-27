// ACP v2 implementation of the protocol port. Requests go
// through the v2 SDK client context; the session/update and client request
// handlers live in ./handlers.ts. `prompt` resolves at insertion, never at
// turn completion: completion is an idle `state_update`.

import {
  methods,
  type ClientConnection,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import {
  listSessionsParams,
  type AcpPeer,
  type NewSessionResult,
  type PromptResult,
} from "../peer.js";
import {
  initializeConnectionV2,
  type V2ClientProfile,
  type V2InitializeDeps,
} from "./initialize.js";

export type V2PeerDeps = V2InitializeDeps & { clientVersion: string };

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
      const response = await conn.agent.request(
        methods.agent.session.new,
        {
          cwd: params.cwd,
          ...(params.configOptions !== undefined
            ? {
                configOptions: params.configOptions.map(({ configId, value }) => typeof value === "boolean"
                  ? { configId, type: "boolean" as const, value }
                  : { configId, type: "id" as const, value }),
              }
            : {}),
        },
        { cancellationSignal: params.signal },
      );
      return {
        sessionId: response.sessionId,
        ...(response.configOptions !== undefined ? { configOptions: response.configOptions } : {}),
        ...(response.availableCommands !== undefined ? { availableCommands: response.availableCommands } : {}),
      };
    },
    sessionOptions: (params) =>
      conn.agent.request(
        methods.agent.session.options,
        { cwd: params.cwd },
        { cancellationSignal: params.signal },
      ),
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
          ...(params.cursorId !== undefined ? { cursorId: params.cursorId } : {}),
        },
        { cancellationSignal: params.signal },
      );
      return response.sessionId;
    },
    rewindSession: async ({ sessionId, cursorId, signal }) => {
      await conn.agent.request(methods.agent.session.rewind, { sessionId, cursorId }, { cancellationSignal: signal });
    },
    setTitle: async (sessionId, title, signal) => {
      const response = await conn.agent.request(
        methods.agent.session.setTitle,
        { sessionId, title },
        { cancellationSignal: signal },
      );
      return response.title;
    },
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
    cancel: (sessionId) => conn.agent.notify(methods.agent.session.cancel, { sessionId }),
    setConfigOption: (params) => conn.agent.request(
      methods.agent.session.setConfigOption,
      params.valueType === "boolean"
        ? { sessionId: params.sessionId, configId: params.configId, type: "boolean", value: params.value }
        : { sessionId: params.sessionId, configId: params.configId, type: "id", value: params.value },
      { cancellationSignal: params.signal },
    ),
    authenticate: async (methodId, signal) => {
      await conn.agent.request(methods.agent.auth.login, { methodId }, { cancellationSignal: signal });
    },
    authStatus: (signal) => conn.agent.request(methods.agent.auth.status, {}, { cancellationSignal: signal }),
    quotaStatus: (signal) => conn.agent.request(methods.agent.quota.status, {}, { cancellationSignal: signal }),
    logout: async (signal) => {
      await conn.agent.request(methods.agent.auth.logout, {}, { cancellationSignal: signal });
    },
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
      await conn.agent.request(methods.agent.session.delete, { sessionId }, { cancellationSignal: signal });
    },
  });
  return peer;
}
