// 8C (M-5) characterisation: a seeded scenario driver over the REAL
// attachView closure through startFakeChannel. It pins the two coalesced
// publishers exactly as the old code behaves:
//   - roots: schedule a microtask, flush at most one snapshot per tick,
//     immediate publishes flush and cancel the queued flush, the presentation
//     dedupes equal snapshots, every sent frame gets the next overviewRev;
//   - agents: no scheduling, content dedupe by JSON unless forced, every sent
//     frame gets the next rev; the store subscription dies on project change.
// Per step the record stores the exact frame order/count (label, sha, and the
// stamped overviewRev/rev), the last seen revisions, and the live root order.
// A supersede during a queued flush is arranged by publishing a fact in the
// same turn as the resume bind (beforeGet) and must send nothing.
//
// The frozen fixture was recorded against the pre-publisher code and must stay
// byte-identical after the coalesced-publisher refactor.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeChannel,
  type FakeClient,
  type FakeProject,
} from "./support/fakeRootChannel.js";
import { barrier, bind, canonical, generateSequences as generateSequenceSpecs, hash } from "./support/goldenHarness.js";

const ROOT = join(__dirname, "..", "..");
const GOLDEN_PATH = join(ROOT, "test", "fixtures", "publisherGolden.json");
const RECORD = process.env.PUBLISHER_GOLDEN === "record";
const SEED = 0x8c_b00b;
const SEQUENCES = 1_500;
const LIMIT = Math.min(SEQUENCES, Number(process.env.PUBLISHER_LIMIT ?? SEQUENCES));

const tick = (count = 2): Promise<void> => {
  let pending = Promise.resolve();
  for (let i = 0; i < count; i += 1) pending = pending.then(() => new Promise<void>(resolve => setImmediate(resolve)));
  return pending;
};

const CATALOG: CatalogEntry[] = [{ name: "agent", agentDefinition: { command: "agent", args: [] } }];

