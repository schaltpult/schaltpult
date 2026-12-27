// Project-runtime-owned discovery operations. Each
// consent-gated discovery spawn is an independent operation with an opaque
// operationId and a per-project monotonic generation. Every operation owns ONE
// createDiscoveryListing instance, so two operations can never displace each
// other's branch or process. Views never own these operations: they only
// retain/release. Diagnostics and traffic are attributed by operation.
//
// An operation is retained while a listing still holds a cursor or is
// auth-parked, so loadMore/retryAfterAuth/authenticate run on the SAME child.
// It retires only on a terminal outcome (no cursor left, a non-auth error,
// cancellation) or its last release. The reduced LiveListingState is the one
// host fact its viewers and the reconcile hook read.

import { randomBytes } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { connectTransport } from "../connection/transport.js";
import type { CapabilityRecord, InitializeResult } from "../connection/initializeTypes.js";
import { createV1Peer } from "../protocol/v1/peer.js";
import { connectV2Agent } from "../protocol/v2/connect.js";
import { protocolOf } from "../protocol/peer.js";
import { initializeFailureOutcome, protocolGreeting, type ProtocolVersionCache } from "../protocol/negotiate.js";
import type { NegotiatedProtocol } from "../domain/agentProtocol.js";
import { negotiatedProtocolLabel } from "../presentation/protocolLabel.js";
import type { AuthMethodView } from "../connection/initializeTypes.js";
import { spawnAgent } from "../connection/spawn.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { ConsentLaunchTuple } from "../storage/consentIdentity.js";
import {
  createDiscoveryListing,
  reduceListingEvent,
  type DiscoveryDeps,
  type DiscoveryEvent,
  type DiscoveryOutcome,
  type LiveListingState,
  type RemoteSessionInfo,
} from "../discovery/discoveryListing.js";
import { createSessionDeletion, type SessionDeletion, type SessionDeletionOutcome } from "../discovery/sessionDeletion.js";
import { createDeletedSessions, type DeletedSessions } from "../discovery/deletedSessions.js";
import { launchIdentityOf, type DiscoveryTarget } from "../discovery/discoveryIdentity.js";
import { isAuthIntent } from "../util/errors.js";
import type { AgentInfoStore } from "../discovery/agentInfoStore.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import { spawnOwned, type ProcessOwnership } from "../host/processOwnership.js";
import { BROWSER_CLIENT_NAME, browserClientProfile, browserV2ClientProfile } from "./standalonePorts.js";
import type { Diagnostics } from "./diagnostics.js";
import type { TrafficStore } from "./traffic.js";
import { secretRedactor } from "../util/secretRedactor.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";

export type DiscoveryOperationDeps = {
  projectId: string;
  /** The project's canonical working directory — the discovery cwd. */
  canonicalDir: string;
  /** Live effective catalog (env included); read once per start and per action. */
  catalog(): readonly CatalogEntry[];
  /** Exact agent definition tuple (agent name + command/args, never env values). */
  hasConsent(agentName: string, launchTuple: ConsentLaunchTuple): boolean;
  diagnostics: Diagnostics;
  traffic: TrafficStore;
  agentInfo: AgentInfoStore;
  clientVersion: string;
  /** Server-wide acquired-process inventory; release only on confirmed exit. */
  ownership: ProcessOwnership;
  /** Called right after this operation's initialize advertises capabilities. */
  onInitialized?(agentName: string, capabilities: CapabilityRecord): void;
  /** The project's negotiated-version cache. */
  protocolVersions?: ProtocolVersionCache;
  /** Called once when a retained sweep reaches its complete event. */
  onComplete?(input: { agentName: string; cwd: string; rows: readonly RemoteSessionInfo[] }): void;
  log: Log;
};

export type DiscoveryStartOutcome = DiscoveryOutcome | { status: "unknown-agent" };

export type DiscoveryStartResult = {
  operationId: string;
  generation: number;
  outcome: DiscoveryStartOutcome;
};

/** Every follow-up action on an operation the host minted. */
export type DiscoveryActionOutcome =
  | DiscoveryOutcome
  /** Unknown, retired or foreign id — no effect. */
  | { status: "unknown-operation" }
  /** The project's effective agent definition no longer matches the one this operation
   * started with; the operation was retired without an RPC. */
  | { status: "stale-agent-definition" };

