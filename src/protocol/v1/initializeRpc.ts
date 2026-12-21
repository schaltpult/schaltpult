// The one v1 SDK call that is not a peer method: the handshake. It lives in
// the protocol layer; `initializeConnection` keeps validation and
// capability mapping.

import {
  methods,
  type ClientConnection,
  type InitializeRequest,
  type InitializeResponse,
} from "@agentclientprotocol/sdk/unstable";

export function requestInitialize(
  conn: ClientConnection,
  params: InitializeRequest,
): Promise<InitializeResponse> {
  return conn.agent.request(methods.agent.initialize, params);
}
