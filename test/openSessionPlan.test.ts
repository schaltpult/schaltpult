// The shared open-saved-session pre-flight: via, label, already-open shortcut,
// catalog/consent gates and the outcome → catalog message-key map.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { SessionCapabilityRecord } from "../src/discovery/capabilityCache.js";
import {
  openSessionLabel,
  openSessionMessageKey,
  openSessionOutcomeEffects,
  planOpenSession,
  type OpenSessionPlanInput,
} from "../src/sessionTree/openSession.js";

const ENTRY: CatalogEntry = { name: "agent", agentDefinition: { command: "agent" } };
const REF = { agentName: "agent", cwd: "/home/user/project", sessionId: "sess-12345678" };
const LOAD: SessionCapabilityRecord = { sessionList: true, loadSession: true, sessionResume: false };
const RESUME: SessionCapabilityRecord = { sessionList: true, loadSession: false, sessionResume: true };
const LIST_ONLY: SessionCapabilityRecord = { sessionList: true, loadSession: false, sessionResume: false };

function input(overrides: Partial<OpenSessionPlanInput> = {}): OpenSessionPlanInput {
  return {
    ref: REF,
    capabilities: LOAD,
    historyEntry: undefined,
    alreadyOpen: false,
    entry: ENTRY,
    consented: true,
    ...overrides,
  };
}

describe("open session planner", () => {
  const cases: Array<{
    name: string;
    input: OpenSessionPlanInput;
    expected: ReturnType<typeof planOpenSession>;
  }> = [
    {
      name: "already open wins over missing capabilities, entry and consent",
      input: input({ alreadyOpen: true, capabilities: undefined, entry: undefined, consented: false }),
      expected: { kind: "open", via: "none", label: "Session sess-123 · project", alreadyOpen: true },
    },
    {
      name: "already open still reports the advertised via and history label",
      input: input({
        alreadyOpen: true,
        capabilities: RESUME,
        historyEntry: { sessionId: REF.sessionId, title: "Saved title" },
      }),
      expected: { kind: "open", via: "resume", label: "Saved title · project", alreadyOpen: true },
    },
    {
      name: "load capability selects load",
      input: input(),
      expected: { kind: "open", via: "load", label: "Session sess-123 · project", alreadyOpen: false },
    },
    {
      name: "resume capability selects resume",
      input: input({ capabilities: RESUME }),
      expected: { kind: "open", via: "resume", label: "Session sess-123 · project", alreadyOpen: false },
    },
    {
      name: "missing capability refuses list-only",
      input: input({ capabilities: undefined }),
      expected: { kind: "refuse", reason: "list-only" },
    },
    {
      name: "list-only capability refuses list-only",
      input: input({ capabilities: LIST_ONLY }),
      expected: { kind: "refuse", reason: "list-only" },
    },
    {
      name: "missing catalog entry refuses unknown-agent",
      input: input({ entry: undefined }),
      expected: { kind: "refuse", reason: "unknown-agent" },
    },
    {
      name: "missing consent refuses consent-revoked with the entry",
      input: input({ consented: false }),
      expected: { kind: "refuse", reason: "consent-revoked", entry: ENTRY },
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      assert.deepEqual(planOpenSession(c.input), c.expected);
    });
  }

  it("labels from title, then firstPrompt, then the short session id, then the cwd basename", () => {
    assert.equal(
      openSessionLabel(REF, { sessionId: REF.sessionId, title: "Title", firstPrompt: "Prompt" }),
      "Title · project",
    );
    assert.equal(
      openSessionLabel(REF, { sessionId: REF.sessionId, firstPrompt: "First prompt" }),
      "First prompt · project",
    );
    assert.equal(openSessionLabel(REF, undefined), "Session sess-123 · project");
    assert.equal(
      openSessionLabel({ sessionId: "abcdefgh", cwd: "C:\\dev\\proj" }, undefined),
      "Session abcdefgh · proj",
    );
  });

  it("maps outcomes and refusals to the shared catalog message keys", () => {
    const keys: Array<[Parameters<typeof openSessionMessageKey>[0], string | undefined]> = [
      [{ kind: "refusal", reason: "list-only" }, "session.list-only"],
      [{ kind: "refusal", reason: "stale" }, "agents.session-stale"],
      [{ kind: "refusal", reason: "unknown-agent" }, "agents.open-unknown-agent"],
      [{ kind: "refusal", reason: "consent-revoked" }, undefined],
      [{ kind: "outcome", status: "unsupported" }, "session.list-only"],
      [{ kind: "outcome", status: "unknown-agent" }, "agents.open-unknown-agent"],
      [{ kind: "outcome", status: "failed", reason: "gone" }, "agents.open-gone"],
      [{ kind: "outcome", status: "failed", reason: "unsupported" }, undefined],
      [{ kind: "outcome", status: "failed" }, undefined],
      [{ kind: "outcome", status: "focused" }, undefined],
      [{ kind: "outcome", status: "opened" }, undefined],
      [{ kind: "outcome", status: "kept" }, undefined],
      [{ kind: "outcome", status: "consent-required" }, undefined],
    ];
    for (const [outcome, expected] of keys) {
      assert.equal(openSessionMessageKey(outcome), expected, JSON.stringify(outcome));
    }
  });

  it("maps every outcome and refusal to its host effects (row status, notice, consent card)", () => {
    const table: Array<[Parameters<typeof openSessionOutcomeEffects>[0], ReturnType<typeof openSessionOutcomeEffects>]> = [
      [{ kind: "refusal", reason: "list-only" }, { rowStatus: "openUnsupported", noticeKey: "session.list-only" }],
      [{ kind: "refusal", reason: "stale" }, { rowStatus: "sessionStale", noticeKey: "agents.session-stale" }],
      [{ kind: "refusal", reason: "unknown-agent" }, { rowStatus: "openUnknownAgent", noticeKey: "agents.open-unknown-agent" }],
      [{ kind: "refusal", reason: "consent-revoked", entry: ENTRY }, { rowStatus: "openConsentRevoked", consentCard: ENTRY }],
      [{ kind: "outcome", status: "focused" }, {}],
      [{ kind: "outcome", status: "opened" }, {}],
      [{ kind: "outcome", status: "kept" }, {}],
      [{ kind: "outcome", status: "unsupported" }, { rowStatus: "openUnsupported", noticeKey: "session.list-only" }],
      [{ kind: "outcome", status: "unknown-agent" }, { rowStatus: "openUnknownAgent", noticeKey: "agents.open-unknown-agent" }],
      [{ kind: "outcome", status: "consent-required", entry: ENTRY }, { rowStatus: "openConsentRevoked", consentCard: ENTRY }],
      [{ kind: "outcome", status: "failed", reason: "gone" }, { rowStatus: "openGone", noticeKey: "agents.open-gone" }],
      [{ kind: "outcome", status: "failed", reason: "unsupported" }, { rowStatus: "openUnsupported" }],
      [{ kind: "outcome", status: "failed" }, { rowStatus: "openFailed" }],
    ];
    for (const [input, expected] of table) {
      assert.deepEqual(openSessionOutcomeEffects(input), expected, JSON.stringify(input));
    }
  });
});
