// 8B (M-4) characterisation: a seeded scenario driver over the REAL
// attachView closure through startFakeChannel. The fake runtime runs the REAL
// retained-policy stop guard and the same close pipeline shape as
// projects.stop, so every StopOutcome the channel handles is reachable.
//
// Per step the record stores the exact frame digest posted to every socket,
// the full stop/notice frames, each connection's view/focus, the posted
// confirmations and pendingCloseChatId projection, the successor chosen for
// an ended focused chat, the fake runtime's stop calls and the live root order.
// A switch-project step records whether the connection followed or was
// refused by holdsNoProjectState (the channel has no wire projection for it).
//
// The frozen fixture was recorded against the pre-union code (three separate
// variables) and must stay byte-identical after the union refactor.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeChannel,
  type FakeClient,
  type FakeProject,
  type FakeRoot,
} from "./support/fakeRootChannel.js";
import { barrier, bind, canonical, generateSequences as generateSequenceSpecs, hash } from "./support/goldenHarness.js";

const ROOT = join(__dirname, "..", "..");
const GOLDEN_PATH = join(ROOT, "test", "fixtures", "stopFlowGolden.json");
const RECORD = process.env.STOP_FLOW_GOLDEN === "record";
const SEED = 0x8b_2026;
const SEQUENCES = 2_000;
const LIMIT = Math.min(SEQUENCES, Number(process.env.STOP_FLOW_LIMIT ?? SEQUENCES));

const ROOT_CHATS: readonly FakeRoot[] = [
  { chatId: "chat-a" },
  { chatId: "chat-b" },
  { chatId: "chat-c" },
];
const SECOND_ROOTS: readonly FakeRoot[] = [{ chatId: "chat-z" }];

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the only randomness in this file.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Operation model.
// ---------------------------------------------------------------------------
type Slot = "a" | "b";
type ProjectName = "p1" | "p2";

type Op =
  | { kind: "activate"; slot: Slot; chatId: string }
  | { kind: "stop"; slot: Slot; chatId: string }
  | { kind: "close-request"; slot: Slot; chatId: string }
  | { kind: "close-stop"; slot: Slot; chatId: string }
  | { kind: "close-keep"; slot: Slot; chatId: string }
  | { kind: "close-confirm"; slot: Slot; chatId: string }
  | { kind: "close-cancel"; slot: Slot; chatId: string }
  | { kind: "draft"; slot: Slot; chatId: string; text: string }
  | {
      kind: "state";
      project?: ProjectName;
      chatId: string;
      turn: "idle" | "running";
      turnToken: number;
      requests: readonly string[];
      queued: readonly string[];
      generation: number;
    }
  | { kind: "force"; project?: ProjectName }
  | { kind: "resolve"; project?: ProjectName; chatId: string; outcome: "stopped" | "unconfirmed" }
  | { kind: "open-chat"; project?: ProjectName; chatId: string; at: number }
  | { kind: "close-chat"; project?: ProjectName; chatId: string }
  | { kind: "switch"; slot: Slot; to: ProjectName }
  | { kind: "resume"; slot: Slot; mode: "detach" | "pagehide" };

const where = (project: ProjectName | undefined): string => (project === "p2" ? "@p2" : "");

function describeOp(op: Op): string {
  switch (op.kind) {
    case "activate": return `activate(${op.slot},${op.chatId})`;
    case "stop": return `stop(${op.slot},${op.chatId})`;
    case "close-request": return `close-request(${op.slot},${op.chatId})`;
    case "close-stop": return `close-stop(${op.slot},${op.chatId})`;
    case "close-keep": return `close-keep(${op.slot},${op.chatId})`;
    case "close-confirm": return `close-confirm(${op.slot},${op.chatId})`;
    case "close-cancel": return `close-cancel(${op.slot},${op.chatId})`;
    case "draft": return `draft(${op.slot},${op.chatId},${JSON.stringify(op.text)})`;
    case "state": return `state${where(op.project)}(${op.chatId},${op.turn},${op.turnToken},req=[${op.requests.join("|")}],queue=[${op.queued.join("|")}],gen=${op.generation})`;
    case "force": return `force${where(op.project)}(unknown-chat)`;
    case "resolve": return `resolve${where(op.project)}(${op.chatId},${op.outcome})`;
    case "open-chat": return `open-chat${where(op.project)}(${op.chatId},${op.at})`;
    case "close-chat": return `close-chat${where(op.project)}(${op.chatId})`;
    case "switch": return `switch(${op.slot},${op.to})`;
    case "resume": return `resume(${op.slot},${op.mode})`;
  }
}

