// Fake discovery boundary: the ACP client connect seam, the real spawn seam,
// and the RPC answers (initialize/session.list/authenticate) with their logs.

import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";
import { fakeSpawned } from "./fakeSpawned.js";

/** Minimal discovery-connection surface the fake RPC boundary exposes. */
export type FakeDiscoveryConn = {
  agent: { request(method: unknown, params: Record<string, unknown>): Promise<unknown> };
  close(): void;
};

export type DiscoveryAgentCounters = {
  spawns: number;
  initialize: number;
  list: number;
  kills: number;
  closes: number;
};

export type DiscoveryAgentFakeOptions = {
  counters: DiscoveryAgentCounters;
  agentName: string;
  cwd: string;
  /** Custom initialize responder (default: a valid v1 greeting). */
  initializeRequest?: () => Promise<unknown> | unknown;
  /** Custom session/list responder. */
  listRequest?: (params: { cwd?: string; cursor?: string }) => Promise<unknown> | unknown;
  /** Custom connect seam per spawned process; throw to reproduce setup failure. */
  connect?: (spawnOrdinal: number) => FakeDiscoveryConn;
  /** Number of leading connect() calls that throw after spawn. */
  connectFailures?: number;
  /** Custom process-kill seam per spawned owner. */
  kill?: (spawnOrdinal: number) => Promise<void>;
};

export type DiscoveryAgentFake = {
  fakeConnection(connOrdinal: number): FakeDiscoveryConn;
  spawnAgent(
    agentDefinition: unknown,
    cwd: unknown,
    options?: { onRetired?: () => void },
  ): SpawnedAgent & { forceKill(): void };
  sdkClientModule(realSdk: Record<string, unknown>): Record<string, unknown>;
  spawnModule(): Record<string, unknown>;
  /** Connection ordinal that served each session/list request. */
  listConnLog: number[];
  /** Every `session/list` cursor param ("FIRST" when absent). */
  cursors: string[];
  /** authenticate(methodId) calls on parked discovery connections. */
  authRequests: string[];
  /** cwd param of every session/list request. */
  listCwds: string[];
  killLog: number[];
  forceLog: number[];
  closeLog: number[];
  /** Spawn ordinal of the fake connection slot. */
  currentSpawnOrdinal(): number;
};

export function createDiscoveryAgentFake(options: DiscoveryAgentFakeOptions): DiscoveryAgentFake {
  const { counters } = options;
  const listConnLog: number[] = [];
  const cursors: string[] = [];
  const authRequests: string[] = [];
  const listCwds: string[] = [];
  const killLog: number[] = [];
  const forceLog: number[] = [];
  const closeLog: number[] = [];
  let spawnOrdinal = 0;
  let connectFailuresLeft = options.connectFailures ?? 0;

  const initializeRequest =
    options.initializeRequest ??
    (() => ({
      protocolVersion: 1,
      agentInfo: { name: options.agentName, version: "1.2.3" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
    }));
  const listRequest =
    options.listRequest ??
    (() => ({ sessions: [{ sessionId: "s1", cwd: options.cwd, title: "Session one" }] }));

  const fakeConnection = (connOrdinal: number): FakeDiscoveryConn => ({
    agent: {
      request: async (method: unknown, params: Record<string, unknown>) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sdk = require("@agentclientprotocol/sdk/unstable") as {
          methods: { agent: { initialize: unknown; session: { list: unknown } } };
        };
        if (method === sdk.methods.agent.initialize) {
          counters.initialize += 1;
          return initializeRequest();
        }
        if (method === sdk.methods.agent.session.list) {
          counters.list += 1;
          listConnLog.push(connOrdinal);
          listCwds.push(typeof params.cwd === "string" ? params.cwd : "");
          cursors.push(typeof params.cursor === "string" ? params.cursor : "FIRST");
          return listRequest(params as { cwd?: string; cursor?: string });
        }
        if (String(method) === "authenticate") {
          authRequests.push(String(params.methodId));
          return {};
        }
        throw new Error(`unexpected RPC: ${String(method)}`);
      },
    },
    close() {
      counters.closes += 1;
      closeLog.push(connOrdinal);
    },
  });

  const spawnAgent = (
    _agentDefinition: unknown,
    _cwd: unknown,
    spawnOptions?: { onRetired?: () => void },
  ): SpawnedAgent & { forceKill(): void } => {
    counters.spawns += 1;
    spawnOrdinal = counters.spawns;
    const ordinal = spawnOrdinal;
    let retired = false;
    // FIX-15: the production adapter releases ownership through
    // SpawnOptions.onRetired — fire it once on actual retirement.
    const observeRetired = (): void => {
      if (retired) return;
      retired = true;
      try { spawnOptions?.onRetired?.(); } catch { /* observer errors never disturb retirement */ }
    };
    // 13-05: full SpawnedAgent surface — discoveryListing wires
    // stderr/crash/exit observation on every spawned child.
    // Idempotent like the production owner: the shutdown inventory may
    // initiate ordinary retirement before the branch/map teardown does;
    // one completion, one counted kill.
    return fakeSpawned({
      idempotentKill: true,
      kill: () => options.kill?.(ordinal),
      onKill: () => {
        counters.kills += 1;
        killLog.push(ordinal);
      },
      onForceKill: () => {
        counters.kills += 1;
        killLog.push(ordinal);
        forceLog.push(ordinal);
      },
      onRetired: observeRetired,
    });
  };

  return {
    fakeConnection,
    spawnAgent,
    sdkClientModule: (realSdk) => ({
      ...realSdk,
      client: () => ({
        connect: () => {
          if (options.connect !== undefined) return options.connect(spawnOrdinal);
          if (connectFailuresLeft > 0) {
            connectFailuresLeft -= 1;
            throw new Error(`discovery connect failure (spawn ${spawnOrdinal})`);
          }
          return fakeConnection(spawnOrdinal);
        },
      }),
    }),
    spawnModule: () => ({
      warmShellEnv: async () => {},
      captureShellEnv: () => ({}),
      spawnAgent,
    }),
    listConnLog,
    cursors,
    authRequests,
    listCwds,
    killLog,
    forceLog,
    closeLog,
    currentSpawnOrdinal: () => spawnOrdinal,
  };
}
