// 8C (M-5) characterisation: a seeded scenario driver over the REAL
// attachView closure through startFakeChannel. It records the two recovery
// confirmation slots (new-session and resync) and the removal
// plan / in-flight state machine exactly as the old four variables express
// them, so the frozen fixture pins the wire behaviour the unions must keep.
//
// Per step the record stores the exact frame digest posted to every socket
// (label, sha, and the full frame for the confirmation/refusal frames), the
// projected recovery card, view/focus, the last removal answer, every
// startConversation call and the live root order. The PRNG only chooses
// harmless parameters (labels, indices); the op lists themselves are fixed.
//
// The frozen fixture was recorded against the pre-union code (two chat-id
// variables plus a pending-removal record and a boolean) and must stay
// byte-identical after the union refactor.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { CatalogEntry, EffectiveAgentDefinition } from "../src/discovery/catalog.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import type { MutationResult } from "../src/server/agentDefinitionStoreSupport.js";
import type { AgentDefinitionRemoveRequest } from "../src/server/agentDefinitions.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeChannel,
  type FakeClient,
  type FakeLaunchOutcome,
  type FakeProject,
  type FakeRoot,
} from "./support/fakeRootChannel.js";
import { deferred, type Deferred } from "./support/deferred.js";
import { barrier, bind, canonical, generateSequences as generateSequenceSpecs, hash } from "./support/goldenHarness.js";

const ROOT = join(__dirname, "..", "..");
const GOLDEN_PATH = join(ROOT, "test", "fixtures", "confirmationGolden.json");
const RECORD = process.env.CONFIRMATION_GOLDEN === "record";
const SEED = 0x8c_2026;
const SEQUENCES = 1_500;
const LIMIT = Math.min(SEQUENCES, Number(process.env.CONFIRMATION_LIMIT ?? SEQUENCES));

const tick = (count = 2): Promise<void> => {
  let pending = Promise.resolve();
  for (let i = 0; i < count; i += 1) pending = pending.then(() => new Promise<void>(resolve => setImmediate(resolve)));
  return pending;
};

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the only randomness in this file.
// ---------------------------------------------------------------------------
const CATALOG: CatalogEntry[] = [{ name: "agent", agentDefinition: { command: "agent", args: [] } }];

function bindingOf(kind: BindingName): SessionBinding {
  switch (kind) {
    case "provisional": return { state: "provisional", intent: { kind: "first-send" } };
    case "established": return { state: "established", sessionId: "s", intent: { kind: "first-send" } };
    case "restoration": return { state: "restoration-required", sessionId: "s", intent: { kind: "reconnect-restore" }, transcript: "retain" };
    case "opening": return { state: "opening-existing", sessionId: "s", intent: { kind: "first-send" } };
    case "auth": return { state: "auth-required", intent: { kind: "first-send" } };
    case "gone": return { state: "failed-open", reason: "gone", intent: { kind: "first-send" } };
    case "restore-failed": return { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } };
  }
}

type BindingName = "provisional" | "established" | "restoration" | "opening" | "auth" | "gone" | "restore-failed";

type ProjectName = "p1" | "p2";
type Slot = "a" | "b";

// ---------------------------------------------------------------------------
// Removal fixture entries. The tuple/argument text is the only variable.
// ---------------------------------------------------------------------------
function effectiveEntry(
  scope: "global" | "project",
  revision: string,
  args: readonly string[],
): EffectiveAgentDefinition {
  const layer = { agentDefinition: { command: "agent", args: [...args] }, revision };
  const builtIn = { agentDefinition: { command: "agent", args: [] }, revision: "builtin" };
  return {
    name: "agent",
    scope,
    agentDefinition: { command: "agent", args: [...args] },
    entryRevision: revision,
    layers: {
      builtIn,
      ...(scope === "global" ? { global: layer } : { project: layer }),
    },
  };
}

type CatalogMode = "absent" | "project" | "project-rev2" | "project-args" | "global" | "built-in-only";

