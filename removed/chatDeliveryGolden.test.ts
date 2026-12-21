// 8A (M-1) characterisation: a seeded scenario driver over the REAL
// createChatAggregate records every observable fact of the prompt-delivery
// lifecycle. The frozen fixture was recorded against the pre-union code and
// must stay byte-identical after the state-machine refactor.
//
// The fake peer mirrors the hand-built AcpPeer used by chatV2QueueDrain: one
// in-flight session/prompt per chat, v2 `onSent` before the wire call, and
// held-prompt cancel through the per-request AbortSignal. No timers drive the
// aggregate here; every step is flushed on setImmediate ticks.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { PromptTooLargeError } from "../src/attachments/promptBudget.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatAggregateDeps, ChatConnection, ChatHooks } from "../src/chat/chatTypes.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import type { AcpPeer, NewSessionResult, PromptParams, PromptResult } from "../src/protocol/peer.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { QueuedPromptProjection } from "../src/chat/promptQueue.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { makeRandom } from "./support/goldenHarness.js";

const ROOT = join(__dirname, "..", "..");
const GOLDEN_PATH = join(ROOT, "test", "fixtures", "chatDeliveryGolden.json");
const RECORD = process.env.CHAT_DELIVERY_GOLDEN === "record";
const SEED = 0x8a_d311;
const SEQUENCES = 3_000;

