// The production connector for short-lived discovery connections.
// Extracted from `activate()` so the tap-installing wiring is exercised by
// tests against a real child instead of a test-local replica. The definition's
// `protocol` selects the v1 or v2 peer (plan V4).

import type { ChildProcess } from "node:child_process";
import type { LogChannels } from "../util/logging.js";
import { connectAgentPeer } from "../protocol/peerConnect.js";
import { protocolOf, type AcpPeer } from "../protocol/peer.js";
import { protocolGreeting } from "../protocol/negotiate.js";
import type { NegotiatedProtocol } from "../domain/agentProtocol.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { Log } from "../util/log.js";

type DiscoveryConnector = (
  child: ChildProcess,
  agentName: string,
  negotiated?: NegotiatedProtocol,
) => { peer: AcpPeer; close(): void };

export function createDiscoveryConnector(
  deps: {
    channels: Pick<LogChannels, "bindDiscoveryTraffic">;
    clientVersion: string;
    /** Levelled handler log; the greeting stays on the single-line `logLine`. */
    log: Log;
    logLine(line: string): void;
    /** The live definition for the spawned agent; absent = v1 (tests). */
    definitionFor?(agentName: string): AgentDefinition | undefined;
  },
): DiscoveryConnector {
  return (child, agentName, negotiated) => {
    const definition = deps.definitionFor?.(agentName);
    const logLine = negotiated === undefined
      ? deps.logLine
      : (line: string) => deps.logLine(protocolGreeting(line, negotiated));
    // The attempted version wins: an `auto` catalog definition is not a
    // concrete v1/v2 answer.
    const version = negotiated?.version ?? (definition === undefined ? 1 : protocolOf(definition));
    return connectAgentPeer({
      child,
      version,
      clientName: "vscode-schaltpult",
      clientVersion: deps.clientVersion,
      tap: deps.channels.bindDiscoveryTraffic(agentName),
      log: deps.log,
      logLine,
    });
  };
}
