// Shared fake-ctx harness for the promptDelivery suites: the delivery/queue
// module through its public surface without a real agent.

import assert from "node:assert/strict";
import type {
  createPromptDelivery,
  PromptDelivery,
  PromptDeliveryCtx,
} from "../../src/chat/promptDelivery.js";
import type { PeerCapabilities } from "../../src/connection/initializeTypes.js";
import type { ChatAggregateDeps, GenerationOwner } from "../../src/chat/chatTypes.js";
import type { SessionBinding } from "../../src/connection/sessionBinding.js";
import type { QueuedPromptProjection } from "../../src/chat/promptQueue.js";
import { createRequestTracker } from "../../src/chat/requestTracker.js";
import { createSessionRouter } from "../../src/subagents/router.js";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import { fakePeer } from "./fakePeer.js";
import { noopLog } from "../../src/util/log.js";
import { sinkLog } from "./recordingLog.js";
import { createPromptDelivery as createDelivery } from "../../src/chat/promptDelivery.js";

export function makeOwner(version: 1 | 2, opts: { sessionId?: string; capabilities?: PeerCapabilities } = {}): GenerationOwner {
  const owner: GenerationOwner = {
    identity: { chatId: "fake-chat", generation: 1 },
    tracker: createRequestTracker(noopLog),
    cancellation: new AbortController(),
    retired: false,
    pendingUpdates: [],
    foregroundSeen: false,
    interactions: [],
    answered: [],
    answeredElicitations: [],
    router: createSessionRouter(() => undefined),
    ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
  };
  owner.connection = { peer: fakePeer(version), close: () => {} };
  if (opts.capabilities !== undefined) owner.capabilities = opts.capabilities;
  return owner;
}

export type Records = {
  queued: QueuedPromptProjection[];
  delivered: string[];
  failures: string[];
  settled: Array<{ actionId: string; outcome: string }>;
  dropped: string[];
  rows: string[];
  logs: string[];
};

export type Harness = {
  delivery: PromptDelivery;
  records: Records;
  owner: GenerationOwner;
  setDisposed(disposed: boolean): void;
};

export function makeHarness(options: {
  version?: 1 | 2;
  binding?: SessionBinding;
  turn?: "idle" | "running";
  lifecycle?: "initial" | "connecting" | "ready" | "crashed";
  connection?: boolean;
  capabilities?: PeerCapabilities;
  disposed?: boolean;
} = {}): Harness {
  const records: Records = { queued: [], delivered: [], failures: [], settled: [], dropped: [], rows: [], logs: [] };
  const owner = makeOwner(options.version ?? 1, { sessionId: "s1", ...(options.capabilities !== undefined ? { capabilities: options.capabilities } : {}) });
  if (options.connection === false) owner.connection = undefined;
  let binding: SessionBinding = options.binding ?? { state: "established", sessionId: "s1", intent: { kind: "first-send" } };
  let turn: "idle" | "running" = options.turn ?? "idle";
  let lifecycle: "initial" | "connecting" | "ready" | "crashed" = options.lifecycle ?? "ready";
  let disposed = options.disposed ?? false;
  let seq = 0;
  const deps: ChatAggregateDeps = {
    spawnAgent: () => { throw new Error("not used"); },
    createConnection: () => { throw new Error("not used"); },
    initialize: async () => { throw new Error("not used"); },
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: sinkLog((line) => records.logs.push(line)),
    emit: () => {},
    onStateChange: () => {},
    onQueuedChange: (projection) => records.queued.push(projection),
    onQueuedDelivery: (delivery) => records.delivered.push(delivery.text),
    onQueuedDeliveryFailure: (failure) => records.failures.push(failure.text),
  };
  const ctx: PromptDeliveryCtx = {
    chatId: "fake-chat",
    cwd: "/ws",
    deps,
    owns: () => true,
    reducer: createTimelineReducer("fake-chat"),
    rewinding: () => false,
    isDisposed: () => disposed,
    current: () => owner,
    lifecycle: () => ({ phase: lifecycle }),
    turn: () => ({ phase: turn }),
    binding: () => binding,
    setBinding: (next) => { binding = next; },
    setCreatingSession: () => {},
    firstPromptPending: () => owner.sessionId === undefined,
    markSessionCreated: () => {},
    markPromptSent: () => {},
    protocolVersionOf: (o) => o.connection?.peer.protocolVersion,
    nextQueueId: () => `queued-${++seq}`,
    sessionOptionsCache: {
      initialConfigOptions: () => [],
      adoptNewSession: async () => {},
    },
    drainPending: () => {},
    observeActivity: () => {},
    applyTurn: () => true,
    emitOp: () => {},
    emitHostRow: (item) => records.rows.push(item.type),
    nextRowId: (prefix) => `${prefix}-${++seq}`,
    // The aggregate writes the row and raises the bar entry; the harness only counts the row.
    emitRecord: () => { records.rows.push("notice"); },
    limitName: () => undefined,
    promptFailureSpec: (_error, localDetail) => ({ code: "prompt.failed", params: { detail: localDetail } }),
    reanchor: () => {},
    settleV2Insertion: () => {},
    applyUpdate: () => true,
    routeAuthError: () => {},
    routePromptAuthError: () => {},
    notifyStateChange: () => {},
    noteV2Insertion: () => {},
  };
  return { delivery: createDelivery(ctx), records, owner, setDisposed: (value) => { disposed = value; } };
}

export const states = (records: Records) => records.queued.map((projection) => projection.items.map((item) => item.state));

export const compactQueued = (projections: QueuedPromptProjection[]): string[] =>
  projections.map((projection) =>
    [
      String(projection.count),
      projection.lastDelta ?? "-",
      projection.paused === true ? "paused" : "-",
      projection.items.map((item) =>
        `${item.preview}:${item.state ?? "-"}${item.cancelable === true ? ":c" : ""}`).join(","),
    ].join("|"));

export const HELD_CANCEL_CAPABILITIES: PeerCapabilities = {
  loadSession: false,
  prompt: true,
  mcp: false,
  session: true,
  sessionList: false,
  sessionResume: false,
  sessionClose: true,
  auth: false,
  providers: false,
  nes: false,
  promptImage: false,
  promptAudio: false,
  promptEmbeddedContext: false,
  sessionDelete: false,
  sessionTitle: false,
  sessionFork: false,
  sessionOptions: false, authStatus: false, authLogout: false, quota: false,
  additionalDirectories: false,
  mcpStdio: false,
  mcpHttp: false,
  heldPromptCancel: true,
};