function catalogEntries(mode: CatalogMode): EffectiveAgentDefinition[] {
  switch (mode) {
    case "absent": return [];
    case "project": return [effectiveEntry("project", "rev-1", [])];
    case "project-rev2": return [effectiveEntry("project", "rev-2", [])];
    case "project-args": return [effectiveEntry("project", "rev-1", ["--changed"])];
    case "global": return [effectiveEntry("global", "rev-1", [])];
    case "built-in-only": return [{
      name: "agent",
      scope: "built-in",
      agentDefinition: { command: "agent", args: [] },
      entryRevision: "builtin",
      layers: { builtIn: { agentDefinition: { command: "agent", args: [] }, revision: "builtin" } },
    }];
  }
}

type RemovalResultName = "ok" | "stale" | "throw";

type RemovalControl = {
  entries: EffectiveAgentDefinition[];
  holdSnapshot?: Deferred<void>;
  snapshotHold?: Deferred<void>;
  holdRemoval?: Deferred<void>;
  removalHold?: Deferred<void>;
  result: RemovalResultName;
};

type LaunchName = "none" | "started" | "started-no-register" | "failed" | "consent" | "unknown" | "cancelled";

function launchOutcome(name: LaunchName, chatId: string): FakeLaunchOutcome | undefined {
  switch (name) {
    case "none": return undefined;
    case "started": return { kind: "started", chatId };
    case "started-no-register": return { kind: "started", chatId, register: false };
    case "failed": return { kind: "failed", message: `launch failed for ${chatId}` };
    case "consent": return { kind: "consent-required" };
    case "unknown": return { kind: "unknown-agent" };
    case "cancelled": return { kind: "cancelled" };
  }
}

// ---------------------------------------------------------------------------
// Operation model.
// ---------------------------------------------------------------------------
type Op =
  | { kind: "activate"; slot: Slot; chatId: string }
  | { kind: "new-session"; slot: Slot; chatId: string }
  | { kind: "confirm"; slot: Slot; chatId: string }
  | { kind: "cancel"; slot: Slot; chatId: string }
  | { kind: "draft"; slot: Slot; chatId: string; text: string }
  | {
      kind: "state";
      project?: ProjectName;
      chatId: string;
      binding: BindingName;
      lifecycle?: string;
      turn?: string;
      requests?: readonly string[];
      queued?: readonly string[];
      generation?: number;
      /** Publish the aggregate state fact in this step (synchronously). */
      emit?: boolean;
      /** Repeat the emit this many times in the same tick (a burst). */
      count?: number;
    }
  | { kind: "emit-state"; project?: ProjectName; chatId: string; count?: number }
  | { kind: "launch"; project?: ProjectName; outcome: LaunchName; chatId: string }
  | { kind: "catalog"; project?: ProjectName; mode: CatalogMode }
  | { kind: "hold-snapshot"; project?: ProjectName }
  | { kind: "release-snapshot"; project?: ProjectName }
  | { kind: "hold-removal"; project?: ProjectName }
  | { kind: "release-removal"; project?: ProjectName }
  | { kind: "removal-result"; project?: ProjectName; result: RemovalResultName }
  | { kind: "remove-plan"; slot: Slot; name: string; scope: "project" | "global" }
  | { kind: "remove-confirm"; slot: Slot; name: string }
  | { kind: "remove-cancel"; slot: Slot }
  | { kind: "switch"; slot: Slot; to: ProjectName }
  | { kind: "re-ready"; slot: Slot }
  | { kind: "resume"; slot: Slot; mode: "detach" | "pagehide" }
  | { kind: "open-chat"; project?: ProjectName; chatId: string; binding?: BindingName }
  | { kind: "close-chat"; project?: ProjectName; chatId: string };

const where = (project: ProjectName | undefined): string => (project === "p2" ? "@p2" : "");