export type DiscoveryAuthOutcome =
  | { status: "ok" }
  | { status: "unknown-operation" }
  | { status: "stale-agent-definition" }
  | { status: "unknown-method"; methodId: string }
  | { status: "terminal-method"; methodId: string }
  | { status: "failed"; detail: string };

/** The reduced host state one operation's viewers read. */
export type DiscoveryOperationState = {
  operationId: string;
  generation: number;
  agentName: string;
  cwd: string;
  listing: LiveListingState | undefined;
  authMethods: AuthMethodView[];
  retired: boolean;
  outcome: DiscoveryOutcome["status"] | undefined;
};

export type DiscoveryStartOptions = {
  /** Called synchronously on every listing event after the state reduces, and
   * once more on retirement. The first call precedes the child spawn. */
  onChange?(state: DiscoveryOperationState): void;
};

export type DiscoveryOperationView = {
  operationId: string;
  generation: number;
  agentName: string;
  cwd: string;
  owners: number;
  retired: boolean;
};

export type DiscoveryOperations = {
  /** Allocates the operation identity, enforces consent, then runs the listing
   * to its first outcome. A refusal spawns nothing and still returns the
   * allocated operationId so the diagnostic is attributable. */
  start(agentName: string, options?: DiscoveryStartOptions): Promise<DiscoveryStartResult>;
  /** Adds one owner; false when the operation is unknown or already retired. */
  retain(operationId: string): boolean;
  /** Drops one owner; the last release retires the operation and its process. */
  release(operationId: string): Promise<void>;
  /** The reduced host state, or undefined for an unknown/retired id. */
  state(operationId: string): DiscoveryOperationState | undefined;
  /** Fetches the next page on the retained connection. */
  loadMore(operationId: string): Promise<DiscoveryActionOutcome>;
  /** Re-runs page one on the retained connection after agent-type auth. */
  retryAfterAuth(operationId: string): Promise<DiscoveryActionOutcome>;
  /** Answers an agent-type method this operation's initialize advertised. */
  authenticate(operationId: string, methodId: string): Promise<DiscoveryAuthOutcome>;
  /** Deletes a session at its agent, on a connection of its own. */
  deleteSession(agentName: string, sessionId: string): Promise<SessionDeletionOutcome>;
  /** A listing generation's rows without the sessions deleted since it began. */
  withoutDeleted: DeletedSessions["prune"];
  /** Retires every operation and awaits each confirmed termination. */
  shutdown(): Promise<void>;
  operations(): DiscoveryOperationView[];
};

type Operation = {
  operationId: string;
  generation: number;
  agentName: string;
  cwd: string;
  owners: number;
  listing: ReturnType<typeof createDiscoveryListing>;
  launchIdentity: string;
  authMethods: AuthMethodView[];
  state: LiveListingState | undefined;
  retired: boolean;
  outcome: DiscoveryOutcome["status"] | undefined;
  onChange: DiscoveryStartOptions["onChange"];
};

