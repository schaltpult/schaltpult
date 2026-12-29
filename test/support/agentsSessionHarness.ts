// A hand-built project runtime for the host Agents session (57 review fixes).
// The session reads only a narrow surface of the runtime — catalog, consent,
// stores and the discovery registry — so the lifecycle races and the fact
// propagation can be driven deterministically without a child process: a
// release can be held open, a consent write can fail, every notification and
// mutation is recorded.
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { SessionCapabilityRecord } from "../../src/discovery/capabilityCache.js";
import type { HistoryEntry } from "../../src/chat/historyStore.js";
import type { DiscoveryOperationState } from "../../src/server/discoveryOperations.js";
import type { ProjectRuntime } from "../../src/server/projectTypes.js";
import type { ProjectEvent, ProjectEvents } from "../../src/server/projectEvents.js";
import { createAgentsSession, type AgentsSession } from "../../src/server/agentsSession.js";
import { deferred } from "./deferred.js";

export const AGENT = "alpha";
export const CWD = "/work/project";

export type Gate = {
  promise: Promise<void>;
  open(): void;
  /** Reject a held operation (e.g. a failing durable write). */
  reject(error: unknown): void;
};

export function gate(): Gate {
  const deferredGate = deferred<void>();
  return {
    promise: deferredGate.promise,
    open: () => deferredGate.resolve(),
    reject: (error: unknown) => deferredGate.reject(error),
  };
}

export type HarnessOptions = {
  consented?: boolean;
  /** `null` = capabilities unknown (cold: the agent was never spawned). */
  caps?: SessionCapabilityRecord | null;
  entries?: HistoryEntry[];
};

export type Harness = {
  session: AgentsSession;
  catalog: CatalogEntry[];
  /** Operation ids started, in order. */
  started: string[];
  /** Operation ids whose release was requested (a release is idempotent). */
  released: Set<string>;
  /** Hold the NEXT release of this operation id until the gate opens. */
  holdRelease(operationId: string): Gate;
  /** Hold the NEXT discovery start's result (after its first notification). */
  holdStart(): Gate;
  /** Operation ids started and not released: the children still alive. */
  live(): string[];
  /** Local history rows (mutable) and every forget that reached the store. */
  entries: HistoryEntry[];
  rawForgets: string[];
  recorderForgets: string[];
  /** Project facts published on the hub. */
  published: ProjectEvent[];
  /** Consent grants currently held in memory, and the durable-write seam. */
  granted: Set<string>;
  setFlush(flush: () => Promise<void>): void;
  /** Snapshot requests, with their `force` flag. */
  posts: boolean[];
  /** Rebind the session to another project id (the connection moved). */
  setProjectId(projectId: string | undefined): void;
};

export function createHarness(options: HarnessOptions = {}): Harness {
  const started: string[] = [];
  const released = new Set<string>();
  const holds = new Map<string, Gate>();
  let startHold: Gate | undefined;
  const catalog: CatalogEntry[] = [{ name: AGENT, agentDefinition: { command: "alpha-agent", args: ["--acp"] } }];
  const entries: HistoryEntry[] = [...(options.entries ?? [])];
  const rawForgets: string[] = [];
  const recorderForgets: string[] = [];
  const published: ProjectEvent[] = [];
  const posts: boolean[] = [];
  const granted = new Set<string>();
  if (options.consented !== false) granted.add(AGENT);
  let flush: () => Promise<void> = async () => undefined;
  let boundProject: string | undefined = "p1";
  const caps: SessionCapabilityRecord | undefined = options.caps === null
    ? undefined
    : options.caps ?? { sessionList: true, loadSession: true, sessionResume: false };

  const discovery = {
    withoutDeleted: <Row>(_agentName: string, _generation: number, rows: readonly Row[]): Row[] => [...rows],
    async start(_agentName: string, startOptions?: { onChange?(state: DiscoveryOperationState): void }) {
      const operationId = `op${started.length + 1}`;
      started.push(operationId);
      // The first notification carries the minted identity, before any spawn.
      startOptions?.onChange?.({
        operationId,
        generation: started.length,
        agentName: AGENT,
        cwd: CWD,
        listing: undefined,
        authMethods: [],
        retired: false,
        outcome: undefined,
      });
      const hold = startHold;
      startHold = undefined;
      if (hold !== undefined) await hold.promise;
      return { operationId, generation: started.length, outcome: { status: "ok", nextCursor: "next" } };
    },
    async release(operationId: string): Promise<void> {
      const hold = holds.get(operationId);
      if (hold !== undefined) {
        holds.delete(operationId);
        await hold.promise;
      }
      released.add(operationId);
    },
  };

  function drop(sessionId: string): void {
    const index = entries.findIndex(entry => entry.sessionId === sessionId);
    if (index >= 0) entries.splice(index, 1);
  }

  const runtime = {
    projectId: "p1",
    canonicalDir: CWD,
    catalog: () => catalog,
    consent: {
      has: (agentName: string) => granted.has(agentName),
      grant: (agentName: string) => void granted.add(agentName),
      revoke: (agentName: string) => void granted.delete(agentName),
      flush: () => flush(),
    },
    discovery,
    application: () => undefined,
    stores: () => ({
      capabilities: {
        get: () => caps,
        snapshot: () => (caps === undefined ? {} : { [AGENT]: caps }),
      },
      history: {
        snapshot: () => [...entries],
        entryFor: (agentName: string, cwd: string, sessionId: string) =>
          entries.find(entry => entry.agentName === agentName && entry.cwd === cwd && entry.sessionId === sessionId),
        // The RAW store: it never reaches the project's change listeners.
        forget: (_agentName: string, _cwd: string, sessionId: string) => {
          rawForgets.push(sessionId);
          drop(sessionId);
        },
      },
      // The NOTIFYING seam: every bound tab re-projects after it.
      recorder: {
        forget: (_agentName: string, _cwd: string, sessionId: string) => {
          recorderForgets.push(sessionId);
          drop(sessionId);
        },
      },
    }),
  } as unknown as ProjectRuntime;

  const events: ProjectEvents = {
    publish: (_projectId, event) => void published.push(event),
    subscribe: () => () => undefined,
    projectIds: () => [],
  };
  const session = createAgentsSession({
    projectId: () => boundProject,
    runtime: () => runtime,
    catalogFor: () => catalog,
    projectEvents: events,
    now: () => 0,
    requestSnapshot: force => void posts.push(force === true),
  });

  return {
    session,
    catalog,
    started,
    released,
    holdRelease(operationId) {
      const hold = gate();
      holds.set(operationId, hold);
      return hold;
    },
    holdStart() {
      startHold = gate();
      return startHold;
    },
    live: () => started.filter(operationId => !released.has(operationId)),
    entries,
    rawForgets,
    recorderForgets,
    published,
    granted,
    setFlush(next) {
      flush = next;
    },
    posts,
    setProjectId(projectId) {
      boundProject = projectId;
    },
  };
}