function describeOp(op: Op): string {
  switch (op.kind) {
    case "activate": return `activate(${op.slot},${op.chatId})`;
    case "new-session": return `new-session(${op.slot},${op.chatId})`;
    case "confirm": return `confirm(${op.slot},${op.chatId})`;
    case "cancel": return `cancel(${op.slot},${op.chatId})`;
    case "draft": return `draft(${op.slot},${op.chatId},${JSON.stringify(op.text)})`;
    case "state": return `state${where(op.project)}(${op.chatId},${op.binding},${op.lifecycle ?? "ready"},${op.turn ?? "idle"},emit=${op.count ?? (op.emit === true ? 1 : 0)})`;
    case "emit-state": return `emit-state${where(op.project)}(${op.chatId},${op.count ?? 1})`;
    case "launch": return `launch${where(op.project)}(${op.outcome},${op.chatId})`;
    case "catalog": return `catalog${where(op.project)}(${op.mode})`;
    case "hold-snapshot": return `hold-snapshot${where(op.project)}`;
    case "release-snapshot": return `release-snapshot${where(op.project)}`;
    case "hold-removal": return `hold-removal${where(op.project)}`;
    case "release-removal": return `release-removal${where(op.project)}`;
    case "removal-result": return `removal-result${where(op.project)}(${op.result})`;
    case "remove-plan": return `remove-plan(${op.slot},${op.name},${op.scope})`;
    case "remove-confirm": return `remove-confirm(${op.slot},${op.name})`;
    case "remove-cancel": return `remove-cancel(${op.slot})`;
    case "switch": return `switch(${op.slot},${op.to})`;
    case "re-ready": return `re-ready(${op.slot})`;
    case "resume": return `resume(${op.slot},${op.mode})`;
    case "open-chat": return `open-chat${where(op.project)}(${op.chatId},${op.binding ?? "provisional"})`;
    case "close-chat": return `close-chat${where(op.project)}(${op.chatId})`;
  }
}

// ---------------------------------------------------------------------------
// Scenarios. Every op list is fully fixed; the PRNG only toggles harmless
// parameters, so the replay is identical.
// ---------------------------------------------------------------------------
type ScenarioName =
  | "new-session-cancel"
  | "new-session-confirm-stale-kind"
  | "new-session-confirm-launch"
  | "new-session-confirm-draft"
  | "new-session-confirm-failed-launch"
  | "new-session-confirm-consent"
  | "new-session-confirm-unknown"
  | "new-session-confirm-cancelled"
  | "new-session-cross-chat-refusal"
  | "new-session-switch-back"
  | "new-session-two-slots"
  | "new-session-detach"
  | "new-session-removed-chat"
  | "switch-project"
  | "resync-cycle"
  | "resync-burst"
  | "resync-switch"
  | "resync-and-new-session-same"
  | "resync-and-new-session-different"
  | "resync-pagehide"
  | "tab-reset"
  | "removal-refused"
  | "removal-cancel-confirm"
  | "removal-complete"
  | "removal-renewed"
  | "removal-in-flight-second-confirm"
  | "removal-cancel-in-flight"
  | "removal-plan-in-flight"
  | "removal-write-stale"
  | "removal-throw"
  | "removal-global"
  | "removal-two-slots"
  | "fuzz";

const SCENARIOS: readonly ScenarioName[] = [
  "new-session-cancel",
  "new-session-confirm-stale-kind",
  "new-session-confirm-launch",
  "new-session-confirm-draft",
  "new-session-confirm-failed-launch",
  "new-session-confirm-consent",
  "new-session-confirm-unknown",
  "new-session-confirm-cancelled",
  "new-session-cross-chat-refusal",
  "new-session-switch-back",
  "new-session-two-slots",
  "new-session-detach",
  "new-session-removed-chat",
  "switch-project",
  "resync-cycle",
  "resync-burst",
  "resync-switch",
  "resync-and-new-session-same",
  "resync-and-new-session-different",
  "resync-pagehide",
  "tab-reset",
  "removal-refused",
  "removal-cancel-confirm",
  "removal-complete",
  "removal-renewed",
  "removal-in-flight-second-confirm",
  "removal-cancel-in-flight",
  "removal-plan-in-flight",
  "removal-write-stale",
  "removal-throw",
  "removal-global",
  "removal-two-slots",
  "fuzz",
];

const state = (
  chatId: string,
  binding: BindingName,
  extra: Partial<Extract<Op, { kind: "state" }>> = {},
): Op => ({ kind: "state", chatId, binding, ...extra });