const flushTicks = async (count = 6): Promise<void> => {
  for (let i = 0; i < count; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the only randomness in this file.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Fake peer fixture (same contract as test/chatV2QueueDrain.test.ts).
// ---------------------------------------------------------------------------
const BASE_CAPABILITIES: PeerCapabilities = {
  loadSession: true,
  prompt: true,
  mcp: true,
  session: true,
  sessionList: true,
  sessionResume: true,
  sessionClose: true,
  auth: false,
  providers: false,
  nes: false,
  promptImage: true,
  promptAudio: true,
  promptEmbeddedContext: true,
  sessionDelete: false,
  additionalDirectories: true,
  mcpStdio: true,
  mcpHttp: true,
  heldPromptCancel: false,
};

type PromptRecord = {
  n: number;
  version: ProtocolVersion;
  text: string;
  key?: string;
  signal: boolean;
};

type PendingPrompt = {
  record: PromptRecord;
  deferred: Deferred<PromptResult>;
  params: PromptParams;
};

type Fixture = ReturnType<typeof makeFixture>;

function makeFixture(version: ProtocolVersion, heldPromptCancel: boolean) {
  let currentHooks: ChatHooks | undefined;
  let connectionVersion = version;
  const prompts: PendingPrompt[] = [];
  const promptRecords: PromptRecord[] = [];
  const cancels: string[] = [];
  const queued: QueuedPromptProjection[] = [];
  const restored: Array<{ text: string; reason: string }> = [];
  const dropped: string[] = [];
  const settled: Array<{ actionId: string; outcome: string }> = [];
  const gates: Array<Deferred<void>> = [];
  const gateByPath = new Map<string, Deferred<void>>();
  let promptSeq = 0;
  let directSeq = 0;
  let closed = false;

  const capabilities = (v: ProtocolVersion): PeerCapabilities => ({
    ...BASE_CAPABILITIES,
    heldPromptCancel: v === 2 && heldPromptCancel,
  });

  function rejectPending(reason: RequestError): void {
    for (const pending of prompts.splice(0)) {
      pending.deferred.reject(reason);
    }
  }

  function connectionFor(v: ProtocolVersion): ChatConnection {
    const caps = capabilities(v);
    const peer: AcpPeer = {
      protocolVersion: v,
      signal: new AbortController().signal,
      closed: new Promise<void>(() => {}),
      initialize: async (): Promise<InitializeResult> => ({
        protocolVersion: v,
        agentInfo: { name: "fake-delivery", version: "1" },
        capabilities: caps,
        authMethods: [],
      }),
      newSession: async (): Promise<NewSessionResult> => ({ sessionId: "s1" }),
      openSession: async () => ({}),
      listSessions: async () => ({ sessions: [] }),
      closeSession: async () => {},
      prompt: (params) => {
        const pending = deferred<PromptResult>();
        const record: PromptRecord = {
          n: ++promptSeq,
          version: v,
          text: params.prompt
            .map((block) => (block.type === "text" ? block.text : `<${block.type}>`))
            .join(""),
          ...(params.idempotencyKey !== undefined ? { key: params.idempotencyKey } : {}),
          signal: params.signal !== undefined,
        };
        promptRecords.push(record);
        const entry: PendingPrompt = { record, deferred: pending, params };
        prompts.push(entry);
        const abort = (): void => {
          const index = prompts.indexOf(entry);
          if (index < 0) return;
          prompts.splice(index, 1);
          pending.reject(new RequestError(-32800, "cancelled"));
        };
        params.signal?.addEventListener("abort", abort, { once: true });
        return pending.promise;
      },
      cancel: async (sessionId) => {
        cancels.push(sessionId);
        rejectPending(new RequestError(-32800, "cancelled"));
      },
      setConfigOption: async () => ({}),
      authenticate: async () => {},
      close: () => {},
    };
    return { peer, close: () => {} };
  }

  const deps: ChatAggregateDeps = {
    spawnAgent: () => fakeSpawned(),
    createConnection: (_child, hooks): ChatConnection => {
      currentHooks = hooks;
      return connectionFor(connectionVersion);
    },
    initialize: (peer) => peer.initialize(),
    resolveLaunchAgentDefinition: () => ({
      kind: "available",
      agentDefinition: { command: "fake-delivery", protocol: connectionVersion === 2 ? "v2" : "v1" },
    }),
    isAuthIntent: () => false,
    log: () => {},
    emit: () => {},
    onStateChange: () => {},
    onQueuedChange: (projection) => queued.push(projection),
    onQueuedDeliveryFailure: (failure) => restored.push({ text: failure.text, reason: failure.reason }),
    onQueuedItemDropped: (actionId) => dropped.push(actionId),
    onQueuedDeliverySettled: (entry) => settled.push({ actionId: entry.actionId, outcome: entry.outcome }),
    resolveAttachmentPath: async (path) => {
      const gate = gateByPath.get(path);
      if (gate !== undefined) await gate.promise;
      return path;
    },
    readAttachmentBytes: async () => new Uint8Array([1]),
  };

  const definition: AgentDefinition = { command: "fake-delivery", protocol: version === 2 ? "v2" : "v1" };
  const chatComplete = createChatAggregate({ agentDefinition: definition, cwd: "/ws", chatId: "chat-delivery", deps });

  return {
    chat: chatComplete,
    prompts,
    promptRecords,
    cancels,
    queued,
    restored,
    dropped,
    settled,
    gates,
    gateByPath,
    capabilitiesFor: capabilities,
    get closed() {
      return closed;
    },
    markClosed(): void {
      closed = true;
    },
    setNextVersion(v: ProtocolVersion): void {
      connectionVersion = v;
    },
    sendUpdate(update: unknown): void {
      if (chatComplete.state().sessionId === undefined) return;
      currentHooks?.onUpdate({ sessionId: chatComplete.state().sessionId, update });
    },
    rejectAll(): void {
      rejectPending(new RequestError(-32800, "cleanup"));
    },
    nextDirectKey(): string {
      directSeq += 1;
      return `direct-${directSeq}`;
    },
    projection: (): QueuedPromptProjection => chatComplete.queuedProjection(),
    notices(): string[] {
      return chatComplete
        .snapshot()
        .items.filter((item) => item.type === "notice")
        .map((item) => (item as { text: string }).text);
    },
    users(): string[] {
      return chatComplete
        .snapshot()
        .items.filter((item) => item.type === "user")
        .map((item) => (item as { text: string }).text);
    },
    state(): { lifecycle: string; turn: string; binding: string } {
      const state = chatComplete.state();
      return { lifecycle: state.lifecycle.phase, turn: state.turn.phase, binding: state.binding.state };
    },
  };
}

type Gate = Deferred<void>;

// ---------------------------------------------------------------------------
// Operation model.
// ---------------------------------------------------------------------------
type Op =
  | { kind: "directPrompt"; text: string }
  | { kind: "enqueue"; text: string; owned: boolean; gated: boolean; key: boolean }
  | {
      kind: "settle";
      target: "first" | "last";
      how: "inserted" | "cancelled" | "failed" | "hold" | "too-large";
    }
  | { kind: "foregroundIdle" }
  | { kind: "stop" }
  | { kind: "removeDelivering" }
  | { kind: "removeQueued" }
  | { kind: "clearQueued" }
  | { kind: "release" }
  | { kind: "reconnect"; version: ProtocolVersion }
  | { kind: "close" };

type Scenario =
  | "basic"
  | "gated-cancel"
  | "sent-cancel"
  | "stop-ownerless-inserted"
  | "stop-ownerless-cancelled"
  | "stop-owned"
  | "stop-queued"
  | "restore-latch"
  | "hold"
  | "too-large"
  | "reconnect"
  | "close-in-flight"
  | "fuzz";

const SCENARIOS: Scenario[] = [
  "basic",
  "gated-cancel",
  "sent-cancel",
  "stop-ownerless-inserted",
  "stop-ownerless-cancelled",
  "stop-owned",
  "stop-queued",
  "restore-latch",
  "hold",
  "too-large",
  "reconnect",
  "close-in-flight",
  "fuzz",
];

function buildOps(scenario: Scenario, version: ProtocolVersion, rand: () => number, index: number): Op[] {
  const text = (label: string): string => `${scenario}-${index}-${label}`;
  const enqueue = (label: string, owned: boolean, gated: boolean): Op => ({
    kind: "enqueue",
    text: text(label),
    owned,
    gated,
    key: true,
  });
  const settle = (target: "first" | "last", how: "inserted" | "cancelled" | "failed" | "hold" | "too-large"): Op => ({
    kind: "settle",
    target,
    how,
  });
  switch (scenario) {
    case "basic":
      return [
        { kind: "directPrompt", text: text("base") },
        enqueue("q1", rand() < 0.5, false),
        settle("first", "inserted"),
        settle("first", "inserted"),
        enqueue("q2", rand() < 0.5, false),
        settle("first", "inserted"),
      ];
    case "gated-cancel":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", rand() < 0.5, true),
        { kind: "removeDelivering" },
        { kind: "release" },
        settle("first", "inserted"),
        settle("first", "inserted"),
      ];
    case "sent-cancel":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", true, false),
        { kind: "removeDelivering" },
        settle("first", "cancelled"),
        settle("first", "inserted"),
      ];
    case "stop-ownerless-inserted":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", false, true),
        enqueue("q2", false, false),
        { kind: "stop" },
        { kind: "release" },
        settle("first", "inserted"),
      ];
    case "stop-ownerless-cancelled":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", false, true),
        enqueue("q2", false, false),
        { kind: "stop" },
        { kind: "release" },
        settle("first", "cancelled"),
      ];
    case "stop-owned":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", true, true),
        enqueue("q2", true, false),
        { kind: "stop" },
        { kind: "release" },
        settle("first", "cancelled"),
      ];
    case "stop-queued":
      return [
        { kind: "directPrompt", text: text("base") },
        enqueue("q1", false, false),
        { kind: "stop" },
        settle("first", "cancelled"),
        settle("first", "inserted"),
      ];
    case "restore-latch":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", false, false),
        settle("first", "cancelled"),
        enqueue("q2", false, false),
        settle("first", "cancelled"),
        enqueue("q3", true, false),
        settle("first", "inserted"),
      ];
    case "hold":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", rand() < 0.5, false),
        settle("first", "hold"),
        settle("first", "inserted"),
      ];
    case "too-large":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", false, false),
        settle("first", "too-large"),
        settle("first", "inserted"),
        enqueue("q2", true, false),
        settle("first", "too-large"),
      ];
    case "reconnect":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", rand() < 0.5, false),
        { kind: "reconnect", version: version === 1 ? 2 : 1 },
        settle("first", "cancelled"),
        enqueue("q2", rand() < 0.5, false),
        settle("first", "inserted"),
      ];
    case "close-in-flight":
      return [
        { kind: "directPrompt", text: text("base") },
        settle("first", "inserted"),
        enqueue("q1", rand() < 0.5, false),
        { kind: "close" },
      ];
    case "fuzz": {
      const pool: Array<() => Op> = [
        () => ({ kind: "directPrompt", text: text(`f${Math.floor(rand() * 1000)}`) }),
        () => enqueue(`f${Math.floor(rand() * 1000)}`, rand() < 0.5, rand() < 0.4),
        () => settle(rand() < 0.5 ? "first" : "last", "inserted"),
        () => settle(rand() < 0.5 ? "first" : "last", "cancelled"),
        () => settle("first", "failed"),
        () => settle("first", "hold"),
        () => settle("first", "too-large"),
        () => ({ kind: "stop" }),
        () => ({ kind: "removeDelivering" }),
        () => ({ kind: "removeQueued" }),
        () => ({ kind: "clearQueued" }),
        () => ({ kind: "release" }),
        () => ({ kind: "foregroundIdle" }),
      ];
      const length = 4 + Math.floor(rand() * 7);
      const ops: Op[] = [];
      for (let i = 0; i < length; i += 1) ops.push(pool[Math.floor(rand() * pool.length)]!());
      return ops;
    }
  }
}

