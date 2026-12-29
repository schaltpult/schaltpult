// Real-child chat connections through the production connector, so every
// real-agent suite exercises the same v1/v2 wiring the app uses.
import type { ChildProcess } from "node:child_process";
import type { ChatConnection, ChatHooks } from "../../src/chat/chatTypes.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { ConnectionIdentity } from "../../src/domain/connectionIdentity.js";
import { protocolOf } from "../../src/protocol/peer.js";
import { connectAgentPeer } from "../../src/protocol/peerConnect.js";
import type { Log } from "../../src/util/log.js";
import { noopLog } from "../../src/util/log.js";

export type RealConnectionOptions = {
  child: ChildProcess;
  hooks: ChatHooks;
  definition: AgentDefinition;
  /** Accepted for parity with the production seam; the test connector has no traffic tap. */
  identity?: ConnectionIdentity;
  /** Client name (default "test"). */
  label?: string;
  clientVersion?: string;
  log?: Log;
  logLine?(line: string): void;
};

/** Wires a real child process to a ChatConnection via the production peer connector. */
export function createRealConnection(options: RealConnectionOptions): ChatConnection {
  return connectAgentPeer({
    child: options.child,
    version: protocolOf(options.definition),
    clientName: options.label ?? "test",
    clientVersion: options.clientVersion ?? "1",
    hooks: options.hooks,
    log: options.log ?? noopLog,
    ...(options.logLine === undefined ? {} : { logLine: options.logLine }),
  });
}