// ---------------------------------------------------------------------------
// Scenarios. Every op list is fully fixed; the PRNG only toggles harmless
// parameters (a text, a token or an order index), so the replay is identical.
// ---------------------------------------------------------------------------
type ScenarioName =
  | "decision-close"
  | "rich-work"
  | "decision-keep-retry"
  | "draft-self"
  | "draft-other"
  | "cross-tab-attribution"
  | "second-stop-confirming"
  | "second-stop-stopping"
  | "order-change"
  | "cancel-clears-order"
  | "stale"
  | "closing"
  | "unknown"
  | "unconfirmed"
  | "draft-renew"
  | "overview-confirm"
  | "two-in-flight"
  | "resume-retained"
  | "switch-idle"
  | "switch-stopping"
  | "lease-loss"
  | "fuzz";

const SCENARIOS: readonly ScenarioName[] = [
  "decision-close",
  "rich-work",
  "decision-keep-retry",
  "draft-self",
  "draft-other",
  "cross-tab-attribution",
  "second-stop-confirming",
  "second-stop-stopping",
  "order-change",
  "cancel-clears-order",
  "stale",
  "closing",
  "unknown",
  "unconfirmed",
  "draft-renew",
  "overview-confirm",
  "two-in-flight",
  "resume-retained",
  "switch-idle",
  "switch-stopping",
  "lease-loss",
  "fuzz",
];

const running = (chatId: string, token = 1): Op => ({
  kind: "state",
  chatId,
  turn: "running",
  turnToken: token,
  requests: [],
  queued: [],
  generation: 1,
});