type SequenceSpec = {
  scenario: Scenario;
  version: ProtocolVersion;
  heldPromptCancel: boolean;
  ops: Op[];
};

function generateSequences(): SequenceSpec[] {
  return Array.from({ length: SEQUENCES }, (_, index) => {
    const rand = makeRandom(SEED + index * 7919);
    const scenario = SCENARIOS[index % SCENARIOS.length]!;
    const version: ProtocolVersion = (index + Math.floor(rand() * 2)) % 2 === 0 ? 2 : 1;
    const heldPromptCancel = rand() < 0.5;
    return { scenario, version, heldPromptCancel, ops: buildOps(scenario, version, rand, index) };
  });
}

// ---------------------------------------------------------------------------
// Observation records.
// ---------------------------------------------------------------------------
type PromptDelta = { n: number; version: ProtocolVersion; text: string; key?: string; signal: boolean };

type StepRecord = {
  op: string;
  result: unknown;
  queuedChanges: QueuedPromptProjection[];
  projection: QueuedPromptProjection;
  prompts: PromptDelta[];
  cancels: string[];
  notices: string[];
  users: string[];
  restored: Array<{ text: string; reason: string }>;
  dropped: string[];
  settled: Array<{ actionId: string; outcome: string }>;
  state: { lifecycle: string; turn: string; binding: string };
};

