// 57-05 (T-57-14/T-57-15): strict authority for the browser Agents family.
// Every unknown key (including a forged operationId/cwd/cursor/methodId),
// foreign project/tab, non-member agent and child-shaped target is refused
// before any effect. Accepted verdicts carry the claimed project target and
// the validated intent.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { AgentsValidatorState } from "../src/agentsView/intentValidator.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = randomBytes(8).toString("hex");

const agentsState: AgentsValidatorState = {
  agentNames: ["claude"],
  sessionIds: ["remote-1"],
  sessionRows: [{ agentName: "claude", cwd: "/work/project", sessionId: "remote-1" }],
};

function makeFacts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: projectId => projectId === "p1" || projectId === "p2",
    chatExists: () => false,
    generationOf: () => undefined,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    agentsState: () => agentsState,
    ...overrides,
  };
}

function hostState(): PanelHostState {
  return {
    view: "welcome",
    chatId: "",
    live: false,
    crashed: false,
    openChatIds: [],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
  };
}

function verdictFor(envelope: Record<string, unknown>, facts: AuthorityFacts = makeFacts()) {
  return validateCommandAuthority(envelope, facts, hostState());
}

describe("agents command authority (57-05, T-57-14/T-57-15)", () => {
  it("refuses malformed, non-string and unknown agents commands", () => {
    assert.equal(verdictFor({ command: "agents/toggle-expand", projectId: "p1", agentName: "claude" }).ok, true);
    const notObject = validateCommandAuthority("nope", makeFacts(), hostState());
    assert.equal(notObject.ok, false);
    assert.equal(verdictFor({ command: 42 }, makeFacts()).ok, false);
    // agents/choose-folder is a real intent but not in this step's family.
    assert.equal(verdictFor({ command: "agents/choose-folder", projectId: "p1" }).ok, false);
  });

  it("refuses a forged operationId/cwd/cursor/methodId as an unknown key", () => {
    for (const extra of [
      { operationId: "op-1" },
      { cwd: "/work/project" },
      { cursor: "page-2" },
      { methodId: "login" },
    ]) {
      const verdict = verdictFor({ command: "agents/toggle-expand", projectId: "p1", agentName: "claude", ...extra });
      assert.equal(verdict.ok, false, `refused ${JSON.stringify(extra)}`);
      if (!verdict.ok) assert.match(verdict.reason, /intent rejected/);
    }
  });

  it("refuses a missing or non-string agentName and an agent outside the snapshot", () => {
    assert.equal(verdictFor({ command: "agents/refresh", projectId: "p1" }).ok, false);
    assert.equal(verdictFor({ command: "agents/refresh", projectId: "p1", agentName: 7 }).ok, false);
    const foreign = verdictFor({ command: "agents/refresh", projectId: "p1", agentName: "ghost" });
    assert.equal(foreign.ok, false);
    if (!foreign.ok) assert.match(foreign.reason, /not a listed agent/);
  });

  it("refuses a missing project claim, an unknown project and a foreign bound project", () => {
    assert.equal(verdictFor({ command: "agents/load-more", agentName: "claude" }).ok, false);
    assert.equal(verdictFor({ command: "agents/load-more", projectId: "p9", agentName: "claude" }).ok, false);
    const other = verdictFor({ command: "agents/load-more", projectId: "p2", agentName: "claude" });
    assert.equal(other.ok, false);
    if (!other.ok) assert.match(other.reason, /bound to another project/);
  });

  it("refuses a foreign tab id, an inactive lease and a child-shaped target", () => {
    assert.equal(verdictFor({ command: "agents/retry", projectId: "p1", agentName: "claude", tabId: "other" }).ok, false);
    assert.equal(verdictFor({ command: "agents/retry", projectId: "p1", agentName: "claude" }, makeFacts({ lease: () => "disconnected" })).ok, false);
    assert.equal(verdictFor({ command: "agents/retry", projectId: "p1", agentName: "claude", childId: "child-1" }).ok, false);
  });

  it("accepts each family command with the claimed project target and the validated intent", () => {
    for (const command of ["agents/toggle-expand", "agents/refresh", "agents/load-more", "agents/retry"] as const) {
      const verdict = verdictFor({ command, projectId: "p1", agentName: "claude" });
      assert.equal(verdict.ok, true, command);
      if (!verdict.ok) continue;
      assert.equal(verdict.command.command, command);
      assert.deepEqual(verdict.command.target, { kind: "project", projectId: "p1" });
      assert.deepEqual(verdict.command.intent, { command, agentName: "claude" });
    }
  });

  it("requires the current revision on a consent and a method id on a sign-in", () => {
    const consent = verdictFor({ command: "agents/consent", projectId: "p1", agentName: "claude", revision: "r1" });
    assert.equal(consent.ok, true);
    if (consent.ok && consent.command.command === "agents/consent") {
      assert.deepEqual(consent.command.intent, { command: "agents/consent", agentName: "claude", revision: "r1" });
    } else {
      assert.fail("the consent verdict carries an intent");
    }
    const missingRevision = verdictFor({ command: "agents/consent", projectId: "p1", agentName: "claude" });
    assert.equal(missingRevision.ok, false);
    const badRevision = verdictFor({ command: "agents/consent", projectId: "p1", agentName: "claude", revision: 7 });
    assert.equal(badRevision.ok, false);
    const authenticate = verdictFor({ command: "agents/authenticate", projectId: "p1", agentName: "claude", methodId: "agent-login" });
    assert.equal(authenticate.ok, true);
    if (authenticate.ok && authenticate.command.command === "agents/authenticate") {
      assert.deepEqual(authenticate.command.intent, { command: "agents/authenticate", agentName: "claude", methodId: "agent-login" });
    } else {
      assert.fail("the sign-in verdict carries an intent");
    }
    assert.equal(verdictFor({ command: "agents/authenticate", projectId: "p1", agentName: "claude" }).ok, false);
    assert.equal(verdictFor({ command: "agents/authenticate", projectId: "p1", agentName: "claude", methodId: 3 }).ok, false);
  });

  it("an empty agentsState refuses every member agent (no snapshot, no authority)", () => {
    const verdict = verdictFor(
      { command: "agents/toggle-expand", projectId: "p1", agentName: "claude" },
      makeFacts({ agentsState: () => ({ agentNames: [], sessionIds: [], sessionRows: [] }) }),
    );
    assert.equal(verdict.ok, false);
  });
});