function buildOps(scenario: ScenarioName, rand: () => number, index: number): Op[] {
  const text = (label: string): string => `${scenario}-${index}-${label}`;
  const newChat = `chat-new-${index}`;
  switch (scenario) {
    case "new-session-cancel":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "cancel", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-stale-kind":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        state("chat-a", "established", { emit: true }),
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-launch":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "launch", outcome: "started-no-register", chatId: newChat },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-draft":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "draft", slot: "a", chatId: "chat-a", text: text("unsent") },
        { kind: "launch", outcome: "started", chatId: newChat },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-failed-launch":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "launch", outcome: "failed", chatId: newChat },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-consent":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "launch", outcome: "consent", chatId: newChat },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-unknown":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "launch", outcome: "unknown", chatId: newChat },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-confirm-cancelled":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "launch", outcome: "cancelled", chatId: newChat },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-cross-chat-refusal":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        // Arm the confirmation on chat-a, then ask for chat-b: the panel gate
        // refuses the click and the refusal path consumes the stale arm.
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "a", chatId: "chat-b" },
        { kind: "confirm", slot: "a", chatId: "chat-b" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-switch-back":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "a", chatId: "chat-b" },
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-two-slots":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "b", chatId: "chat-b" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "b", chatId: "chat-b" },
        { kind: "cancel", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "b", chatId: "chat-b" },
      ];
    case "new-session-detach":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "resume", slot: "a", mode: "detach" },
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "new-session-removed-chat":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "close-chat", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "switch-project":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "re-ready", slot: "a" },
        { kind: "switch", slot: "a", to: "p2" },
        { kind: "re-ready", slot: "a" },
        { kind: "switch", slot: "a", to: "p1" },
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "resync-cycle":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        state("chat-a", "restoration", { emit: true }),
        state("chat-a", "established", { emit: true }),
        state("chat-a", "established", { emit: true }),
      ];
    case "resync-burst":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        state("chat-a", "restoration", { count: 3 }),
        { kind: "emit-state", chatId: "chat-b", count: 2 },
        state("chat-a", "established", { count: 2 }),
      ];
    case "resync-switch":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        state("chat-a", "restoration", { emit: true }),
        { kind: "activate", slot: "a", chatId: "chat-b" },
        state("chat-a", "established", { emit: true }),
      ];
    case "resync-and-new-session-same":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        state("chat-a", "restoration", { emit: true }),
        state("chat-a", "established", { emit: true }),
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "resync-and-new-session-different":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "activate", slot: "a", chatId: "chat-b" },
        state("chat-b", "restoration", { emit: true }),
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "resync-pagehide":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        state("chat-a", "restoration", { emit: true }),
        { kind: "resume", slot: "a", mode: "pagehide" },
        state("chat-a", "established", { emit: true }),
      ];
    case "tab-reset":
      return [
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "new-session", slot: "a", chatId: "chat-a" },
        { kind: "re-ready", slot: "a" },
        { kind: "activate", slot: "a", chatId: "chat-a" },
        { kind: "confirm", slot: "a", chatId: "chat-a" },
      ];
    case "removal-refused":
      return [
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "catalog", mode: "built-in-only" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "global" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-cancel-confirm":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "remove-cancel", slot: "a" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-complete":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-renewed":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "catalog", mode: "project-rev2" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-in-flight-second-confirm":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "hold-removal" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "release-removal" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-cancel-in-flight":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "hold-removal" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "remove-cancel", slot: "a" },
        { kind: "release-removal" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-plan-in-flight":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "hold-removal" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "catalog", mode: "project-rev2" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "release-removal" },
      ];
    case "removal-write-stale":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "removal-result", result: "stale" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-throw":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "removal-result", result: "throw" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
      ];
    case "removal-global":
      return [
        { kind: "catalog", mode: "global" },
        { kind: "catalog", project: "p2", mode: "global" },
        { kind: "open-chat", project: "p2", chatId: `chat-other-${index}`, binding: "established" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "global" },
        { kind: "remove-confirm", slot: "a", name: "agent" },
        { kind: "close-chat", project: "p2", chatId: `chat-other-${index}` },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "global" },
        { kind: "remove-cancel", slot: "a" },
      ];
    case "removal-two-slots":
      return [
        { kind: "catalog", mode: "project" },
        { kind: "remove-plan", slot: "a", name: "agent", scope: "project" },
        { kind: "remove-confirm", slot: "b", name: "agent" },
        { kind: "remove-plan", slot: "b", name: "agent", scope: "project" },
        { kind: "remove-cancel", slot: "a" },
        { kind: "remove-confirm", slot: "b", name: "agent" },
      ];
    case "fuzz": {
      const chats = ["chat-a", "chat-b", "chat-c"] as const;
      const chatOf = (): string => chats[Math.floor(rand() * chats.length)]!;
      const pool: Array<() => Op> = [
        () => ({ kind: "activate", slot: rand() < 0.5 ? "a" : "b", chatId: chatOf() }),
        () => ({ kind: "new-session", slot: rand() < 0.5 ? "a" : "b", chatId: chatOf() }),
        () => ({ kind: "confirm", slot: rand() < 0.5 ? "a" : "b", chatId: chatOf() }),
        () => ({ kind: "cancel", slot: rand() < 0.5 ? "a" : "b", chatId: chatOf() }),
        () => ({ kind: "draft", slot: rand() < 0.5 ? "a" : "b", chatId: chatOf(), text: text("fuzz") }),
        () => state(chatOf(), (["provisional", "established", "restoration", "opening", "auth", "gone", "restore-failed"] as const)[Math.floor(rand() * 7)]!, {
          emit: rand() < 0.7,
          count: rand() < 0.2 ? 3 : 1,
        }),
        () => ({ kind: "emit-state", chatId: chatOf(), count: 1 + Math.floor(rand() * 3) }),
        () => ({ kind: "launch", outcome: (["none", "started", "failed", "consent", "unknown", "cancelled"] as const)[Math.floor(rand() * 6)]!, chatId: `chat-new-${index}-${Math.floor(rand() * 9)}` }),
        () => ({ kind: "catalog", mode: (["absent", "project", "project-rev2", "global", "built-in-only"] as const)[Math.floor(rand() * 5)]! }),
        () => ({ kind: "remove-plan", slot: rand() < 0.5 ? "a" : "b", name: "agent", scope: rand() < 0.5 ? "project" : "global" }),
        () => ({ kind: "remove-confirm", slot: rand() < 0.5 ? "a" : "b", name: "agent" }),
        () => ({ kind: "remove-cancel", slot: rand() < 0.5 ? "a" : "b" }),
        () => ({ kind: "re-ready", slot: rand() < 0.5 ? "a" : "b" }),
      ];
      const length = 8 + Math.floor(rand() * 9);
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
type FrameRecord = { frame: string; sha: string; full?: Record<string, unknown> };

const FULL_FRAMES = new Set([
  "recovery",
  "restart",
  "notice",
  "tab/restore",
  "view",
  "configuration/removal-plan",
  "configuration/removal-renewed",
  "configuration/removal-refused",
  "configuration/removal-inert",
  "configuration/removal-cancelled",
  "configuration/removal-complete",
  "configuration/removal-partial",
]);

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
    ...(FULL_FRAMES.has(label) ? { full: normalized } : {}),
  };
}

