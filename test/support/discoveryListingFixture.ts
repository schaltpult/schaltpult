// Shared discovery-listing fixtures: the hostile target, the real-spawn and
// fake-dependency listing builders, and the terminal-line predicates.

import { client } from "@agentclientprotocol/sdk/unstable";
import { spawnAgent } from "../../src/connection/spawn.js";
import { connectTransport } from "../../src/connection/transport.js";
import {
  createDiscoveryListing,
  type DiscoveryDeps,
  type DiscoveryEvent,
} from "../../src/discovery/discoveryListing.js";
import type { DiscoveryTarget } from "../../src/discovery/discoveryIdentity.js";
import type { InitializeResult } from "../../src/connection/initializeTypes.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { isAuthRequired } from "../../src/util/errors.js";
import { mockSpawnedAgent } from "./agentFixtures.js";
import { createRecordingLog, type RecordingLog } from "./recordingLog.js";
import { testV1Connection } from "./testInitialize.js";

export type ObservedDiscoveryEvent = { target: DiscoveryTarget; event: DiscoveryEvent };

/** The hostile target every discovery-listing suite exercises. */
export function discoveryTarget(
  agentName = "hostile",
  over: Partial<DiscoveryTarget> = {},
): DiscoveryTarget {
  return { agentName, cwd: process.cwd(), generation: 1, launchIdentity: agentName, ...over };
}

/** The repeated terminal failure-line predicate for one agent. */
export function discoveryFailedLines(
  recorded: RecordingLog,
  agentName = "hostile",
): RecordingLog["entries"] {
  const marker = `discoveryListing[${agentName}]: listing failed`;
  return recorded.entries.filter((entry) => entry.line.includes(marker));
}

/** The terminal failure/auth-line predicate for one agent. */
export function discoveryTerminalLines(
  recorded: RecordingLog,
  agentName = "hostile",
): RecordingLog["entries"] {
  const prefix = `discoveryListing[${agentName}]: `;
  return recorded.entries.filter(
    (entry) =>
      entry.line.includes(`${prefix}listing failed`)
      || entry.line.includes(`${prefix}authentication required`),
  );
}

export type DiscoveryListingFixture = {
  listing: ReturnType<typeof createDiscoveryListing>;
  events: ObservedDiscoveryEvent[];
  recorded: RecordingLog;
  dispose(): Promise<void>;
  terminalLines(agentName?: string): RecordingLog["entries"];
  failedLines(agentName?: string): RecordingLog["entries"];
};

export type RealDiscoveryListingOptions = {
  clientName: string;
  recorded?: RecordingLog;
} & Partial<
  Pick<
    DiscoveryDeps,
    | "isTrusted"
    | "hasConsent"
    | "spawnAgent"
    | "connect"
    | "initialize"
    | "isAuthIntent"
    | "versionCache"
    | "log"
    | "onEvent"
    | "startTimeoutMs"
    | "answerTimeoutMs"
  >
>;

/** A discovery listing over the real spawn/transport/client seams. */
export function realDiscoveryListingFixture(options: RealDiscoveryListingOptions): DiscoveryListingFixture {
  const recorded = options.recorded ?? createRecordingLog();
  const events: ObservedDiscoveryEvent[] = [];
  const connect = options.connect ?? ((child: Parameters<typeof connectTransport>[0]) => {
    const app = client({ name: options.clientName });
    return testV1Connection(app.connect(connectTransport(child)));
  });
  const listing = createDiscoveryListing({
    isTrusted: options.isTrusted ?? (() => true),
    hasConsent: options.hasConsent ?? (() => true),
    spawnAgent: options.spawnAgent ?? spawnAgent,
    connect,
    initialize: options.initialize ?? ((_agentName, peer: AcpPeer) => peer.initialize()),
    isAuthIntent: options.isAuthIntent ?? isAuthRequired,
    log: options.log ?? recorded.log,
    onEvent: (target, event) => {
      events.push({ target, event });
      options.onEvent?.(target, event);
    },
    ...(options.versionCache !== undefined ? { versionCache: options.versionCache } : {}),
    ...(options.startTimeoutMs !== undefined ? { startTimeoutMs: options.startTimeoutMs } : {}),
    ...(options.answerTimeoutMs !== undefined ? { answerTimeoutMs: options.answerTimeoutMs } : {}),
  });
  return {
    listing,
    events,
    recorded,
    dispose: () => listing.dispose(),
    terminalLines: (agentName = "hostile") => discoveryTerminalLines(recorded, agentName),
    failedLines: (agentName = "hostile") => discoveryFailedLines(recorded, agentName),
  };
}

export type FakeDiscoveryListingOptions = {
  recorded?: RecordingLog;
  isTrusted?: () => boolean;
  hasConsent?: () => boolean;
  spawnAgent?: DiscoveryDeps["spawnAgent"];
  connect?: DiscoveryDeps["connect"];
  initialize?: DiscoveryDeps["initialize"];
  isAuthIntent?: DiscoveryDeps["isAuthIntent"];
  startTimeoutMs?: number;
  answerTimeoutMs?: number;
  onEvent?: DiscoveryDeps["onEvent"];
};

type FakePeer = {
  listSessions(params: { cwd: string; cursor?: string }): Promise<unknown>;
  authenticate(): Promise<void>;
};

/** A discovery listing over fake dependencies; tests override the seams they exercise. */
export function fakeDiscoveryListingFixture(
  options: FakeDiscoveryListingOptions = {},
): DiscoveryListingFixture {
  const recorded = options.recorded ?? createRecordingLog();
  const events: ObservedDiscoveryEvent[] = [];
  const peer: FakePeer = {
    listSessions: async () => ({ sessions: [], nextCursor: null }),
    authenticate: async () => {},
  };
  const listing = createDiscoveryListing({
    isTrusted: options.isTrusted ?? (() => true),
    hasConsent: options.hasConsent ?? (() => true),
    spawnAgent: options.spawnAgent ?? (() => mockSpawnedAgent()),
    connect: options.connect ?? (() => ({ peer: peer as unknown as AcpPeer, close: () => {} })),
    initialize: options.initialize
      ?? (async () => ({ authMethods: [], capabilities: { sessionList: true } } as unknown as InitializeResult)),
    isAuthIntent: options.isAuthIntent
      ?? ((error) => error instanceof Error && error.message.includes("auth-required")),
    log: recorded.log,
    onEvent: (target, event) => {
      events.push({ target, event });
      options.onEvent?.(target, event);
    },
    ...(options.startTimeoutMs !== undefined ? { startTimeoutMs: options.startTimeoutMs } : {}),
    ...(options.answerTimeoutMs !== undefined ? { answerTimeoutMs: options.answerTimeoutMs } : {}),
  });
  return {
    listing,
    events,
    recorded,
    dispose: () => listing.dispose(),
    terminalLines: (agentName = "hostile") => discoveryTerminalLines(recorded, agentName),
    failedLines: (agentName = "hostile") => discoveryFailedLines(recorded, agentName),
  };
}