function historyRow(root: string, sessionId: string): HistoryEntry {
  return {
    agentName: "agent",
    cwd: root,
    sessionId,
    title: `session ${sessionId}`,
    createdAt: 1,
    lastActiveAt: 2,
  };
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the only randomness in this file.
// ---------------------------------------------------------------------------
type ProjectName = "p1" | "p2";

type Op =
  | { kind: "activate"; chatId: string }
  | { kind: "re-ready" }
  | { kind: "add-root"; project?: ProjectName; chatId: string; at?: number }
  | { kind: "remove-root"; project?: ProjectName; chatId: string }
  | { kind: "rename"; project?: ProjectName; chatId: string; title: string }
  | { kind: "state"; project?: ProjectName; chatId: string; turn?: string; lifecycle?: string; requests?: readonly string[]; count?: number }
  | { kind: "state-gap"; project?: ProjectName; chatId: string; turn?: string }
  | { kind: "emit-state"; project?: ProjectName; chatId: string; count: number }
  | { kind: "store"; project?: ProjectName; history?: "same" | "empty" | "next"; count: number }
  | { kind: "store-gap"; project?: ProjectName; history: "next" | "empty" }
  | { kind: "forced"; chatId: string }
  | { kind: "agents-open"; chatId: string }
  | { kind: "agents-toggle"; agentName: string }
  | { kind: "peer-rename"; chatId: string; title: string }
  | { kind: "switch"; to: ProjectName }
  | { kind: "resume"; mode: "detach" | "pagehide" }
  | { kind: "supersede-pending"; emitChatId: string };

function describeOp(op: Op): string {
  switch (op.kind) {
    case "activate": return `activate(${op.chatId})`;
    case "re-ready": return "re-ready()";
    case "add-root": return `add-root@${op.project ?? "-"}(${op.chatId},${op.at ?? "-"})`;
    case "remove-root": return `remove-root@${op.project ?? "-"}(${op.chatId})`;
    case "rename": return `rename@${op.project ?? "-"}(${op.chatId},${JSON.stringify(op.title)})`;
    case "state": return `state@${op.project ?? "-"}(${op.chatId},${op.turn ?? "-"},${op.lifecycle ?? "-"},n=${op.count ?? 1})`;
    case "state-gap": return `state-gap@${op.project ?? "-"}(${op.chatId},${op.turn ?? "-"})`;
    case "emit-state": return `emit-state@${op.project ?? "-"}(${op.chatId},${op.count})`;
    case "store": return `store@${op.project ?? "-"}(${op.history ?? "-"},${op.count})`;
    case "store-gap": return `store-gap@${op.project ?? "-"}(${op.history})`;
    case "forced": return `forced(${op.chatId})`;
    case "agents-open": return `agents-open(${op.chatId})`;
    case "agents-toggle": return `agents-toggle(${op.agentName})`;
    case "peer-rename": return `peer-rename(${op.chatId},${JSON.stringify(op.title)})`;
    case "switch": return `switch(${op.to})`;
    case "resume": return `resume(${op.mode})`;
    case "supersede-pending": return `supersede-pending(${op.emitChatId})`;
  }
}

// ---------------------------------------------------------------------------
// Scenarios.
// ---------------------------------------------------------------------------
type ScenarioName =
  | "bind-again"
  | "roots-add-burst"
  | "roots-remove"
  | "roots-title"
  | "roots-scheduled-burst"
  | "roots-scheduled-gap"
  | "roots-dedupe"
  | "agents-store-dedupe"
  | "agents-store-burst"
  | "agents-forced"
  | "agents-open"
  | "agents-toggle"
  | "agents-store-unsubscribe"
  | "mixed-revisions"
  | "peer-rename"
  | "resume-detach"
  | "resume-pagehide"
  | "supersede-pending"
  | "store-and-state"
  | "fuzz";

const SCENARIOS: readonly ScenarioName[] = [
  "bind-again",
  "roots-add-burst",
  "roots-remove",
  "roots-title",
  "roots-scheduled-burst",
  "roots-scheduled-gap",
  "roots-dedupe",
  "agents-store-dedupe",
  "agents-store-burst",
  "agents-forced",
  "agents-open",
  "agents-toggle",
  "agents-store-unsubscribe",
  "mixed-revisions",
  "peer-rename",
  "resume-detach",
  "resume-pagehide",
  "supersede-pending",
  "store-and-state",
  "fuzz",
];

function buildOps(scenario: ScenarioName, rand: () => number, index: number): Op[] {
  const title = (label: string): string => `${scenario}-${index}-${label}`;
  switch (scenario) {
    case "bind-again":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "re-ready" },
        { kind: "re-ready" },
        { kind: "activate", chatId: "chat-a" },
      ];
    case "roots-add-burst":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "add-root", chatId: "chat-d" },
        { kind: "add-root", chatId: "chat-e" },
        { kind: "add-root", chatId: "chat-f", at: 0 },
      ];
    case "roots-remove":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "remove-root", chatId: "chat-b" },
        { kind: "remove-root", chatId: "chat-c" },
        { kind: "add-root", chatId: "chat-g" },
      ];
    case "roots-title":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "rename", chatId: "chat-a", title: title("renamed") },
        { kind: "rename", chatId: "chat-b", title: title("other") },
      ];
    case "roots-scheduled-burst":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "state", chatId: "chat-b", turn: "running", count: 3 },
        { kind: "state", chatId: "chat-c", requests: ["req-1"], count: 2 },
      ];
    case "roots-scheduled-gap":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "state-gap", chatId: "chat-b", turn: "running" },
        { kind: "state-gap", chatId: "chat-b", turn: "idle" },
      ];
    case "roots-dedupe":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "emit-state", chatId: "chat-b", count: 2 },
        { kind: "add-root", chatId: "chat-h" },
        { kind: "emit-state", chatId: "chat-b", count: 2 },
      ];
    case "agents-store-dedupe":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "agents-toggle", agentName: "agent" },
        { kind: "store", history: "same", count: 2 },
        { kind: "store", history: "next", count: 1 },
        { kind: "store", history: "same", count: 2 },
        { kind: "forced", chatId: "chat-a" },
        { kind: "forced", chatId: "chat-a" },
      ];
    case "agents-store-burst":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "agents-toggle", agentName: "agent" },
        { kind: "store", history: "next", count: 3 },
        { kind: "store-gap", history: "next" },
        { kind: "store-gap", history: "empty" },
      ];
    case "agents-forced":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "forced", chatId: "chat-a" },
        { kind: "forced", chatId: "chat-b" },
        { kind: "forced", chatId: "ghost" },
      ];
    case "agents-open":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "agents-open", chatId: "chat-a" },
        { kind: "agents-open", chatId: "chat-b" },
      ];
    case "agents-toggle":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "agents-toggle", agentName: "agent" },
        { kind: "agents-toggle", agentName: "agent" },
      ];
    case "agents-store-unsubscribe":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "agents-toggle", agentName: "agent" },
        { kind: "store", history: "next", count: 1 },
        { kind: "re-ready" },
        { kind: "switch", to: "p2" },
        { kind: "activate", chatId: "chat-z" },
        { kind: "agents-toggle", agentName: "agent" },
        { kind: "store", project: "p1", history: "next", count: 1 },
        { kind: "store", project: "p2", history: "next", count: 1 },
      ];
    case "mixed-revisions":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "add-root", chatId: "chat-d" },
        { kind: "state", chatId: "chat-b", turn: "running", count: 2 },
        { kind: "rename", chatId: "chat-a", title: title("mix") },
        { kind: "state", chatId: "chat-c", turn: "running", count: 2 },
        { kind: "remove-root", chatId: "chat-d" },
      ];
    case "peer-rename":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "peer-rename", chatId: "chat-a", title: title("peer") },
        { kind: "peer-rename", chatId: "chat-b", title: title("peer2") },
      ];
    case "resume-detach":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "state", chatId: "chat-b", turn: "running", count: 1 },
        { kind: "resume", mode: "detach" },
        { kind: "activate", chatId: "chat-a" },
        { kind: "add-root", chatId: "chat-d" },
      ];
    case "resume-pagehide":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "resume", mode: "pagehide" },
        { kind: "state", chatId: "chat-b", turn: "running", count: 1 },
        { kind: "add-root", chatId: "chat-e" },
      ];
    case "supersede-pending":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "supersede-pending", emitChatId: "chat-b" },
        { kind: "add-root", chatId: "chat-f" },
        { kind: "state", chatId: "chat-b", turn: "running", count: 2 },
      ];
    case "store-and-state":
      return [
        { kind: "activate", chatId: "chat-a" },
        { kind: "agents-toggle", agentName: "agent" },
        { kind: "store", history: "next", count: 1 },
        { kind: "state", chatId: "chat-b", turn: "running", count: 2 },
        { kind: "store", history: "next", count: 1 },
        { kind: "remove-root", chatId: "chat-c" },
        { kind: "forced", chatId: "chat-a" },
      ];
    case "fuzz": {
      const chats = ["chat-a", "chat-b", "chat-c"] as const;
      const chatOf = (): string => chats[Math.floor(rand() * chats.length)]!;
      const pool: Array<() => Op> = [
        () => ({ kind: "activate", chatId: chatOf() }),
        () => ({ kind: "re-ready" }),
        () => ({ kind: "add-root", chatId: `chat-${Math.floor(rand() * 9)}` }),
        () => ({ kind: "remove-root", chatId: chatOf() }),
        () => ({ kind: "rename", chatId: chatOf(), title: title("fuzz") }),
        () => ({ kind: "state", chatId: chatOf(), turn: rand() < 0.5 ? "running" : "idle", count: 1 + Math.floor(rand() * 3) }),
        () => ({ kind: "emit-state", chatId: chatOf(), count: 1 + Math.floor(rand() * 3) }),
        () => ({ kind: "store", history: (["same", "next", "empty"] as const)[Math.floor(rand() * 3)]!, count: 1 + Math.floor(rand() * 3) }),
        () => ({ kind: "forced", chatId: chatOf() }),
        () => ({ kind: "agents-open", chatId: chatOf() }),
        () => ({ kind: "agents-toggle", agentName: "agent" }),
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
type FrameRecord = { frame: string; sha: string; rev?: number; full?: Record<string, unknown> };

const FULL_FRAMES = new Set(["notice", "view"]);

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

function stampedRevision(frame: Record<string, unknown>): number | undefined {
  const snapshot = frame.snapshot;
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) return undefined;
  const record = snapshot as Record<string, unknown>;
  if (typeof record.overviewRev === "number") return record.overviewRev;
  if (typeof record.rev === "number") return record.rev;
  return undefined;
}

function frameRecord(frame: Record<string, unknown>): FrameRecord {
  const label = frameLabel(frame);
  const normalized = normalizeFrame(frame);
  const rev = stampedRevision(normalized);
  return {
    frame: label,
    sha: hash(canonical(normalized)),
    ...(rev !== undefined ? { rev } : {}),
    ...(FULL_FRAMES.has(label) ? { full: normalized } : {}),
  };
}

// ---------------------------------------------------------------------------
// Per-step observations.
// ---------------------------------------------------------------------------
type StepRecord = {
  op: string;
  frames: Record<string, FrameRecord[]>;
  lastRevisions: { overview: number | null; agents: number | null };
  focus: string | null;
  view: string | null;
  roots: { p1: string[]; p2: string[] };
};

// ---------------------------------------------------------------------------
// Channel driver.
// ---------------------------------------------------------------------------
type SlotState = { client: FakeClient; projectId: string; token: string; active: boolean };
type Projects = { p1: FakeProject; p2: FakeProject };

async function connectSlot(channel: FakeChannel, projectId: string): Promise<SlotState> {
  const client = await channel.connect();
  const { token } = await bind(client, projectId);
  return { client, projectId, token, active: true };
}

async function waitDetached(project: FakeProject, token: string): Promise<void> {
  for (let i = 0; i < 10_000; i += 1) {
    if (project.detached(token)) return;
    await tick(1);
  }
  assert.fail(`tab context ${token} never detached`);
}

const projectNameOf = (projects: Projects, projectId: string): ProjectName =>
  projectId === projects.p1.projectId ? "p1" : "p2";

const projectOf = (projects: Projects, name: ProjectName): FakeProject =>
  name === "p1" ? projects.p1 : projects.p2;

const projectIdOf = (projects: Projects, name: ProjectName): string =>
  projectOf(projects, name).projectId;

type Revisions = { overview: number | null; agents: number | null };

function observeRevisions(revisions: Revisions, frame: Record<string, unknown>): void {
  const rev = stampedRevision(frame);
  if (rev === undefined) return;
  if (frame.t === "overview") revisions.overview = rev;
  if (frame.t === "agents") revisions.agents = rev;
}

async function runSequence(
  channel: FakeChannel,
  projects: Projects,
  supersedeHooks: Map<string, () => void>,
  spec: SequenceSpec,
  sequenceIndex: number,
): Promise<StepRecord[]> {
  let slot: SlotState;
  const revisions: Revisions = { overview: null, agents: null };
  let focus: string | null = null;
  let view: string | null = null;
  const steps: StepRecord[] = [];
  const peerSlices = new Map<string, FrameRecord[]>();
  const retiredClients: FakeClient[] = [];
  const label = (): string => `${sequenceIndex}-${steps.length}`;
  let storeSeq = 0;

  const currentProject = (): ProjectName => projectNameOf(projects, slot!.projectId);

  const applyHistory = (name: ProjectName | undefined, mode: "same" | "empty" | "next"): void => {
    const project = projectOf(projects, name ?? currentProject());
    const root = `/work/${project.projectId}`;
    if (mode === "empty") {
      project.setHistory([]);
      return;
    }
    if (mode === "same") return;
    storeSeq += 1;
    project.setHistory([historyRow(root, `session-${sequenceIndex}-${storeSeq}`)]);
  };

  slot = await connectSlot(channel, projects.p1.projectId);
  try {
    for (const frame of slot.client.frames as Array<Record<string, unknown>>) {
      observeRevisions(revisions, frame);
      if (frame.t === "view" && typeof frame.view === "string") {
        view = frame.view;
        focus = frame.view === "show-chat" && typeof frame.chatId === "string" ? frame.chatId : null;
      }
    }

    for (const op of spec.ops) {
      const mark = slot.client.frames.length;
      const oldClients: Array<{ key: string; client: FakeClient; from: number }> = [];
      let replaced = false;

      const send = (message: Record<string, unknown>): void => { slot.client.send(message); };
      const projectIdOfOp = (name: ProjectName | undefined): string => projectIdOf(projects, name ?? currentProject());

      switch (op.kind) {
        case "activate":
          send({ command: "overview/activate", projectId: projectIdOfOp(undefined), chatId: op.chatId });
          break;
        case "re-ready":
          send({ command: "webview/ready", projectId: slot.projectId, reloadRestore: true });
          break;
        case "add-root":
          projectOf(projects, op.project ?? currentProject()).addRoot({ chatId: op.chatId }, op.at);
          break;
        case "remove-root":
          projectOf(projects, op.project ?? currentProject()).removeRoot(op.chatId);
          break;
        case "rename":
          send({ command: "overview/rename", projectId: projectIdOfOp(op.project), chatId: op.chatId, title: op.title });
          break;
        case "state": {
          const project = projectOf(projects, op.project ?? currentProject());
          project.setRootState(op.chatId, {
            ...(op.turn !== undefined ? { turnPhase: op.turn } : {}),
            ...(op.lifecycle !== undefined ? { lifecyclePhase: op.lifecycle } : {}),
            ...(op.requests !== undefined ? { requests: op.requests } : {}),
          });
          for (let i = 0; i < (op.count ?? 1); i += 1) project.emitStateChange(op.chatId);
          break;
        }
        case "state-gap": {
          const project = projectOf(projects, op.project ?? currentProject());
          project.setRootState(op.chatId, { ...(op.turn !== undefined ? { turnPhase: op.turn } : {}) });
          project.emitStateChange(op.chatId);
          await tick(2);
          project.setRootState(op.chatId, { ...(op.turn !== undefined ? { turnPhase: op.turn === "running" ? "idle" : "running" } : {}) });
          project.emitStateChange(op.chatId);
          break;
        }
        case "emit-state": {
          const project = projectOf(projects, op.project ?? currentProject());
          for (let i = 0; i < op.count; i += 1) project.emitStateChange(op.chatId);
          break;
        }
        case "store": {
          const project = projectOf(projects, op.project ?? currentProject());
          for (let i = 0; i < op.count; i += 1) {
            applyHistory(op.project, op.history ?? "same");
            project.emitStoresChange();
          }
          break;
        }
        case "store-gap": {
          applyHistory(op.project, op.history);
          projectOf(projects, op.project ?? currentProject()).emitStoresChange();
          await tick(2);
          applyHistory(op.project, op.history);
          projectOf(projects, op.project ?? currentProject()).emitStoresChange();
          break;
        }
        case "forced":
          send({ command: "chat/cancel-load", projectId: projectIdOfOp(undefined), chatId: op.chatId });
          break;
        case "agents-open":
          send({
            command: "agents/open-session",
            projectId: projectIdOfOp(undefined),
            agentName: "agent",
            cwd: `/work/${projectIdOfOp(undefined)}`,
            sessionId: `missing-${sequenceIndex}`,
          });
          break;
        case "agents-toggle":
          send({ command: "agents/toggle-expand", projectId: projectIdOfOp(undefined), agentName: op.agentName });
          break;
        case "peer-rename": {
          const peer = await channel.connect();
          try {
            const peerBind = await bind(peer, slot.projectId);
            const peerState: SlotState = { client: peer, projectId: slot.projectId, token: peerBind.token, active: true };
            const peerMark = peer.frames.length;
            peer.send({ command: "overview/rename", projectId: slot.projectId, chatId: op.chatId, title: op.title });
            await peer.waitFor(frame => frame.t === "overview", "peer overview", peerMark);
            await tick(2);
            const barriers = new Set<unknown>();
            barriers.add(await barrier(peerState, `${label()}-peer`));
            const slice = peer.frames.slice(peerMark)
              .filter(frame => !barriers.has(frame))
              .map(frame => frameRecord(frame));
            peerSlices.set(label(), slice);
          } finally {
            peer.close();
          }
          break;
        }
        case "switch":
          send({ command: "webview/ready", projectId: projectIdOf(projects, op.to), reloadRestore: true });
          break;
        case "resume": {
          const current = slot;
          oldClients.push({ key: "old", client: current.client, from: mark });
          const token = current.token;
          if (op.mode === "pagehide") {
            const project = projectOf(projects, projectNameOf(projects, current.projectId));
            assert.equal(project.markPagehide(token), true, "pagehide recorded");
            const resumed = await channel.connect();
            const { token: nextToken } = await bind(resumed, current.projectId, token);
            assert.equal(nextToken, token, "the resumed context keeps its token");
            await current.client.waitFor(frame => frame.t === "tab/superseded", "old tab superseded");
            retiredClients.push(current.client);
            slot = { client: resumed, projectId: current.projectId, token: nextToken, active: true };
          } else {
            current.client.close();
            current.active = false;
            retiredClients.push(current.client);
            await waitDetached(projectOf(projects, projectNameOf(projects, current.projectId)), token);
            const resumed = await channel.connect();
            const { token: nextToken } = await bind(resumed, current.projectId, token);
            assert.equal(nextToken, token, "the detached context resumes with its token");
            slot = { client: resumed, projectId: current.projectId, token: nextToken, active: true };
          }
          replaced = true;
          view = null;
          focus = null;
          break;
        }
        case "supersede-pending": {
          const current = slot;
          oldClients.push({ key: "old", client: current.client, from: mark });
          const project = projectOf(projects, projectNameOf(projects, current.projectId));
          const projectId = project.projectId;
          // A live owner resumes (and is superseded) only through a beacon.
          assert.equal(project.markPagehide(current.token), true, "pagehide recorded");
          supersedeHooks.set(projectId, () => { project.emitStateChange(op.emitChatId); });
          const fresh = await channel.connect();
          const { token: nextToken } = await bind(fresh, current.projectId, current.token);
          supersedeHooks.delete(projectId);
          assert.equal(nextToken, current.token, "the superseding context keeps its token");
          await current.client.waitFor(frame => frame.t === "tab/superseded", "old tab superseded");
          retiredClients.push(current.client);
          slot = { client: fresh, projectId: current.projectId, token: nextToken, active: true };
          replaced = true;
          view = null;
          focus = null;
          break;
        }
      }

      await tick(3);

      const barriers = new Set<unknown>();
      barriers.add(await barrier(slot, label()));
      const frames: Record<string, FrameRecord[]> = {};
      const push = (key: string, client: FakeClient, from: number): void => {
        const slice = client.frames.slice(from)
          .filter(frame => !barriers.has(frame))
          .map(frame => frameRecord(frame));
        if (slice.length > 0) frames[key] = slice;
      };
      if (!replaced) {
        push("a", slot.client, mark);
      } else {
        for (const old of oldClients) push(old.key, old.client, old.from);
        push("a", slot.client, 0);
      }
      const peerFrames = peerSlices.get(label());
      if (peerFrames !== undefined && peerFrames.length > 0) {
        frames.peer = peerFrames;
        peerSlices.delete(label());
      }

      const observedFrames = replaced
        ? (oldClients[0] === undefined
            ? slot.client.frames.slice(0)
            : [
                ...oldClients[0].client.frames.slice(oldClients[0].from),
                ...slot.client.frames.slice(0),
              ])
        : slot.client.frames.slice(mark);
      for (const frame of observedFrames as Array<Record<string, unknown>>) {
        observeRevisions(revisions, frame);
        if (frame.t === "view" && typeof frame.view === "string") {
          view = frame.view;
          focus = frame.view === "show-chat" && typeof frame.chatId === "string" ? frame.chatId : null;
        }
      }
      if (op.kind === "re-ready") {
        view = "welcome";
        focus = null;
      }
      if (op.kind === "switch") {
        const follow = slot.client.frames.slice(replaced ? 0 : mark).some(frame => frame.t === "tab/resume");
        if (follow) {
          slot.projectId = projectIdOf(projects, op.to);
          const resume = slot.client.frames.slice(replaced ? 0 : mark).find(frame => frame.t === "tab/resume");
          if (resume !== undefined && typeof resume.token === "string") slot.token = resume.token;
        }
      }

      steps.push({
        op: describeOp(op),
        frames,
        lastRevisions: { ...revisions },
        focus,
        view,
        roots: { p1: projects.p1.roots(), p2: projects.p2.roots() },
      });
    }
  } finally {
    slot.client.close();
    for (const client of retiredClients) client.close();
  }
  return steps;
}

// ---------------------------------------------------------------------------
// Golden record / replay.
// ---------------------------------------------------------------------------
type GoldenSequence = { scenario: ScenarioName; ops: string[]; steps: string };

type GoldenFile = {
  version: 1;
  seed: number;
  sequences: number;
  stepsEncoding: "gzip-base64";
  records: GoldenSequence[];
};

describe("8C publisher golden (M-5)", function () {
  this.timeout(1_200_000);

  it("replays the frozen pre-publisher observations over 1,500 seeded sequences", async () => {
    const sequences = generateSequences();
    assert.equal(sequences.length, SEQUENCES);
    for (const scenario of SCENARIOS) {
      assert.ok(sequences.some(spec => spec.scenario === scenario), `scenario ${scenario} generated`);
    }

    const supersedeHooks = new Map<string, () => void>();
    const projects = sequences.map((_, index) => ({
      p1: createFakeProject(`p1-${index}`, [{ chatId: "chat-a" }, { chatId: "chat-b" }, { chatId: "chat-c" }], {
        beforeGet: () => supersedeHooks.get(`p1-${index}`)?.(),
      }),
      p2: createFakeProject(`p2-${index}`, [{ chatId: "chat-z" }], {
        beforeGet: () => supersedeHooks.get(`p2-${index}`)?.(),
      }),
    }));
    const channel = await startFakeChannel(createFakeProjects(...projects.flatMap(entry => [entry.p1, entry.p2])), {
      catalogFor: () => CATALOG,
    });
    try {
      if (RECORD) {
        const records: GoldenSequence[] = [];
        for (let index = 0; index < LIMIT; index += 1) {
          const spec = sequences[index]!;
          const steps = await runSequence(channel, projects[index]!, supersedeHooks, spec, index);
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
        const actual = await runSequence(channel, projects[index]!, supersedeHooks, spec, index);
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