function buildOps(scenario: ScenarioName, rand: () => number, index: number): Op[] {
  const text = (label: string): string => `${scenario}-${index}-${label}`;
  switch (scenario) {
    case "decision-close":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "rich-work":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        {
          kind: "state",
          chatId: "chat-a",
          turn: "running",
          turnToken: 9,
          requests: ["req-z", "req-a"],
          queued: ["q-2", "q-1"],
          generation: 4,
        },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "decision-keep-retry":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-keep", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "draft-self":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "draft", slot: "a", chatId: "chat-a", text: text("self") },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-keep", slot: "a", chatId: "chat-a" },
        { kind: "draft", slot: "a", chatId: "chat-a", text: "" },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "draft-other":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "b", chatId: "chat-a" },
        { kind: "draft", slot: "b", chatId: "chat-a", text: text("other") },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "cross-tab-attribution":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "b", chatId: "chat-b" },
        { kind: "draft", slot: "b", chatId: "chat-b", text: text("private") },
        { kind: "stop", slot: "b", chatId: "chat-b" },
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
        { kind: "close-stop", slot: "b", chatId: "chat-b" },
        { kind: "close-cancel", slot: "b", chatId: "chat-b" },
      ];
    case "second-stop-confirming":
      return [
        { kind: "activate", slot: "a", chatId: "chat-b" },
        running("chat-a", 1),
        running("chat-b", 2),
        { kind: "close-request", slot: "a", chatId: "chat-a" },
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "close-stop", slot: "a", chatId: "chat-b" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
      ];
    case "second-stop-stopping":
      return [
        { kind: "activate", slot: "a", chatId: "chat-b" },
        running("chat-a"),
        { kind: "close-request", slot: "a", chatId: "chat-a" },
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
      ];
    case "order-change": {
      const at = rand() < 0.5 ? 0 : 3;
      return [
        { kind: "activate", slot: "a", chatId: "chat-b" },
        running("chat-b"),
        { kind: "stop", slot: "a", chatId: "chat-b" },
        { kind: "close-stop", slot: "a", chatId: "chat-b" },
        { kind: "close-chat", chatId: "chat-c" },
        { kind: "open-chat", chatId: "chat-d", at },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
      ];
    }
    case "cancel-clears-order":
      return [
        { kind: "activate", slot: "a", chatId: "chat-b" },
        running("chat-b"),
        { kind: "stop", slot: "a", chatId: "chat-b" },
        { kind: "close-stop", slot: "a", chatId: "chat-b" },
        { kind: "close-cancel", slot: "a", chatId: "chat-b" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
      ];
    case "stale":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-cancel", slot: "b", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
      ];
    case "closing":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "close-confirm", slot: "a", chatId: "chat-a" },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "unknown":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "force" },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "unconfirmed":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "unconfirmed" },
      ];
    case "overview-confirm":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a"),
        { kind: "close-request", slot: "a", chatId: "chat-a" },
        { kind: "close-confirm", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "two-in-flight":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "close-request", slot: "a", chatId: "chat-a" },
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
      ];
    case "draft-renew":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        running("chat-a", 1),
        { kind: "stop", slot: "a", chatId: "chat-a" },
        running("chat-a", 2),
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "close-stop", slot: "a", chatId: "chat-a" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
      ];
    case "resume-retained":
      return [
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "activate", slot: "a", chatId: "chat-z" },
        { kind: "state", project: "p2", chatId: "chat-z", turn: "running", turnToken: 1, requests: [], queued: [], generation: 1 },
        { kind: "draft", slot: "a", chatId: "chat-z", text: text("retain") },
        { kind: "stop", slot: "a", chatId: "chat-z" },
        { kind: "close-stop", slot: "a", chatId: "chat-z" },
        { kind: "resolve", project: "p2", chatId: "chat-z", outcome: "stopped" },
        { kind: "resume", slot: "a", mode: "detach" },
        { kind: "switch", slot: "a", to: "p1" },
        { kind: "switch", slot: "a", to: "p2" },
      ];
    case "switch-idle":
      return [
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "switch", slot: "a", to: "p1" },
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "close-request", slot: "a", chatId: "chat-a" },
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "resolve", chatId: "chat-a", outcome: "stopped" },
        { kind: "switch", slot: "a", to: "p2" },
      ];
    case "switch-stopping":
      return [
        { kind: "close-request", slot: "a", chatId: "chat-b" },
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "switch", slot: "a", to: "p1" },
        running("chat-a"),
        { kind: "close-request", slot: "a", chatId: "chat-a" },
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "close-keep", slot: "a", chatId: "chat-a" },
        { kind: "switch", slot: "a", to: "p2" },
      ];
    case "lease-loss":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "b", chatId: "chat-b" },
        running("chat-b"),
        { kind: "draft", slot: "b", chatId: "chat-b", text: text("lease") },
        { kind: "stop", slot: "b", chatId: "chat-b" },
        { kind: "close-stop", slot: "b", chatId: "chat-b" },
        { kind: "resume", slot: "b", mode: "pagehide" },
        { kind: "resolve", chatId: "chat-b", outcome: "stopped" },
        { kind: "switch", slot: "b", to: "p2" },
      ];
    case "fuzz": {
      const chats = ["chat-a", "chat-b", "chat-c"] as const;
      const pool: Array<() => Op> = [
        () => ({ kind: "activate", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "stop", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "close-request", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "close-stop", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "close-keep", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "close-confirm", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "close-cancel", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]! }),
        () => ({ kind: "draft", slot: rand() < 0.5 ? "a" : "b", chatId: chats[Math.floor(rand() * chats.length)]!, text: text("draft") }),
        () => running(chats[Math.floor(rand() * chats.length)]!, 1 + Math.floor(rand() * 3)),
        () => ({ kind: "resolve", chatId: chats[Math.floor(rand() * chats.length)]!, outcome: rand() < 0.7 ? "stopped" : "unconfirmed" }),
        () => ({ kind: "switch", slot: rand() < 0.5 ? "a" : "b", to: rand() < 0.5 ? "p1" : "p2" }),
      ];
      const length = 6 + Math.floor(rand() * 7);
      const ops: Op[] = [];
      for (let i = 0; i < length; i += 1) ops.push(pool[Math.floor(rand() * pool.length)]!());
      return ops;
    }
  }
}

type SequenceSpec = { scenario: ScenarioName; ops: Op[] };

function generateSequences(): SequenceSpec[] {
  return generateSequenceSpecs({ count: SEQUENCES, seed: SEED, scenarios: SCENARIOS, buildOps });
}

// ---------------------------------------------------------------------------
// Frame records.
// ---------------------------------------------------------------------------
type FrameRecord = {
  frame: string;
  sha: string;
  full?: Record<string, unknown>;
};