// ---------------------------------------------------------------------------
// Per-step observations.
// ---------------------------------------------------------------------------
type RecoveryView = { kind: string; confirmNewSession: boolean };

type StepRecord = {
  op: string;
  frames: Record<string, FrameRecord[]>;
  view: { a: string | null; b: string | null };
  focus: { a: string | null; b: string | null };
  recovery: { a: Record<string, RecoveryView>; b: Record<string, RecoveryView> };
  focusRecovery: { a: RecoveryView | null; b: RecoveryView | null };
  lastRemoval: { a: string | null; b: string | null };
  launches: { p1: string[]; p2: string[] };
  roots: { p1: string[]; p2: string[] };
  switchFollowed: boolean | null;
};

type Followed = {
  view: { a: string | null; b: string | null };
  focus: { a: string | null; b: string | null };
  recovery: { a: Record<string, RecoveryView>; b: Record<string, RecoveryView> };
  lastRemoval: { a: string | null; b: string | null };
};

function emptyFollowed(): Followed {
  return {
    view: { a: null, b: null },
    focus: { a: null, b: null },
    recovery: { a: {}, b: {} },
    lastRemoval: { a: null, b: null },
  };
}

function observe(followed: Followed, slot: Slot, frames: readonly Record<string, unknown>[]): void {
  for (const frame of frames) {
    if (frame.t === "view" && typeof frame.view === "string") {
      followed.view[slot] = frame.view;
      followed.focus[slot] = (frame.view === "show-chat" || frame.view === "show-child") && typeof frame.chatId === "string"
        ? frame.chatId
        : null;
    }
    if (frame.t === "recovery" && typeof frame.chatId === "string") {
      followed.recovery[slot][frame.chatId] = {
        kind: typeof frame.kind === "string" ? frame.kind : "",
        confirmNewSession: frame.confirmNewSession === true,
      };
    }
    if (typeof frame.t === "string" && frame.t.startsWith("configuration/removal-")) {
      followed.lastRemoval[slot] = frame.t;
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
  active: boolean;
};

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

function projectForChat(projects: Projects, chatId: string): string {
  return chatId.startsWith("chat-other") || chatId === "chat-z" ? projects.p2.projectId : projects.p1.projectId;
}

type Controls = Map<string, RemovalControl>;

function controlOf(controls: Controls, projectId: string): RemovalControl {
  let control = controls.get(projectId);
  if (control === undefined) {
    control = { entries: [], result: "ok" };
    controls.set(projectId, control);
  }
  return control;
}

async function runSequence(
  channel: FakeChannel,
  projects: Projects,
  controls: Controls,
  spec: SequenceSpec,
  sequenceIndex: number,
): Promise<StepRecord[]> {
  const followed = emptyFollowed();
  const retiredClients: FakeClient[] = [];
  let a: SlotState | undefined;
  let b: SlotState | undefined;
  const steps: StepRecord[] = [];
  const label = (slot: Slot): string => `${sequenceIndex}-${steps.length}-${slot}`;

  const setRoot = (project: ProjectName | undefined, chatId: string, op: Extract<Op, { kind: "state" }>): boolean => {
    const target = projectOf(projects, project ?? "p1");
    return target.setRootState(chatId, {
      binding: bindingOf(op.binding),
      ...(op.lifecycle !== undefined ? { lifecyclePhase: op.lifecycle } : {}),
      ...(op.turn !== undefined ? { turnPhase: op.turn } : {}),
      ...(op.requests !== undefined ? { requests: op.requests } : {}),
      ...(op.queued !== undefined ? { queued: op.queued } : {}),
      ...(op.generation !== undefined ? { generation: op.generation } : {}),
    });
  };

  try {
    a = await connectSlot(channel, projects.p1.projectId);
    b = await connectSlot(channel, projects.p1.projectId);
    observe(followed, "a", a.client.frames.slice(0) as Array<Record<string, unknown>>);
    observe(followed, "b", b.client.frames.slice(0) as Array<Record<string, unknown>>);

    for (const op of spec.ops) {
      assert.ok(a !== undefined && b !== undefined, "both slots exist");
      const marks = { a: a.client.frames.length, b: b.client.frames.length };
      const oldClients: Array<{ key: string; client: FakeClient; from: number }> = [];
      let replaced: Slot | undefined;

      const slotState = (slot: Slot): SlotState => (slot === "a" ? a! : b!);
      const send = (slot: Slot, message: Record<string, unknown>): void => {
        slotState(slot).client.send(message);
      };

      switch (op.kind) {
        case "activate":
          send(op.slot, { command: "overview/activate", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "new-session":
          send(op.slot, { command: "recovery/new-session", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "confirm":
          send(op.slot, { command: "recovery/new-session-confirm", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "cancel":
          send(op.slot, { command: "recovery/new-session-cancel", projectId: projectForChat(projects, op.chatId), chatId: op.chatId });
          break;
        case "draft":
          send(op.slot, { command: "chat/draft", projectId: projectForChat(projects, op.chatId), chatId: op.chatId, text: op.text });
          break;
        case "state": {
          setRoot(op.project, op.chatId, op);
          const count = op.count ?? (op.emit === true ? 1 : 0);
          for (let i = 0; i < count; i += 1) projectOf(projects, op.project ?? "p1").emitStateChange(op.chatId);
          break;
        }
        case "emit-state": {
          const target = projectOf(projects, op.project ?? "p1");
          for (let i = 0; i < (op.count ?? 1); i += 1) target.emitStateChange(op.chatId);
          break;
        }
        case "launch":
          projectOf(projects, op.project ?? "p1").setLaunchOutcome(launchOutcome(op.outcome, op.chatId));
          break;
        case "catalog":
          controlOf(controls, projectIdOf(projects, op.project ?? "p1")).entries = catalogEntries(op.mode);
          break;
        case "hold-snapshot":
          controlOf(controls, projectIdOf(projects, op.project ?? "p1")).holdSnapshot = deferred<void>();
          break;
        case "release-snapshot": {
          const control = controlOf(controls, projectIdOf(projects, op.project ?? "p1"));
          control.holdSnapshot?.resolve();
          control.holdSnapshot = undefined;
          control.snapshotHold?.resolve();
          control.snapshotHold = undefined;
          break;
        }
        case "hold-removal":
          controlOf(controls, projectIdOf(projects, op.project ?? "p1")).holdRemoval = deferred<void>();
          break;
        case "release-removal": {
          const control = controlOf(controls, projectIdOf(projects, op.project ?? "p1"));
          control.holdRemoval?.resolve();
          control.holdRemoval = undefined;
          control.removalHold?.resolve();
          control.removalHold = undefined;
          break;
        }
        case "removal-result":
          controlOf(controls, projectIdOf(projects, op.project ?? "p1")).result = op.result;
          break;
        case "remove-plan":
          send(op.slot, { command: "configuration/agent-remove-plan", projectId: projects.p1.projectId, name: op.name, scope: op.scope });
          break;
        case "remove-confirm":
          send(op.slot, { command: "configuration/agent-remove-confirm", projectId: projects.p1.projectId, name: op.name });
          break;
        case "remove-cancel":
          send(op.slot, { command: "configuration/agent-remove-cancel", projectId: projects.p1.projectId });
          break;
        case "switch":
          send(op.slot, { command: "webview/ready", projectId: projectIdOf(projects, op.to), reloadRestore: true });
          break;
        case "re-ready":
          send(op.slot, { command: "webview/ready", projectId: slotState(op.slot).projectId, reloadRestore: true });
          break;
        case "resume": {
          const current = slotState(op.slot);
          oldClients.push({ key: `${op.slot}-old`, client: current.client, from: marks[op.slot] });
          const token = current.token;
          if (op.mode === "pagehide") {
            const project = projectOf(projects, projectNameOf(projects, current.projectId));
            assert.equal(project.markPagehide(token), true, "pagehide recorded");
            const resumed = await channel.connect();
            const { token: nextToken } = await bind(resumed, current.projectId, token);
            assert.equal(nextToken, token, "the resumed context keeps its token");
            await current.client.waitFor(frame => frame.t === "tab/superseded", "old tab superseded");
            retiredClients.push(current.client);
            const replacement: SlotState = { client: resumed, projectId: current.projectId, token: nextToken, active: true };
            if (op.slot === "a") a = replacement; else b = replacement;
            followed.view[op.slot] = null;
            followed.focus[op.slot] = null;
            followed.recovery[op.slot] = {};
            followed.lastRemoval[op.slot] = null;
          } else {
            current.client.close();
            current.active = false;
            retiredClients.push(current.client);
            await waitDetached(projectOf(projects, projectNameOf(projects, current.projectId)), token);
            const resumed = await channel.connect();
            const { token: nextToken } = await bind(resumed, current.projectId, token);
            assert.equal(nextToken, token, "the detached context resumes with its token");
            const replacement: SlotState = { client: resumed, projectId: current.projectId, token: nextToken, active: true };
            if (op.slot === "a") a = replacement; else b = replacement;
            followed.view[op.slot] = null;
            followed.focus[op.slot] = null;
            followed.recovery[op.slot] = {};
            followed.lastRemoval[op.slot] = null;
          }
          replaced = op.slot;
          break;
        }
        case "open-chat": {
          const target = projectOf(projects, op.project ?? "p1");
          target.addRoot({
            chatId: op.chatId,
            ...(op.binding !== undefined ? { binding: bindingOf(op.binding) } : {}),
          });
          break;
        }
        case "close-chat":
          projectOf(projects, op.project ?? "p1").removeRoot(op.chatId);
          break;
      }

      // Let every microtask/async continuation of this step settle; deferred
      // removals stay parked on their held promise.
      await tick(3);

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

      if (replaced === undefined) {
        observe(followed, "a", a!.client.frames.slice(marks.a) as Array<Record<string, unknown>>);
        observe(followed, "b", b!.client.frames.slice(marks.b) as Array<Record<string, unknown>>);
      } else {
        const old = oldClients.find(entry => entry.key === `${replaced}-old`);
        if (old !== undefined) observe(followed, replaced, old.client.frames.slice(old.from) as Array<Record<string, unknown>>);
        observe(followed, replaced, (replaced === "a" ? a!.client : b!.client).frames.slice(0) as Array<Record<string, unknown>>);
      }

      const switchFollowed = op.kind !== "switch"
        ? null
        : (op.slot === "a" ? a! : b!).client.frames
            .slice(op.slot === "a" ? marks.a : marks.b)
            .some(frame => frame.t === "tab/resume");
      if (op.kind === "switch" && switchFollowed === true) {
        const moved = op.slot === "a" ? a! : b!;
        moved.projectId = projectIdOf(projects, op.to);
        const resume = moved.client.frames.slice(marks[op.slot]).find(frame => frame.t === "tab/resume");
        if (resume !== undefined && typeof resume.token === "string") moved.token = resume.token;
      }

      const focusRecovery = (slot: Slot): RecoveryView | null => {
        const focused = followed.focus[slot];
        return focused === null ? null : followed.recovery[slot][focused] ?? null;
      };

      steps.push({
        op: describeOp(op),
        frames,
        view: { ...followed.view },
        focus: { ...followed.focus },
        recovery: { a: { ...followed.recovery.a }, b: { ...followed.recovery.b } },
        focusRecovery: { a: focusRecovery("a"), b: focusRecovery("b") },
        lastRemoval: { ...followed.lastRemoval },
        launches: {
          p1: projects.p1.effects.launches.map(call => `${call.agentName}:${call.outcome}`),
          p2: projects.p2.effects.launches.map(call => `${call.agentName}:${call.outcome}`),
        },
        roots: { p1: projects.p1.roots(), p2: projects.p2.roots() },
        switchFollowed,
      });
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
type GoldenSequence = { scenario: ScenarioName; ops: string[]; steps: string };

type GoldenFile = {
  version: 1;
  seed: number;
  sequences: number;
  stepsEncoding: "gzip-base64";
  records: GoldenSequence[];
};

describe("8C confirmation golden (M-5)", function () {
  this.timeout(1_200_000);

  it("replays the frozen pre-union confirmation observations over 1,500 seeded sequences", async () => {
    const sequences = generateSequences();
    assert.equal(sequences.length, SEQUENCES);
    for (const scenario of SCENARIOS) {
      assert.ok(sequences.some(spec => spec.scenario === scenario), `scenario ${scenario} generated`);
    }

    const projects = sequences.map((_, index) => ({
      p1: createFakeProject(`p1-${index}`, [
        { chatId: "chat-a", binding: bindingOf("gone"), lifecyclePhase: "error" },
        { chatId: "chat-b" },
        { chatId: "chat-c" },
      ], { stateFacts: true }),
      p2: createFakeProject(`p2-${index}`, [{ chatId: "chat-z" }], { stateFacts: true }),
    }));
    const controls: Controls = new Map();
    const channel = await startFakeChannel(createFakeProjects(...projects.flatMap(entry => [entry.p1, entry.p2])), {
      catalogFor: () => CATALOG,
      snapshotFor: async projectId => {
        const control = controls.get(projectId);
        if (control?.holdSnapshot !== undefined) {
          control.snapshotHold = control.holdSnapshot;
          control.holdSnapshot = undefined;
          await control.snapshotHold.promise;
        }
        // The held snapshot returns the current catalog once released.
        return control === undefined ? [] : [...control.entries];
      },
      removeAgentDefinition: async (request: AgentDefinitionRemoveRequest): Promise<MutationResult> => {
        const control = controls.get(request.projectId);
        if (control?.holdRemoval !== undefined) {
          control.removalHold = control.holdRemoval;
          control.holdRemoval = undefined;
          await control.removalHold.promise;
        }
        const result = control?.result ?? "ok";
        if (result === "throw") throw new Error("fake removal write failed");
        if (result === "stale") {
          return {
            ok: false,
            reason: "stale",
            scope: request.scope,
            entryRevision: request.expectedRevision,
            revision: "rev-doc",
            current: null,
          };
        }
        return {
          ok: true,
          scope: request.scope,
          entryRevision: request.expectedRevision,
          revision: "rev-doc",
          created: false,
        };
      },
    });
    try {
      if (RECORD) {
        const records: GoldenSequence[] = [];
        for (let index = 0; index < LIMIT; index += 1) {
          const spec = sequences[index]!;
          const steps = await runSequence(channel, projects[index]!, controls, spec, index);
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
        const actual = await runSequence(channel, projects[index]!, controls, spec, index);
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