type SequenceRecord = {
  scenario: Scenario;
  version: ProtocolVersion;
  heldPromptCancel: boolean;
  steps: StepRecord[];
};

type GoldenSequence = {
  scenario: Scenario;
  version: ProtocolVersion;
  heldPromptCancel: boolean;
  /** Per-sequence gzip+base64 of the plain SequenceRecord.steps array: the
   * raw observations are ~9.5 MB, the frozen fixture ~2.2 MB. Decode with
   * `gunzipSync(Buffer.from(steps, "base64")).toString("utf8")`. */
  steps: string;
};

type GoldenFile = {
  version: 2;
  seed: number;
  sequences: number;
  stepsEncoding: "gzip-base64";
  records: GoldenSequence[];
};

type Marks = {
  queued: number;
  prompts: number;
  cancels: number;
  restored: number;
  dropped: number;
  settled: number;
};

function marksOf(f: Fixture): Marks {
  return {
    queued: f.queued.length,
    prompts: f.promptRecords.length,
    cancels: f.cancels.length,
    restored: f.restored.length,
    dropped: f.dropped.length,
    settled: f.settled.length,
  };
}

function describeOp(op: Op): string {
  switch (op.kind) {
    case "directPrompt":
      return "directPrompt";
    case "enqueue":
      return `enqueue(owned=${op.owned},gated=${op.gated},key=${op.key})`;
    case "settle":
      return `settle(${op.target},${op.how})`;
    case "foregroundIdle":
      return "foregroundIdle";
    case "stop":
      return "stop";
    case "removeDelivering":
      return "removeDelivering";
    case "removeQueued":
      return "removeQueued";
    case "clearQueued":
      return "clearQueued";
    case "release":
      return "release";
    case "reconnect":
      return `reconnect(v${op.version})`;
    case "close":
      return "close";
  }
}

