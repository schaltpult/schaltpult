// The one v1/v2 agent connector every host uses. Hosts pass their labels and
// profiles; the version selects the v2 connect or the v1 SDK app + peer.
// Node-side (imports the child transport), host-neutral: no vscode/server/DOM.

import type { ChildProcess } from "node:child_process";
import { client } from "@agentclientprotocol/sdk/unstable";
import { connectTransport, type TrafficTap } from "../connection/transport.js";
import { registerAgentRequestHandlers, type ClientProfile } from "../connection/connection.js";
import { observePermissionRequests } from "../connection/rawPermissionRequests.js";
import type { AgentRequestEvents, AgentRequestPort } from "../connection/agentRequestTypes.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { Log } from "../util/log.js";
import type { AcpPeer } from "./peer.js";
import { createV1Peer } from "./v1/peer.js";
import { connectV2Agent } from "./v2/connect.js";
import { v2ClientProfile, type V2ClientProfile } from "./v2/initialize.js";
import { registerSessionUpdateListener } from "./sessionUpdateListener.js";

export type AgentPeerConnection = { peer: AcpPeer; close(error?: Error): void };

export type ConnectAgentPeerOptions = {
  child: ChildProcess;
  tap?: TrafficTap;
  version: ProtocolVersion;
  clientName: string;
  clientVersion: string;
  /** v1 client profile; absent keeps the v1 initialize default. */
  v1Profile?: ClientProfile;
  /** v2 client profile; absent uses the default for `clientName`. */
  v2Profile?: V2ClientProfile;
  /** Chat handlers; absent for discovery connections (no prompts). */
  hooks?: AgentRequestPort;
  /** Request-handler events (counts only), passed to the chat handlers. */
  events?: AgentRequestEvents;
  /** Levelled handler log (v2 handler diagnostics). */
  log: Log;
  /** Single-line agent greeting sink (discovery only; chats log their own `agent ready`). */
  logLine?(line: string): void;
};

export function connectAgentPeer(options: ConnectAgentPeerOptions): AgentPeerConnection {
  if (options.version === 2) {
    return connectV2Agent({
      child: options.child,
      clientName: options.clientName,
      clientVersion: options.clientVersion,
      profile: options.v2Profile ?? v2ClientProfile(options.clientName, options.clientVersion),
      ...(options.hooks !== undefined ? { hooks: options.hooks } : {}),
      ...(options.tap !== undefined ? { tap: options.tap } : {}),
      ...(options.events !== undefined ? { events: options.events } : {}),
      ...(options.logLine !== undefined ? { logLine: options.logLine } : {}),
      log: options.log,
    });
  }
  if (options.hooks !== undefined) {
    const requests = observePermissionRequests(connectTransport(options.child, options.tap));
    const app = registerAgentRequestHandlers(
      // Session/update registers through the parser-slot seam so draft frames
      // are validated before any handler sees them.
      registerSessionUpdateListener(client({ name: options.clientName }), options.hooks),
      options.hooks,
      options.events ?? {},
      requests.take,
    );
    const conn = app.connect(requests.stream);
    return {
      peer: createV1Peer(conn, options.v1Profile, {
        clientVersion: options.clientVersion,
        ...(options.logLine !== undefined ? { logLine: options.logLine } : {}),
      }),
      close: (error) => conn.close(error),
    };
  }
  const app = client({ name: options.clientName });
  const conn = app.connect(connectTransport(options.child, options.tap));
  return {
    peer: createV1Peer(conn, options.v1Profile, {
      clientVersion: options.clientVersion,
      ...(options.logLine !== undefined ? { logLine: options.logLine } : {}),
    }),
    close: (error) => conn.close(error),
  };
}
