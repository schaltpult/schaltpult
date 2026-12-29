// Shared browser-host agent connection wiring: spawn an owned child, attach
// stderr/crash diagnostics with secret redaction, choose v1 vs v2 from the
// negotiated/definition protocol, build the connection and record handshake
// failure outcomes. Discovery keeps its operation-tagged record and no
// permission hooks; the standalone chat host adds its hooks/observers around
// these functions.

import type { ChildProcess } from "node:child_process";
import { spawnAgent } from "../connection/spawn.js";
import type { AgentDefinition, CrashInfo, SpawnedAgent } from "../connection/spawnTypes.js";
import type { ClientProfile } from "../connection/connection.js";
import type { AgentRequestPort } from "../connection/agentRequestTypes.js";
import type { NegotiatedProtocol, ProtocolVersion } from "../domain/agentProtocol.js";
import { protocolOf } from "../protocol/peer.js";
import { connectAgentPeer, type AgentPeerConnection } from "../protocol/peerConnect.js";
import { initializeFailureOutcome } from "../protocol/negotiate.js";
import type { V2ClientProfile } from "../protocol/v2/initialize.js";
import { spawnOwned, type ProcessOwnership } from "../host/processOwnership.js";
import { secretRedactor } from "../util/secretRedactor.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import type { TrafficTap } from "../connection/transport.js";

/** Truthful browser host identity: packaged manifest name. */
export const BROWSER_CLIENT_NAME = "schaltpult-standalone-webapp";

/** The scope-free diagnostic entries a browser child spawn produces. */
export type BrowserChildDiagnostic =
  | { kind: "launch"; executable: string; argCount: number; cwd: string }
  | { kind: "error"; outcome: "spawn-failed"; detail: string }
  | { kind: "stderr"; text: string }
  | { kind: "crash"; outcome: string; text: string };

export type SpawnBrowserChildOptions = {
  ownership: ProcessOwnership;
  definition: AgentDefinition;
  cwd: string;
  record(entry: BrowserChildDiagnostic): void;
  /** Runs after the child exited/stderr wiring (host launch log). */
  onSpawned?(): void;
  /** Runs after the crash record is written. */
  onCrash?(info: CrashInfo): void;
};

export function spawnBrowserChild(options: SpawnBrowserChildOptions): SpawnedAgent {
  const { definition, cwd, record } = options;
  const redact = secretRedactor(definition);
  record({ kind: "launch", executable: definition.command, argCount: (definition.args ?? []).length, cwd });
  let spawned: SpawnedAgent;
  try {
    spawned = spawnOwned(options.ownership, onRetired => spawnAgent(definition, cwd, { onRetired }));
  } catch (error) {
    record({ kind: "error", outcome: "spawn-failed", detail: redact(errorMessage(error)) });
    throw error;
  }
  spawned.onStderrLine(line => record({ kind: "stderr", text: redact(line) }));
  spawned.onCrash(info => {
    record({
      kind: "crash",
      outcome: `exit code=${info.code === null ? "none" : info.code} signal=${info.signal ?? "none"}`,
      text: redact(info.stderr),
    });
    options.onCrash?.(info);
  });
  options.onSpawned?.();
  return spawned;
}

export type ConnectBrowserPeerOptions = {
  child: ChildProcess;
  tap?: TrafficTap;
  definitionProtocol: AgentDefinition["protocol"];
  /** The attempted version wins over an `auto` definition. */
  negotiated?: NegotiatedProtocol;
  clientVersion: string;
  /** The v1 client profile. */
  profile: ClientProfile;
  /** The v2 client profile (browser hosts do not advertise terminal sign-in). */
  v2Profile: V2ClientProfile;
  /** Chat handlers; absent for discovery connections. */
  hooks?: AgentRequestPort;
  log: Log;
  logLine?(line: string): void;
};

export function connectBrowserPeer(options: ConnectBrowserPeerOptions): AgentPeerConnection {
  const version: ProtocolVersion = options.negotiated?.version
    ?? protocolOf({ protocol: options.definitionProtocol });
  return connectAgentPeer({
    child: options.child,
    ...(options.tap !== undefined ? { tap: options.tap } : {}),
    version,
    clientName: BROWSER_CLIENT_NAME,
    clientVersion: options.clientVersion,
    v1Profile: options.profile,
    v2Profile: options.v2Profile,
    ...(options.hooks !== undefined ? { hooks: options.hooks } : {}),
    log: options.log,
    ...(options.logLine !== undefined ? { logLine: options.logLine } : {}),
  });
}

/** Runs initialize and reports the handshake-failure outcome when it throws. */
export async function initializeWithFailureOutcome<T>(options: {
  protocol: AgentDefinition["protocol"];
  negotiated?: NegotiatedProtocol;
  initialize(): Promise<T>;
  onFailure(outcome: string, error: unknown): void;
}): Promise<T> {
  try {
    return await options.initialize();
  } catch (error) {
    options.onFailure(initializeFailureOutcome(options.protocol, options.negotiated, error), error);
    throw error;
  }
}
