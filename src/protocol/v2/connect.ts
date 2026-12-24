// The one v2 SDK import site outside the peer/handlers: builds a v2 client
// app, the handlers, the raw initialize observer, the NDJSON framing and the
// peer behind the protocol port. Host wiring stays SDK-free.

import type { ChildProcess } from "node:child_process";
import {
  client,
  ndJsonStream,
  type ClientApp,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { agentStdio, type TrafficTap } from "../../connection/transport.js";
import { observePermissionRequests } from "../../connection/rawPermissionRequests.js";
import type { AgentRequestEvents, AgentRequestPort } from "../../connection/agentRequestTypes.js";
import type { AcpPeer } from "../peer.js";
import { registerV2ClientHandlers } from "./handlers.js";
import { observeInitializeExchange, type V2ClientProfile } from "./initialize.js";
import { createV2Peer } from "./peer.js";
import type { Log } from "../../util/log.js";

export type V2ConnectOptions = {
  child: ChildProcess;
  /** Chat handlers; absent for discovery connections (no prompts). */
  hooks?: AgentRequestPort;
  clientName: string;
  profile: V2ClientProfile;
  tap?: TrafficTap;
  /** Levelled handler log (v2 handler diagnostics). */
  log: Log;
  /** Single-line agent greeting sink (discovery only; chats log their own `agent ready`). */
  logLine?(line: string): void;
  events?: AgentRequestEvents;
  clientVersion: string;
};

export type V2ConnectResult = {
  peer: AcpPeer;
  close(error?: Error): void;
};

export function connectV2Agent(options: V2ConnectOptions): V2ConnectResult {
  const { writable, readable } = agentStdio(options.child, options.tap);
  const requests = observePermissionRequests(ndJsonStream(writable, readable));
  const observed = observeInitializeExchange(requests.stream);
  let app: ClientApp = client({ name: options.clientName });
  if (options.hooks !== undefined) {
    app = registerV2ClientHandlers(app, options.hooks, { log: options.log }, options.events, requests.take);
  }
  const conn = app.connect(observed.stream);
  return {
    peer: createV2Peer(conn, options.profile, {
      clientVersion: options.clientVersion,
      logLine: options.logLine,
      observedProtocolVersion: observed.protocolVersion,
    }),
    close: (error) => conn.close(error),
  };
}