let attachmentSeq = 0;

function attachmentFor(f: Fixture, gated: boolean): AttachmentDraft | undefined {
  if (!gated) return undefined;
  attachmentSeq += 1;
  const id = `att-${attachmentSeq}`;
  const fsPath = `/ws/hold-${attachmentSeq}.txt`;
  const gate = deferred<void>();
  f.gates.push(gate);
  f.gateByPath.set(fsPath, gate);
  return {
    id,
    name: `hold-${attachmentSeq}.txt`,
    uri: `file://${fsPath}`,
    fsPath,
    size: 1,
    mimeType: "text/plain",
    embed: true,
  };
}

async function applyOp(f: Fixture, op: Op): Promise<unknown> {
  switch (op.kind) {
    case "directPrompt": {
      const key = f.chat.protocolVersion() === 2 ? f.nextDirectKey() : undefined;
      const pending = f.chat.prompt(op.text, undefined, key === undefined ? undefined : { idempotencyKey: key });
      void pending.then(() => {}, () => {});
      return "sent";
    }
    case "enqueue": {
      const attachment = attachmentFor(f, op.gated);
      const projection = f.chat.enqueuePrompt(
        op.text,
        attachment === undefined ? undefined : [attachment],
        op.owned ? `action-${op.text}` : undefined,
        op.key ? `key-${op.text}` : undefined,
      );
      return { count: projection.count };
    }
    case "settle": {
      const index = op.target === "last" ? f.prompts.length - 1 : 0;
      const pending = f.prompts[index];
      if (pending === undefined) return "no-prompt";
      f.prompts.splice(index, 1);
      if (op.how === "inserted") {
        pending.deferred.resolve(
          pending.record.version === 2
            ? { accepted: { messageId: `m${pending.record.n}` }, completion: "state" }
            : { accepted: {}, completion: "response", stopReason: "end_turn" },
        );
      } else if (op.how === "cancelled") {
        pending.deferred.reject(new RequestError(-32800, "cancelled"));
      } else if (op.how === "failed") {
        pending.deferred.reject(new RequestError(-32603, "agent exploded"));
      } else if (op.how === "hold") {
        pending.deferred.reject(new RequestError(-32602, "a turn is already in progress"));
      } else {
        pending.deferred.reject(new PromptTooLargeError(9999));
      }
      return { prompt: pending.record.n, version: pending.record.version, how: op.how };
    }
    case "foregroundIdle":
      f.sendUpdate({ kind: "foregroundState", state: "idle" });
      return "idle";
    case "stop": {
      const identity = f.chat.turnIdentity();
      if (identity.status !== "active") return "no-turn";
      return { cancelled: await f.chat.cancelTurn(identity) };
    }
    case "removeDelivering": {
      const row = f.chat.queuedProjection().items.find((item) => item.state !== undefined);
      if (row === undefined) return { outcome: null };
      const before = { id: row.id, state: row.state, cancelable: row.cancelable === true };
      return { ...before, outcome: f.chat.removeQueued(row.id) };
    }
    case "removeQueued": {
      const row = f.chat.queuedProjection().items.find((item) => item.state === undefined);
      if (row === undefined) return { outcome: null };
      return { id: row.id, outcome: f.chat.removeQueued(row.id) };
    }
    case "clearQueued": {
      const before = f.chat.queuedProjection().count;
      f.chat.clearQueued();
      return { cleared: before };
    }
    case "release": {
      const gate = f.gates.shift();
      if (gate === undefined) return "no-gate";
      gate.resolve();
      return "released";
    }
    case "reconnect": {
      f.setNextVersion(op.version);
      try {
        await f.chat.reconnect();
        return "ok";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }
    case "close": {
      await f.chat.close();
      f.markClosed();
      return "closed";
    }
  }
}

function recordStep(f: Fixture, op: Op, result: unknown, marks: Marks): StepRecord {
  return {
    op: describeOp(op),
    result,
    queuedChanges: f.queued.slice(marks.queued),
    projection: f.projection(),
    prompts: f.promptRecords.slice(marks.prompts),
    cancels: f.cancels.slice(marks.cancels),
    notices: f.notices(),
    users: f.users(),
    restored: f.restored.slice(marks.restored),
    dropped: f.dropped.slice(marks.dropped),
    settled: f.settled.slice(marks.settled),
    state: f.state(),
  };
}

const coverage = {
  deliveringRow: 0,
  sentRow: 0,
  cancelableRow: 0,
  notCancelableRow: 0,
  cancelWhileDelivering: 0,
  cancelAfterSent: 0,
  refusedCancel: 0,
  stopped: 0,
  ownerSettled: 0,
  ownerlessRestore: 0,
  deferredRestore: 0,
  holdReinsert: 0,
  reconnect: 0,
  closeInFlight: 0,
  v1Sends: 0,
  v2Sends: 0,
};

async function runSequence(spec: SequenceSpec): Promise<SequenceRecord> {
  const f = makeFixture(spec.version, spec.heldPromptCancel);
  const steps: StepRecord[] = [];
  try {
    await f.chat.start();
    await flushTicks(2);
    let marks = marksOf(f);
    for (const op of spec.ops) {
      const closeHadPending = op.kind === "close" && f.prompts.length > 0;
      const result = await applyOp(f, op);
      await flushTicks(op.kind === "reconnect" || op.kind === "close" ? 8 : 2);
      const step = recordStep(f, op, result, marks);
      steps.push(step);
      marks = marksOf(f);

      for (const change of step.queuedChanges) {
        for (const item of change.items) {
          if (item.state === "delivering") coverage.deliveringRow += 1;
          if (item.state === "sent") coverage.sentRow += 1;
          if (item.cancelable === true) coverage.cancelableRow += 1;
          if (item.state !== undefined && item.cancelable === undefined) coverage.notCancelableRow += 1;
        }
      }
      for (const prompt of step.prompts) {
        if (prompt.version === 1) coverage.v1Sends += 1;
        else coverage.v2Sends += 1;
      }
      if (op.kind === "removeDelivering" && typeof result === "object" && result !== null) {
        const outcome = result as { outcome?: unknown; state?: string };
        if (outcome.outcome === true && outcome.state === "delivering") coverage.cancelWhileDelivering += 1;
        if (outcome.outcome === true && outcome.state === "sent") coverage.cancelAfterSent += 1;
        if (outcome.outcome === false) coverage.refusedCancel += 1;
      }
      if (op.kind === "stop" && typeof result === "object" && result !== null) {
        if ((result as { cancelled?: unknown }).cancelled === true) coverage.stopped += 1;
      }
      if (step.settled.length > 0) coverage.ownerSettled += 1;
      if (step.restored.length > 0) coverage.ownerlessRestore += 1;
      if (op.kind === "settle" && op.how === "inserted" && step.restored.length > 0) coverage.deferredRestore += 1;
      if (op.kind === "settle" && op.how === "hold" && step.projection.count > 0) {
        coverage.holdReinsert += 1;
      }
      if (op.kind === "reconnect" && result === "ok") coverage.reconnect += 1;
      if (op.kind === "close" && closeHadPending) coverage.closeInFlight += 1;
    }
  } finally {
    if (!f.closed) {
      f.rejectAll();
      await flushTicks(4);
      await f.chat.dispose();
      await flushTicks(4);
    }
  }
  return { scenario: spec.scenario, version: spec.version, heldPromptCancel: spec.heldPromptCancel, steps };
}

// ---------------------------------------------------------------------------
// Golden replay / record.
// ---------------------------------------------------------------------------
describe("8A prompt-delivery golden (M-1)", function () {
  this.timeout(600_000);

  it("replays the frozen pre-union delivery observations over 3,000 seeded sequences", async () => {
    const sequences = generateSequences();
    assert.equal(sequences.length, SEQUENCES);
    for (const scenario of SCENARIOS) {
      assert.ok(sequences.some((spec) => spec.scenario === scenario), `scenario ${scenario} generated`);
    }

    if (RECORD) {
      const records: GoldenSequence[] = [];
      for (const spec of sequences) {
        const record = await runSequence(spec);
        records.push({ ...record, steps: gzipSync(JSON.stringify(record.steps), { level: 9 }).toString("base64") });
      }
      const golden: GoldenFile = { version: 2, seed: SEED, sequences: SEQUENCES, stepsEncoding: "gzip-base64", records };
      writeFileSync(GOLDEN_PATH, JSON.stringify(golden));
      return;
    }

    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenFile;
    assert.equal(golden.version, 2);
    assert.equal(golden.seed, SEED);
    assert.equal(golden.sequences, SEQUENCES);
    assert.equal(golden.stepsEncoding, "gzip-base64");
    assert.equal(golden.records.length, sequences.length);
    for (let index = 0; index < sequences.length; index += 1) {
      const spec = sequences[index]!;
      const expected = golden.records[index]!;
      const actual = await runSequence(spec);
      assert.equal(actual.scenario, expected.scenario, `sequence ${index} scenario`);
      assert.equal(actual.version, expected.version, `sequence ${index} version`);
      assert.equal(actual.heldPromptCancel, expected.heldPromptCancel, `sequence ${index} heldPromptCancel`);
      const expectedSteps = JSON.parse(
        gunzipSync(Buffer.from(expected.steps, "base64")).toString("utf8"),
      ) as StepRecord[];
      assert.deepEqual(
        JSON.parse(JSON.stringify(actual.steps)),
        expectedSteps,
        `sequence ${index} (${spec.scenario}, v${spec.version})`,
      );
    }
    // Coverage counters are populated by the replay above.
    assert.ok(coverage.v1Sends > 0, "v1 delivery sends observed");
    assert.ok(coverage.v2Sends > 0, "v2 delivery sends observed");
    assert.ok(coverage.deliveringRow > 0, "delivering projection rows observed");
    assert.ok(coverage.sentRow > 0, "sent projection rows observed");
    assert.ok(coverage.cancelableRow > 0, "cancellable delivering row observed");
    assert.ok(coverage.notCancelableRow > 0, "non-cancellable delivering row observed");
    assert.ok(coverage.cancelWhileDelivering > 0, "cancel while delivering observed");
    assert.ok(coverage.cancelAfterSent > 0, "cancel after sent observed");
    assert.ok(coverage.refusedCancel > 0, "refused cancels observed");
    assert.ok(coverage.stopped > 0, "Stop mid-delivery observed");
    assert.ok(coverage.ownerSettled > 0, "owner-carrying settlements observed");
    assert.ok(coverage.ownerlessRestore > 0, "ownerless draft restores observed");
    assert.ok(coverage.deferredRestore > 0, "deferred restore observed");
    assert.ok(coverage.holdReinsert > 0, "hold re-inserts observed");
    assert.ok(coverage.closeInFlight > 0, "close during delivery observed");
    assert.ok(coverage.reconnect > 0, "owner swaps observed");
  });
});