const FULL_FRAMES = new Set(["tab/superseded", "tab/resume", "tab/ended"]);

function normalizeFrame(frame: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(frame);
  if (copy.type === "session/status") copy.tabId = "<tab>";
  if (copy.t === "tab/resume") copy.token = "<token>";
  return copy;
}

function frameLabel(frame: Record<string, unknown>): string {
  if (typeof frame.t === "string") return frame.t;
  if (typeof frame.type === "string") return frame.type;
  return "?";
}

function frameRecord(frame: Record<string, unknown>): FrameRecord {
  const label = frameLabel(frame);
  const normalized = normalizeFrame(frame);
  return {
    frame: label,
    sha: hash(canonical(normalized)),
    ...(label.startsWith("stop/") || FULL_FRAMES.has(label) ? { full: normalized } : {}),
  };
}


// ---------------------------------------------------------------------------
// Per-step observations.
// ---------------------------------------------------------------------------
type StepRecord = {
  op: string;
  frames: Record<string, FrameRecord[]>;
  focus: { a: string | null; b: string | null };
  view: { a: string | null; b: string | null };
  selection: { a: unknown; b: unknown };
  confirmations: { a: unknown; b: unknown };
  pendingCloseChatId: { a: string | null; b: string | null };
  ended: { a: string | null; b: string | null };
  successor: { a: string | null; b: string | null };
  switchFollowed: boolean | null;
  stops: { p1: string[]; p2: string[] };
  roots: { p1: string[]; p2: string[] };
};

type Followed = {
  focus: { a: string | null; b: string | null };
  view: { a: string | null; b: string | null };
  selection: { a: unknown; b: unknown };
  confirmations: { a: unknown; b: unknown };
};

function emptyFollowed(): Followed {
  return {
    focus: { a: null, b: null },
    view: { a: null, b: null },
    selection: { a: null, b: null },
    confirmations: { a: [], b: [] },
  };
}

const confirmationsOf = (value: unknown): Array<{ chatId: string; hasDraft: boolean }> =>
  Array.isArray(value) ? value as Array<{ chatId: string; hasDraft: boolean }> : [];

function observe(followed: Followed, slot: Slot, frames: readonly Record<string, unknown>[]): void {
  for (const frame of frames) {
    if (frame.t === "view" && typeof frame.view === "string") {
      followed.view[slot] = frame.view;
      followed.focus[slot] = (frame.view === "show-chat" || frame.view === "show-child") && typeof frame.chatId === "string"
        ? frame.chatId
        : null;
    }
    if (frame.t === "overview" && frame.snapshot !== null && typeof frame.snapshot === "object") {
      const snapshot = frame.snapshot as Record<string, unknown>;
      followed.selection[slot] = snapshot.selection ?? null;
      followed.confirmations[slot] = snapshot.confirmations ?? [];
    }
  }
}

// ---------------------------------------------------------------------------
// Channel driver.
// ---------------------------------------------------------------------------
type SlotState = {
  client: FakeClient;
  projectId: string;
  token: string;
  /** The lease can still dispatch (false after supersede/close). */
  active: boolean;
  mark: number;
};

type Projects = { p1: FakeProject; p2: FakeProject };

async function connectSlot(channel: FakeChannel, projectId: string): Promise<SlotState> {
  const client = await channel.connect();
  const { token } = await bind(client, projectId);
  return { client, projectId, token, active: true, mark: 0 };
}

async function waitDetached(project: FakeProject, token: string): Promise<void> {
  for (let i = 0; i < 10_000; i += 1) {
    if (project.detached(token)) return;
    await tick();
  }
  assert.fail(`tab context ${token} never detached`);
}

const projectNameOf = (projects: Projects, projectId: string): ProjectName =>
  projectId === projects.p1.projectId ? "p1" : "p2";

const projectOf = (projects: Projects, name: ProjectName): FakeProject =>
  name === "p1" ? projects.p1 : projects.p2;

const projectIdOf = (projects: Projects, name: ProjectName): string =>
  projectOf(projects, name).projectId;

function projectForChat(projects: Projects, chatId: string): string {
  return chatId === "chat-z" ? projects.p2.projectId : projects.p1.projectId;
}

