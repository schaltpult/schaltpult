// 7C2 verdict pin: a compact fixed matrix generated from the pre-merge
// authority (HEAD a9e3aa19) is replayed through the live implementation.
// Expected ok/reason/typed-target values live in the fixture, not here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import { AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const ROOT = join(__dirname, "..", "..");
const FIXTURE = join(ROOT, "test", "fixtures", "commandAuthorityVerdicts.json");
const UNDEFINED = "@@undefined@@";

type ExpectedVerdict =
  | { ok: true; target: Record<string, unknown> }
  | { ok: false; reason: string };

type FixturePayload = {
  facts: Record<string, unknown>[];
  states: Record<string, unknown>[];
  cases: [unknown, string, string, ExpectedVerdict][];
};

type AgentsState = {
  agentNames: readonly string[];
  sessionIds: readonly string[];
  sessionRows: readonly { agentName: string; cwd: string; sessionId: string }[];
};

const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  schema: number;
  encoding: string;
  cases: number;
  data: string;
};
assert.equal(fixture.schema, 1, "commandAuthorityVerdicts: unsupported schema");
assert.equal(fixture.encoding, "gzip+base64", "commandAuthorityVerdicts: unsupported encoding");
const payload = JSON.parse(gunzipSync(Buffer.from(fixture.data, "base64")).toString("utf8")) as FixturePayload;
assert.equal(payload.cases.length, fixture.cases, "commandAuthorityVerdicts: case count mismatch");

function decode(value: unknown): unknown {
  if (value === UNDEFINED) return undefined;
  if (Array.isArray(value)) return value.map(decode);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) out[key] = decode(entry);
    return out;
  }
  return value;
}

function makeFacts(options: Record<string, unknown>): AuthorityFacts {
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(options, key);
  const get = <T>(key: string, fallback: T): T => (has(key) ? options[key] as T : fallback);
  const bound = get<"none" | "same" | "other">("bound", "none");
  const lease = get<"active" | "disconnected" | "superseded">("lease", "active");
  const authRetryable = get("authRetryable", true);
  const authFlowState = get("authFlowState", "waiting-pick");
  const surfacedChatId = get("surfacedChatId", "c1");
  const displayedChildId = get("displayedChildId", "kid");
  const childIdsByChat = get("childIdsByChat", { c1: ["kid", "kid2"], c2: ["kid"] });
  const timelineRevision = get("timelineRevision", 5);
  const childRevision = get("childRevision", 5);
  const agentsState = get<AgentsState>("agentsState", {
    agentNames: ["agent-a"],
    sessionIds: ["session-a"],
    sessionRows: [{ agentName: "agent-a", cwd: "/work", sessionId: "session-a" }],
  });
  const boundValue = bound === "same" ? "p1" : bound === "other" ? "p2" : undefined;
  return {
    lease: () => lease,
    tabId: () => "tab-own",
    boundProjectId: () => boundValue,
    projectExists: id => id === "p1" || id === "p2",
    chatExists: (projectId, chatId) =>
      (projectId === "p1" || projectId === "p2") && (chatId === "c1" || chatId === "c2"),
    generationOf: (projectId, chatId) =>
      projectId === "p1" && chatId === "c1" ? 3
        : projectId === "p2" && chatId === "c1" ? 4
          : projectId === "p1" && chatId === "c2" ? 5
            : undefined,
    turnTokenOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 7 : undefined),
    requestOwnerOf: (projectId, chatId, requestId, interactionId, childId) =>
      projectId === "p1" && chatId === "c1"
        && ((childId === undefined && (requestId === "req-1" || requestId === 42) && interactionId === "i1")
          || (childId === undefined && requestId === "req-2" && interactionId === "i2")
          || (childId === "kid" && requestId === "req-kid" && interactionId === "i1-kid"))
        ? "live" : "unknown",
    authRetryable: () => authRetryable,
    authFlowState: () => authFlowState,
    openChatIds: () => ["c1", "c2"],
    restartOfferedChatIds: () => ["c1"],
    childIdsByChat: () => childIdsByChat,
    timelineRevisionOf: () => timelineRevision,
    childRevisionOf: () => childRevision,
    surfacedChatId: () => surfacedChatId,
    displayedChildId: () => displayedChildId,
    agentsState: () => agentsState,
  };
}

function makeState(overrides: Record<string, unknown>): PanelHostState {
  const base = {
    view: "show-chat",
    chatId: "c1",
    live: true,
    crashed: false,
    openChatIds: ["c1", "c2"],
    pendingCloseChatId: "c1",
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: { chatId: "c1", state: "waiting-pick", methodIds: ["m1"] },
    pendingInteractions: [
      { kind: "permission", interactionId: "i1", options: ["allow", "deny"], requestId: "req-1", locationCount: 2 },
      { kind: "elicitation", interactionId: "i2", mode: "form", options: [], requestId: "req-2" },
      { kind: "permission", interactionId: "i1-kid", options: ["allow"], childId: "kid", requestId: "req-kid" },
    ],
    toolItems: [
      {
        toolCallId: "t1",
        locations: [{ path: "a.ts", line: 1 }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
        id: "row-1",
        cancel: true,
      },
    ],
    sessionOptions: {
      source: "configOptions",
      options: [
        {
          id: "model",
          name: "Model",
          category: "model",
          currentValue: "m1",
          values: [{ value: "m1", label: "M1" }, { value: "m2", label: "M2" }],
        },
      ],
    },
    loadInProgressChatId: "c1",
    recovery: { chatId: "c1", retryable: true, offersNewSession: true },
    pendingNewSessionChatId: "c1",
    restartOfferedChatId: "c1",
    pendingRestartChatId: "c1",
    launcher: undefined,
    childIdsByChat: { c1: ["kid", "kid2"], c2: ["kid"] },
  };
  return { ...base, ...overrides } as PanelHostState;
}

const preset = <T>(list: T[], id: string): T => {
  const index = Number(id.slice(1));
  assert.ok(Number.isInteger(index) && index >= 0 && index < list.length, `commandAuthorityVerdicts: bad preset id ${id}`);
  return list[index]!;
};

describe("command authority verdict pin (7C2)", () => {
  it("replays the fixed pre-merge matrix with identical ok/reason/target", () => {
    payload.cases.forEach(([rawEnvelope, factsId, stateId, rawExpected], index) => {
      const envelope = decode(rawEnvelope);
      const expected = decode(rawExpected);
      const verdict = validateCommandAuthority(
        envelope,
        makeFacts(decode(preset(payload.facts, factsId)) as Record<string, unknown>),
        makeState(decode(preset(payload.states, stateId)) as Record<string, unknown>),
      );
      const actual = verdict.ok
        ? { ok: true, target: verdict.command.target }
        : { ok: false, reason: verdict.reason };
      assert.deepEqual(actual, expected, `case ${index} verdict changed: ${JSON.stringify(envelope)}`);
    });
  });

  it("covers every authority command", () => {
    const seen = new Set<string>();
    for (const [envelope] of payload.cases) {
      const command = (envelope as { command?: unknown } | null)?.command;
      if (typeof command === "string") seen.add(command);
    }
    for (const command of AUTHORITY_COMMANDS) {
      assert.ok(seen.has(command), `commandAuthorityVerdicts: no case for ${command}`);
    }
  });
});