export function createDiscoveryOperations(deps: DiscoveryOperationDeps): DiscoveryOperations {
  const operations = new Map<string, Operation>();
  const deletions = new Map<string, { deletion: SessionDeletion; outcome: Promise<SessionDeletionOutcome> }>();
  const deleted = createDeletedSessions();
  let generationSeq = 0;
  let closed = false;

  const record = (input: Parameters<Diagnostics["record"]>[1]): void => {
    deps.diagnostics.record(deps.projectId, input);
  };

  function recordSetup(operationId: string, agentName: string, outcome: string, detail = ""): void {
    record({ kind: "discovery-setup", operationId, agentName, outcome, detail });
  }

  function recordHandshake(operation: Operation, outcome: string, detail = ""): void {
    record({ kind: "discovery-handshake", operationId: operation.operationId, agentName: operation.agentName, outcome, detail });
  }

  function recordListing(operation: Operation, outcome: string, detail = ""): void {
    record({ kind: "discovery-listing", operationId: operation.operationId, agentName: operation.agentName, outcome, detail });
  }

  function snapshot(operation: Operation): DiscoveryOperationState {
    return {
      operationId: operation.operationId,
      generation: operation.generation,
      agentName: operation.agentName,
      cwd: operation.cwd,
      listing: operation.state === undefined ? undefined : { ...operation.state, rows: operation.state.rows.map(row => ({ ...row })) },
      authMethods: operation.authMethods.map(method => ({ ...method })),
      retired: operation.retired,
      outcome: operation.outcome,
    };
  }

  /** Host hooks run inside the listing's event path (and after retirement):
   * a throw would be re-emitted by the listing as an `error` event and fail an
   * otherwise complete sweep, or make `release` reject. Contain and log it. */
  function notify(operation: Operation): void {
    try {
      operation.onChange?.(snapshot(operation));
    } catch (error) {
      deps.log.error(`discoveryOperations: onChange failed for ${operation.operationId}: ${errorMessage(error)}`);
    }
  }

  /** Confirmed retirement: dispose awaits every acquired termination. */
  async function retire(operation: Operation): Promise<void> {
    if (operation.retired) return;
    operation.retired = true;
    if (operations.get(operation.operationId) === operation) operations.delete(operation.operationId);
    try {
      await operation.listing.dispose();
    } catch (error) {
      deps.log.error(`discoveryOperations: dispose failed for ${operation.operationId}: ${errorMessage(error)}`);
    }
    notify(operation);
  }

  /** The project's current agent definition for this operation's agent, if any. */
  function currentAgentDefinitionFor(operation: Operation): AgentDefinition | undefined {
    return deps.catalog().find(candidate => candidate.name === operation.agentName)?.agentDefinition;
  }

  /** Retires when the effective agent definition no longer has the launch (command, args, env) this
   * operation started with — no RPC may run against a stale generation. */
  async function staleGuard(operation: Operation): Promise<{ status: "stale-agent-definition" } | undefined> {
    const agentDefinition = currentAgentDefinitionFor(operation);
    if (agentDefinition !== undefined && launchIdentityOf(agentDefinition) === operation.launchIdentity) return undefined;
    await retire(operation);
    return { status: "stale-agent-definition" };
  }

  function depsFor(operation: Operation, agentDefinition: AgentDefinition): DiscoveryDeps {
    const redact = secretRedactor(agentDefinition);
    return {
      // Standalone has no workspace trust; consent is the gate.
      isTrusted: () => true,
      hasConsent: (agentName, candidate) => deps.hasConsent(agentName, candidate),
      spawnAgent(candidateAgentDefinition, cwd) {
        record({ kind: "launch", executable: candidateAgentDefinition.command, argCount: (candidateAgentDefinition.args ?? []).length, cwd, operationId: operation.operationId, agentName: operation.agentName });
        let spawned;
        try {
          spawned = spawnOwned(deps.ownership, onRetired => spawnAgent(candidateAgentDefinition, cwd, { onRetired }));
        } catch (error) {
          record({ kind: "error", outcome: "spawn-failed", detail: redact(errorMessage(error)), operationId: operation.operationId, agentName: operation.agentName });
          throw error;
        }
        spawned.onStderrLine(line => record({ kind: "stderr", text: redact(line), operationId: operation.operationId, agentName: operation.agentName }));
        spawned.onCrash(info => {
          record({
            kind: "crash",
            outcome: `exit code=${info.code === null ? "none" : info.code} signal=${info.signal ?? "none"}`,
            text: redact(info.stderr),
            operationId: operation.operationId,
            agentName: operation.agentName,
          });
        });
        return spawned;
      },
      connect(child: ChildProcess, _agentName: string, negotiated?: NegotiatedProtocol) {
        const tap = deps.traffic.tapFor(deps.projectId, {
          kind: "discovery",
          agentName: operation.agentName,
          operationId: operation.operationId,
        });
        const logLine = negotiated === undefined
          ? (line: string) => deps.log.info(line)
          : (line: string) => deps.log.info(protocolGreeting(line, negotiated));
        // The attempted version wins over an `auto` catalog definition.
        const version = negotiated?.version ?? protocolOf(agentDefinition);
        if (version === 2) {
          return connectV2Agent({
            child,
            clientName: BROWSER_CLIENT_NAME,
            clientVersion: deps.clientVersion,
            profile: browserV2ClientProfile(deps.clientVersion),
            tap,
            log: deps.log,
            logLine,
          });
        }
        const app = client({ name: BROWSER_CLIENT_NAME });
        const conn: ClientConnection = app.connect(connectTransport(child, tap));
        return {
          peer: createV1Peer(conn, browserClientProfile(deps.clientVersion), { clientVersion: deps.clientVersion, logLine }),
          close: () => conn.close(),
        };
      },
      async initialize(_agentName: string, peer, negotiated): Promise<InitializeResult> {
        try {
          const init = await peer.initialize();
          deps.agentInfo.update(operation.agentName, init.agentInfo);
          operation.authMethods = init.authMethods.map(method => ({ ...method }));
          deps.onInitialized?.(operation.agentName, init.capabilities);
          recordHandshake(
            operation,
            "initialized",
            negotiated === undefined ? "" : negotiatedProtocolLabel(negotiated),
          );
          return init;
        } catch (error) {
          // Pitfall 13: a handshake failure is its own phase — never conflated
          // with the listing failure the same error may also surface.
          recordHandshake(
            operation,
            initializeFailureOutcome(agentDefinition.protocol, negotiated, error),
            redact(errorMessage(error)),
          );
          throw error;
        }
      },
      isAuthIntent,
      ...(deps.protocolVersions === undefined ? {} : { versionCache: deps.protocolVersions }),
      log: deps.log,
      onEvent(_target: DiscoveryTarget, event: DiscoveryEvent) {
        // A late event from a retired operation is inert — dropped
        // before the reducer, the view notification and the reconcile hook.
        if (operation.retired) return;
        switch (event.type) {
          case "start":
            recordSetup(operation.operationId, operation.agentName, "started");
            break;
          case "complete":
            recordListing(operation, "complete");
            break;
          case "error":
            recordListing(operation, isAuthIntent(event.error) ? "auth-required" : "error", redact(errorMessage(event.error)));
            break;
          case "cancelled":
            recordListing(operation, "cancelled");
            break;
          default:
            break;
        }
        operation.state = reduceListingEvent(operation.state, event);
        if (event.type === "complete") operation.outcome = "ok";
        notify(operation);
        if (event.type === "complete") {
          const rows = operation.state.rows.filter(row => row.cwd === operation.cwd);
          try {
            deps.onComplete?.({ agentName: operation.agentName, cwd: operation.cwd, rows });
          } catch (error) {
            deps.log.error(`discoveryOperations: onComplete failed for ${operation.operationId}: ${errorMessage(error)}`);
          }
        }
      },
    };
  }

  const nextIdentity = () => ({ operationId: randomBytes(8).toString("base64url"), generation: ++generationSeq });

  function newOperation(identity: { operationId: string; generation: number }, agentName: string, agentDefinition: AgentDefinition, onChange: DiscoveryStartOptions["onChange"]): Operation {
    return {
      ...identity,
      agentName,
      cwd: deps.canonicalDir,
      owners: 1,
      listing: undefined as never,
      launchIdentity: launchIdentityOf(agentDefinition),
      authMethods: [],
      state: undefined,
      retired: false,
      outcome: undefined,
      onChange,
    };
  }

  /** A settled start/load/retry outcome ends the operation only when terminal. */
  function shouldRetire(outcome: DiscoveryOutcome): boolean {
    if (outcome.status === "ok") return outcome.nextCursor === null;
    if (outcome.status === "error") return !outcome.authRequired;
    return true;
  }

  /** `loadMore` and `retryAfterAuth` share the guards, outcome bookkeeping
   * and retirement; only the listing call differs. */
  async function continueListing(
    operationId: string,
    call: (operation: Operation) => Promise<DiscoveryOutcome>,
  ): Promise<DiscoveryActionOutcome> {
    const operation = operations.get(operationId);
    if (operation === undefined || operation.retired) return { status: "unknown-operation" };
    const stale = await staleGuard(operation);
    if (stale !== undefined) return stale;
    const outcome = await call(operation);
    operation.outcome = outcome.status;
    // A cancelled result means a duplicate in-flight request or an exhausted
    // cursor; it never retires the operation.
    if (outcome.status !== "cancelled" && shouldRetire(outcome)) await retire(operation);
    return outcome;
  }

  return {
    async start(agentName, options) {
      const entry = deps.catalog().find(candidate => candidate.name === agentName);
      // Allocated BEFORE the consent gate so a refusal is still attributable.
      const identity = nextIdentity();
      const { operationId, generation } = identity;
      if (closed) {
        recordSetup(operationId, agentName, "cancelled");
        return { operationId, generation, outcome: { status: "cancelled" } };
      }
      if (entry === undefined) {
        recordSetup(operationId, agentName, "unknown-agent");
        return { operationId, generation, outcome: { status: "unknown-agent" } };
      }
      const agentDefinition = entry.agentDefinition;
      if (!deps.hasConsent(agentName, agentDefinition)) {
        recordSetup(operationId, agentName, "consent-required");
        return { operationId, generation, outcome: { status: "consent-required" } };
      }
      // One listing instance per operation — never coalesced.
      const operation: Operation = newOperation(identity, agentName, agentDefinition, options?.onChange);
      operation.listing = createDiscoveryListing(depsFor(operation, agentDefinition));
      operations.set(operationId, operation);
      // The first view notification carries the minted identity before spawn.
      notify(operation);
      const target: DiscoveryTarget = {
        agentName,
        cwd: deps.canonicalDir,
        generation,
        launchIdentity: operation.launchIdentity,
      };
      try {
        const outcome = await operation.listing.expand(target, agentDefinition);
        operation.outcome = outcome.status;
        if (shouldRetire(outcome)) await retire(operation);
        return { operationId, generation, outcome };
      } catch (error) {
        await retire(operation);
        throw error;
      }
    },

    retain(operationId) {
      const operation = operations.get(operationId);
      if (operation === undefined || operation.retired) return false;
      operation.owners += 1;
      return true;
    },

    async release(operationId) {
      const operation = operations.get(operationId);
      if (operation === undefined || operation.retired) return;
      operation.owners -= 1;
      if (operation.owners <= 0) await retire(operation);
    },

    state(operationId) {
      const operation = operations.get(operationId);
      return operation === undefined ? undefined : snapshot(operation);
    },

    async loadMore(operationId) {
      return continueListing(operationId, operation => operation.listing.loadMore(operation.agentName, operation.cwd));
    },

    async retryAfterAuth(operationId) {
      return continueListing(operationId, operation => operation.listing.retryAfterAuth(operation.agentName, operation.cwd));
    },

    async authenticate(operationId, methodId) {
      const operation = operations.get(operationId);
      if (operation === undefined || operation.retired) return { status: "unknown-operation" };
      const stale = await staleGuard(operation);
      if (stale !== undefined) return stale;
      const method = operation.authMethods.find(candidate => candidate.id === methodId);
      if (method === undefined) return { status: "unknown-method", methodId };
      // Terminal methods are inert guidance and unknown ids never
      // reach a request; only an advertised agent-type method may run.
      if (method.type !== "agent") return { status: "terminal-method", methodId };
      try {
        await operation.listing.authenticate(operation.agentName, operation.cwd, methodId);
        return { status: "ok" };
      } catch (error) {
        return { status: "failed", detail: errorMessage(error) };
      }
    },

    async deleteSession(agentName, sessionId) {
      const key = `${agentName}\0${sessionId}`;
      const running = deletions.get(key);
      if (running !== undefined) return running.outcome;
      const agentDefinition = deps.catalog().find(candidate => candidate.name === agentName)?.agentDefinition;
      if (closed || agentDefinition === undefined) return { status: "not-allowed" };
      // Only its identity is used: it names the process in diagnostics and traffic.
      const operation = newOperation(nextIdentity(), agentName, agentDefinition, undefined);
      const deletion = createSessionDeletion(depsFor(operation, agentDefinition));
      const { cwd } = operation;
      recordSetup(operation.operationId, agentName, "deletion-started");
      const outcome = deletion.run({ agentName, cwd, sessionId }, agentDefinition);
      deletions.set(key, { deletion, outcome });
      try {
        const settled = await outcome;
        recordSetup(operation.operationId, agentName, `deletion-${settled.status}`, "detail" in settled ? settled.detail : "");
        if (settled.status === "deleted") deleted.add(agentName, sessionId, generationSeq);
        return settled;
      } finally {
        deletions.delete(key);
      }
    },

    withoutDeleted: deleted.prune,

    async shutdown() {
      closed = true;
      await Promise.allSettled([
        ...[...operations.values()].map(operation => retire(operation)),
        ...[...deletions.values()].map(({ deletion }) => deletion.dispose()),
      ]);
    },

    operations() {
      return [...operations.values()].map(operation => ({
        operationId: operation.operationId,
        generation: operation.generation,
        agentName: operation.agentName,
        cwd: operation.cwd,
        owners: operation.owners,
        retired: operation.retired,
      }));
    },
  };
}