async function runSequence(
  channel: FakeChannel,
  projects: Projects,
  spec: SequenceSpec,
  sequenceIndex: number,
): Promise<StepRecord[]> {
  const followed = emptyFollowed();
  const retiredClients: FakeClient[] = [];
  let a: SlotState | undefined;
  let b: SlotState | undefined;
  const steps: StepRecord[] = [];
  const label = (slot: Slot): string => `${sequenceIndex}-${steps.length}-${slot}`;

  try {
    a = await connectSlot(channel, projects.p1.projectId);
    b = await connectSlot(channel, projects.p1.projectId);
    // The bind handshake is setup, not a scenario step; seed the carried view.
    observe(followed, "a", a.client.frames.slice(0) as Array<Record<string, unknown>>);
    observe(followed, "b", b.client.frames.slice(0) as Array<Record<string, unknown>>);

    for (const op of spec.ops) {
      assert.ok(a !== undefined && b !== undefined, "both slots exist");
      const marks = { a: a.client.frames.length, b: b.client.frames.length };
      const oldClients: Array<{ key: string; client: FakeClient; from: number }> = [];
      let replaced: Slot | undefined;
      let switchTarget: ProjectName | undefined;
      let switchSlot: Slot | undefined;
      const focusBefore = { ...followed.focus };

      const slotState = (slot: Slot): SlotState => (slot === "a" ? a! : b!);
      const send = (slot: Slot, message: Record<string, unknown>): void => {
        slotState(slot).client.send(message);
      };

      switch (op.kind) {
        case "activate":
          send(op.slot, { command: "overview/activate", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "stop":
          send(op.slot, { command: "chat/stop", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "close-request":
          send(op.slot, { command: "overview/close-request", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "close-stop":
          send(op.slot, { command: "chat/close-stop", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "close-keep":
          send(op.slot, { command: "chat/close-keep", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "close-confirm":
          send(op.slot, { command: "overview/close-confirm", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "close-cancel":
          send(op.slot, { command: "overview/close-cancel", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "draft":
          send(op.slot, { command: "chat/draft", projectId: projectForChat(projects, op.chatId), chatId: op.chatId, text: op.text });
          break;
        case "state":
          (op.project === "p2" ? projects.p2 : projects.p1).setRootState(op.chatId, {
            turnPhase: op.turn,
            turnToken: op.turnToken,
            requests: op.requests,
            queued: op.queued,
            generation: op.generation,
          });
          break;
        case "force":
          (op.project === "p2" ? projects.p2 : projects.p1).forceNextStop();
          break;
        case "resolve":
          (op.project === "p2" ? projects.p2 : projects.p1).resolveStop(op.chatId, op.outcome);
          await tick();
          break;
        case "open-chat":
          (op.project === "p2" ? projects.p2 : projects.p1).addRoot({ chatId: op.chatId }, op.at);
          break;
        case "close-chat":
          (op.project === "p2" ? projects.p2 : projects.p1).removeRoot(op.chatId);
          break;
        case "switch":
          switchTarget = op.to;
          switchSlot = op.slot;
          send(op.slot, { command: "webview/ready", projectId: projectIdOf(projects, op.to), reloadRestore: true });
          break;
        case "resume": {
          const state = slotState(op.slot);
          oldClients.push({ key: `${op.slot}-old`, client: state.client, from: marks[op.slot] });
          const token = state.token;
          if (op.mode === "pagehide") {
            const project = projectOf(projects, projectNameOf(projects, state.projectId));
            assert.equal(project.markPagehide(token), true, "pagehide recorded");
            const resumed = await channel.connect();
            const { token: nextToken } = await bind(resumed, state.projectId, token);
            assert.equal(nextToken, token, "the resumed context keeps its token");
            await state.client.waitFor(frame => frame.t === "tab/superseded", "old tab superseded");
            retiredClients.push(state.client);
            const replacement: SlotState = { client: resumed, projectId: state.projectId, token: nextToken, active: true, mark: 0 };
            if (op.slot === "a") a = replacement; else b = replacement;
            followed.focus[op.slot] = null;
            followed.view[op.slot] = null;
            followed.selection[op.slot] = null;
            followed.confirmations[op.slot] = [];
          } else {
            state.client.close();
            state.active = false;
            retiredClients.push(state.client);
            await waitDetached(projectOf(projects, projectNameOf(projects, state.projectId)), token);
            const resumed = await channel.connect();
            const { token: nextToken } = await bind(resumed, state.projectId, token);
            assert.equal(nextToken, token, "the detached context resumes with its token");
            const replacement: SlotState = { client: resumed, projectId: state.projectId, token: nextToken, active: true, mark: 0 };
            if (op.slot === "a") a = replacement; else b = replacement;
            followed.focus[op.slot] = null;
            followed.view[op.slot] = null;
            followed.selection[op.slot] = null;
            followed.confirmations[op.slot] = [];
          }
          replaced = op.slot;
          break;
        }
      }

      // Every dispatch is barrier-fenced, so all frames of this step are in
      // the client buffers before the record is taken.
      const barriers = new Set<unknown>();
      const actorBarrier = await barrier(a!, label("a"));
      if (actorBarrier !== undefined) barriers.add(actorBarrier);
      const otherBarrier = await barrier(b!, label("b"));
      if (otherBarrier !== undefined) barriers.add(otherBarrier);

      const frames: Record<string, FrameRecord[]> = {};
      const push = (key: string, client: FakeClient, from: number): void => {
        const slice = client.frames.slice(from)
          .filter(frame => !barriers.has(frame))
          .map(frame => frameRecord(frame));
        if (slice.length > 0) frames[key] = slice;
      };
      if (replaced === undefined) {
        push("a", a!.client, marks.a);
        push("b", b!.client, marks.b);
      } else {
        for (const old of oldClients) push(old.key, old.client, old.from);
        push(replaced, replaced === "a" ? a!.client : b!.client, 0);
      }

      // Observe from the raw slice (the records above are projections).
      if (replaced === undefined) {
        observe(followed, "a", a!.client.frames.slice(marks.a) as Array<Record<string, unknown>>);
        observe(followed, "b", b!.client.frames.slice(marks.b) as Array<Record<string, unknown>>);
      } else {
        observe(followed, replaced, (replaced === "a" ? a!.client : b!.client).frames.slice(0) as Array<Record<string, unknown>>);
      }

      const rawBySlot: Record<Slot, Array<Record<string, unknown>>> = { a: [], b: [] };
      if (replaced === undefined) {
        rawBySlot.a = a!.client.frames.slice(marks.a) as Array<Record<string, unknown>>;
        rawBySlot.b = b!.client.frames.slice(marks.b) as Array<Record<string, unknown>>;
      } else {
        const other: Slot = replaced === "a" ? "b" : "a";
        rawBySlot[other] = (other === "a" ? a!.client.frames.slice(marks.a) : b!.client.frames.slice(marks.b)) as Array<Record<string, unknown>>;
        const old = oldClients.find(entry => entry.key === `${replaced}-old`);
        rawBySlot[replaced] = [
          ...((old?.client.frames.slice(old.from) ?? []) as Array<Record<string, unknown>>),
          ...((replaced === "a" ? a!.client.frames.slice(0) : b!.client.frames.slice(0)) as Array<Record<string, unknown>>),
        ];
      }
      const endedOf = (slot: Slot): string | null => {
        const before = focusBefore[slot];
        if (before === null) return null;
        return rawBySlot[slot].some(frame =>
          typeof frame.t === "string"
          && (frame.t === "stop/stopped" || frame.t === "stop/ended")
          && frame.chatId === before)
          ? before
          : null;
      };
      const ended: { a: string | null; b: string | null } = { a: endedOf("a"), b: endedOf("b") };
      const successor: { a: string | null; b: string | null } = {
        a: ended.a === null ? null : followed.focus.a,
        b: ended.b === null ? null : followed.focus.b,
      };

      const switchedFrames = replaced === undefined
        ? (switchSlot === "a" ? a!.client.frames.slice(marks.a) : switchSlot === "b" ? b!.client.frames.slice(marks.b) : [])
        : (switchSlot === "a" ? a!.client.frames.slice(0) : switchSlot === "b" ? b!.client.frames.slice(0) : []);
      const switchFollowed = op.kind === "switch"
        ? switchedFrames.some(frame => frame.t === "tab/resume")
        : null;
      if (op.kind === "switch" && switchFollowed === true && switchSlot !== undefined && switchTarget !== undefined) {
        const state = switchSlot === "a" ? a! : b!;
        state.projectId = projectIdOf(projects, switchTarget);
        const resume = switchedFrames.find(frame => frame.t === "tab/resume");
        if (resume !== undefined && typeof resume.token === "string") state.token = resume.token;
      }

      const confirmationsFor = (slot: Slot): unknown => followed.confirmations[slot];
      const pendingFor = (slot: Slot): string | null => confirmationsOf(confirmationsFor(slot))[0]?.chatId ?? null;

      steps.push({
        op: describeOp(op),
        frames,
        focus: { ...followed.focus },
        view: { ...followed.view },
        selection: { ...followed.selection },
        confirmations: { a: confirmationsFor("a"), b: confirmationsFor("b") },
        pendingCloseChatId: { a: pendingFor("a"), b: pendingFor("b") },
        ended,
        successor,
        switchFollowed,
        stops: {
          p1: projects.p1.stopCalls().map(call => `${call.kind}:${call.chatId}:${call.outcome ?? "pending"}:${call.deferred ? "deferred" : "sync"}`),
          p2: projects.p2.stopCalls().map(call => `${call.kind}:${call.chatId}:${call.outcome ?? "pending"}:${call.deferred ? "deferred" : "sync"}`),
        },
        roots: { p1: projects.p1.roots(), p2: projects.p2.roots() },
      });
      a!.mark = a!.client.frames.length;
      b!.mark = b!.client.frames.length;
    }
  } finally {
    a?.client.close();
    b?.client.close();
    for (const client of retiredClients) client.close();
  }
  return steps;
}

// ---------------------------------------------------------------------------
// Golden record / replay.
// ---------------------------------------------------------------------------
type GoldenSequence = {
  scenario: ScenarioName;
  ops: string[];
  steps: string;
};

type GoldenFile = {
  version: 1;
  seed: number;
  sequences: number;
  stepsEncoding: "gzip-base64";
  records: GoldenSequence[];
};

describe("8B stop-flow golden (M-4)", function () {
  this.timeout(1_200_000);

  it("replays the frozen pre-union stop observations over 2,000 seeded sequences", async () => {
    const sequences = generateSequences();
    assert.equal(sequences.length, SEQUENCES);
    for (const scenario of SCENARIOS) {
      assert.ok(sequences.some(spec => spec.scenario === scenario), `scenario ${scenario} generated`);
    }

    const projects = sequences.map((_, index) => ({
      p1: createFakeProject(`p1-${index}`, ROOT_CHATS, { stop: "guarded", deferStops: true }),
      p2: createFakeProject(`p2-${index}`, SECOND_ROOTS, { stop: "guarded", deferStops: true }),
    }));
    const channel = await startFakeChannel(createFakeProjects(...projects.flatMap(entry => [entry.p1, entry.p2])));
    try {
      if (RECORD) {
        const records: GoldenSequence[] = [];
        for (let index = 0; index < LIMIT; index += 1) {
          const spec = sequences[index]!;
          const steps = await runSequence(channel, projects[index]!, spec, index);
          records.push({
            scenario: spec.scenario,
            ops: spec.ops.map(describeOp),
            steps: gzipSync(JSON.stringify(steps), { level: 9 }).toString("base64"),
          });
        }
        const golden: GoldenFile = { version: 1, seed: SEED, sequences: LIMIT, stepsEncoding: "gzip-base64", records };
        writeFileSync(GOLDEN_PATH, JSON.stringify(golden));
        return;
      }

      const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenFile;
      assert.equal(golden.version, 1);
      assert.equal(golden.seed, SEED);
      assert.equal(golden.stepsEncoding, "gzip-base64");
      assert.equal(golden.records.length, LIMIT, "fixture covers the requested sequences");
      for (let index = 0; index < LIMIT; index += 1) {
        const spec = sequences[index]!;
        const expected = golden.records[index]!;
        assert.equal(spec.scenario, expected.scenario, `sequence ${index} scenario`);
        assert.deepEqual(spec.ops.map(describeOp), expected.ops, `sequence ${index} ops`);
        const actual = await runSequence(channel, projects[index]!, spec, index);
        const expectedSteps = JSON.parse(
          gunzipSync(Buffer.from(expected.steps, "base64")).toString("utf8"),
        ) as StepRecord[];
        assert.deepEqual(
          JSON.parse(JSON.stringify(actual)),
          expectedSteps,
          `sequence ${index} (${spec.scenario})`,
        );
      }
    } finally {
      await channel.close();
    }
  });
});
