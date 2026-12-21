// Protocol negotiation: the one function behind every connection
// start — chats, discovery/history listing and auth relaunch. An explicit
// version never falls back; `auto` tries v2 once and, on a v1 reply, retires
// that process through the caller's ownership path and reconnects with v1
// exactly once. The selected version is cached per agent definition
// fingerprint, so later starts skip the probe until the definition changes.

import { ProtocolVersionMismatchError } from "../connection/connection.js";
import type { InitializeResult } from "../connection/initializeTypes.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { NegotiatedProtocol, ProtocolVersion } from "../domain/agentProtocol.js";
import { negotiatedProtocolLabel } from "../presentation/protocolLabel.js";
import type { Log } from "../util/log.js";

export type NegotiatedProtocolRecord = NegotiatedProtocol;

/** Persisted store shaped like `CapabilityCache`; structurally typed so the
 * negotiation module never imports the host's storage layer. */
export type ProtocolVersionCache = {
  negotiatedVersion(agentName: string, fingerprint: string): NegotiatedProtocolRecord | undefined;
  recordNegotiatedVersion(
    agentName: string,
    fingerprint: string,
    record: NegotiatedProtocolRecord,
  ): void;
};

/**
 * An agent definition's cache identity: the launch vector and the configured
 * protocol setting. Env VALUES are excluded (they may hold credentials), so a
 * changed value does not invalidate the negotiated version.
 */
export function agentProtocolFingerprint(
  definition: Pick<AgentDefinition, "command" | "args" | "env" | "protocol">,
): string {
  return JSON.stringify([
    definition.command,
    definition.args ?? [],
    Object.keys(definition.env ?? {}).sort(),
    definition.protocol ?? "v1",
  ]);
}

export type NegotiateAttempt = {
  /** Runs this attempt's initialize. A v1 reply to a v2 attempt rejects with
   * ProtocolVersionMismatchError (V4's initialize mapping). */
  initialize(): Promise<InitializeResult>;
  /** Retires exactly this attempt's connection and process tree through the
   * caller's ownership path. Must never throw and must be idempotent. */
  discard(): Promise<void>;
};

export type NegotiateOptions = {
  protocol: AgentDefinition["protocol"];
  agentName: string;
  definition: Pick<AgentDefinition, "command" | "args" | "env" | "protocol">;
  /** Absent = no persistence (tests, hand-built hosts). */
  cache?: ProtocolVersionCache;
  /** Spawn, connect and wire one attempt at the requested version. */
  attempt(version: ProtocolVersion, info: NegotiatedProtocol): NegotiateAttempt;
  /** Fired after the one fallback SUCCEEDED, for the host-visible notice. */
  onFallback?(): void;
  log: Log;
};

export type NegotiateResult = {
  version: ProtocolVersion;
  fellBackFromV2: boolean;
  init: InitializeResult;
};

/** The agent-info greeting always names the negotiated version. */
export function protocolGreeting(line: string, info: NegotiatedProtocol): string {
  return `${line} · ${negotiatedProtocolLabel(info)}`;
}

/** The one v1-reply mismatch check shared by negotiation and the initialize
 * failure recorders. */
export function isV1Mismatch(error: unknown): boolean {
  return error instanceof ProtocolVersionMismatchError && error.received === 1;
}

export type InitializeFailureOutcome = "version-fallback" | "initialize-failed";

/** The provenance of a failed initialize: only the discarded v2 probe of an
 * `auto` definition that met a v1 reply is a fallback, never an error. */
export function initializeFailureOutcome(
  protocol: AgentDefinition["protocol"],
  negotiated: Pick<NegotiatedProtocol, "version"> | undefined,
  error: unknown,
): InitializeFailureOutcome {
  return (protocol ?? "v1") === "auto" && negotiated?.version === 2 && isV1Mismatch(error)
    ? "version-fallback"
    : "initialize-failed";
}

export async function negotiateProtocol(options: NegotiateOptions): Promise<NegotiateResult> {
  const setting = options.protocol ?? "v1";
  const fingerprint = agentProtocolFingerprint(options.definition);
  const cached = options.cache?.negotiatedVersion(options.agentName, fingerprint);

  const record = (version: ProtocolVersion, fellBackFromV2: boolean): void => {
    options.cache?.recordNegotiatedVersion(options.agentName, fingerprint, { version, fellBackFromV2 });
  };

  async function run(version: ProtocolVersion, fellBackFromV2: boolean): Promise<NegotiateResult> {
    const attempt = options.attempt(version, { version, fellBackFromV2 });
    let init: InitializeResult;
    try {
      init = await attempt.initialize();
      // Defensive: a peer that answers a concrete number without the SDK's
      // mismatch error still must not continue on another version. A missing
      // number is left to the peer's own validation (hand-built test seams). */
      if (typeof init?.protocolVersion === "number" && init.protocolVersion !== version) {
        throw new ProtocolVersionMismatchError(init.protocolVersion);
      }
    } catch (error) {
      await attempt.discard();
      throw error;
    }
    record(version, fellBackFromV2);
    return { version, fellBackFromV2, init };
  }

  if (setting === "v1") return run(1, false);

  if (setting === "v2") {
    try {
      return await run(2, false);
    } catch (error) {
      if (isV1Mismatch(error)) {
        throw new Error("Agent only speaks ACP v1; set protocol to v1 or auto", { cause: error });
      }
      throw error;
    }
  }

  // `auto`. A cached 1 is trusted until a definition edit changes the
  // fingerprint; only an unknown/2 entry probes v2.
  if (cached?.version === 1) return run(1, false);

  try {
    return await run(2, false);
  } catch (error) {
    if (!isV1Mismatch(error)) throw error;
  }

  // Exactly one fallback. The first process is already discarded by run().
  let fallback: NegotiateResult;
  try {
    fallback = await run(1, true);
  } catch (error) {
    if (error instanceof ProtocolVersionMismatchError) {
      throw new Error(
        `Agent protocol version changed again during the ACP v1 fallback (received ${String(error.received)})`,
        { cause: error },
      );
    }
    throw error;
  }
  options.log.info(`negotiate: ${options.agentName} speaks ACP v1; reconnected with v1`);
  options.onFallback?.();
  return fallback;
}
