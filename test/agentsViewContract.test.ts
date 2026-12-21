// 13-01 (D13-14/T-13-01): the Agents-view wire contract + intent validator —
// type-level snapshot shape assertions plus the exhaustive accept/reject table.

import assert from "node:assert/strict";
import type { AgentsIntentCommand } from "../src/agentsView/contract.js";
import {
  AGENTS_COMMAND_LIST,
  validateAgentsIntent,
  type AgentsIntentVerdict,
} from "../src/agentsView/intentValidator.js";

const state = {
  agentNames: ["claude", "gemini"],
  sessionIds: ["s1", "s2"],
  sessionRows: [
    { agentName: "claude", cwd: "/ws", sessionId: "s1" },
    { agentName: "gemini", cwd: "/ws", sessionId: "s1" },
    { agentName: "claude", cwd: "/ws", sessionId: "s2" },
  ],
};

describe("agentsViewContract", () => {

  describe("validateAgentsIntent", () => {
    it("rejects malformed payloads and unknown commands", () => {
      assert.deepEqual(validateAgentsIntent(null, state), { accepted: false, reason: "malformed payload" });
      assert.deepEqual(validateAgentsIntent("agents/ready", state), { accepted: false, reason: "malformed payload" });
      assert.deepEqual(validateAgentsIntent({ command: 7 }, state), { accepted: false, reason: "non-string command" });
      assert.deepEqual(validateAgentsIntent({ command: "agents/nonsense" }, state), { accepted: false, reason: "unknown command" });
    });

    it("accepts every AgentsIntentCommand with a valid payload (exhaustive)", () => {
      const payloads: Record<AgentsIntentCommand, unknown> = {
        "agents/ready": { command: "agents/ready" },
        "agents/toggle-expand": { command: "agents/toggle-expand", agentName: "claude" },
        "agents/refresh": { command: "agents/refresh", agentName: "claude" },
        "agents/choose-folder": { command: "agents/choose-folder" },
        "agents/edit": { command: "agents/edit", agentName: "claude" },
        "agents/remove": { command: "agents/remove", agentName: "claude" },
        "agents/copy-session-id": { command: "agents/copy-session-id", sessionId: "s1" },
        "agents/forget-session": { command: "agents/forget-session", sessionId: "s1" },
        "agents/load-more": { command: "agents/load-more", agentName: "claude" },
        "agents/open-session": { command: "agents/open-session", agentName: "claude", cwd: "/ws", sessionId: "s1" },
        "agents/consent": { command: "agents/consent", agentName: "claude" },
        "agents/authenticate": { command: "agents/authenticate", agentName: "claude" },
        "agents/retry": { command: "agents/retry", agentName: "claude" },
        "agents/choose-folder-hint": { command: "agents/choose-folder-hint", agentName: "claude" },
        "agents/copy-result": { command: "agents/copy-result", agentName: "claude", cwd: "/ws", sessionId: "s1", outcome: "copied" },
        "agents/add": { command: "agents/add" },
      };
      const listed = new Set<string>(AGENTS_COMMAND_LIST);
      for (const command of Object.keys(payloads) as AgentsIntentCommand[]) {
        assert.ok(listed.has(command), `${command} missing from AGENTS_COMMAND_LIST`);
        const verdict = validateAgentsIntent(payloads[command], state);
        assert.deepEqual(verdict.accepted, true, `${command} rejected: ${verdict.accepted ? "" : verdict.reason}`);
      }
      assert.equal(listed.size, 16);
    });

    it("rejects missing or wrong-typed payload fields", () => {
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/refresh" }, state),
        { accepted: false, reason: "non-string agentName" },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/refresh", agentName: 42 }, state),
        { accepted: false, reason: "non-string agentName" },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/refresh", agentName: "" }, state),
        { accepted: false, reason: "non-string agentName" },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/copy-session-id", sessionId: 42 }, state),
        { accepted: false, reason: "non-string sessionId" },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/open-session", agentName: "claude", sessionId: "s1", cwd: "" }, state),
        { accepted: false, reason: "non-string cwd" },
      );
    });

    it("accepts agents/add with no fields and rejects extra fields", () => {
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/add" }, state),
        { accepted: true, intent: { command: "agents/add" } },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/add", agentName: "claude" }, state),
        { accepted: false, reason: "unexpected field: agentName" },
      );
    });

    it("membership gate: unlisted agentName/sessionId reject (T-13-02)", () => {
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/refresh", agentName: "unknown-agent" }, state),
        { accepted: false, reason: "agentName is not a listed agent" },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/forget-session", sessionId: "s9" }, state),
        { accepted: false, reason: "sessionId is not a listed session" },
      );
    });

    it("rejects unexpected extra fields (strict key allowlist)", () => {
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/refresh", agentName: "claude", extra: 1 }, state),
        { accepted: false, reason: "unexpected field: extra" },
      );
      assert.deepEqual(
        validateAgentsIntent({ command: "agents/ready", agentName: "claude" }, state),
        { accepted: false, reason: "unexpected field: agentName" },
      );
    });

    describe("current-row tuple correlation (FIX-17)", () => {
      const open = (agentName: string, cwd: string, sessionId: string): AgentsIntentVerdict =>
        validateAgentsIntent(
          { command: "agents/open-session", agentName, cwd, sessionId },
          state,
        );

      it("accepts exactly the rows the current host projection carries", () => {
        for (const row of state.sessionRows) {
          assert.equal(
            open(row.agentName, row.cwd, row.sessionId).accepted,
            true,
            `${row.agentName}/${row.cwd}/${row.sessionId} must open`,
          );
        }
      });

      it("rejects a session id that exists only under another agent (wrong agent + same id)", () => {
        // s2 is a claude row; gemini carries s1 only.
        assert.equal(open("gemini", "/ws", "s2").accepted, false);
      });

      it("rejects a forged, case-changed or one-character cwd difference", () => {
        for (const cwd of ["/ws-forged", "/WS", "/ws ", "/ws/", "/other"]) {
          assert.equal(open("claude", cwd, "s1").accepted, false, `cwd ${JSON.stringify(cwd)} must reject`);
        }
      });

      it("rejects a row hidden from the state (stale/deleted)", () => {
        const withoutS1 = {
          ...state,
          sessionIds: ["s2"],
          sessionRows: state.sessionRows.filter((r) => r.sessionId !== "s1"),
        };
        assert.equal(
          validateAgentsIntent(
            { command: "agents/open-session", agentName: "claude", cwd: "/ws", sessionId: "s1" },
            withoutS1,
          ).accepted,
          false,
        );
      });

      it("keeps non-string and extra-key rejection on the open path", () => {
        assert.deepEqual(
          validateAgentsIntent({ command: "agents/open-session", agentName: "claude", sessionId: "s1", cwd: 7 }, state),
          { accepted: false, reason: "non-string cwd" },
        );
        assert.deepEqual(
          validateAgentsIntent(
            { command: "agents/open-session", agentName: "claude", sessionId: "s1", cwd: "/ws", extra: 1 },
            state,
          ),
          { accepted: false, reason: "unexpected field: extra" },
        );
      });
    });
  });
});

// --- 57-02 Task 3: identity-bearing intents + copy result (HIST-04/HIST-07) --

describe("agentsView contract: identity-bearing intents (57-02 Task 3)", () => {
  const rowState = {
    agentNames: ["claude", "gemini"],
    sessionIds: ["s1", "s2"],
    sessionRows: [
      { agentName: "claude", cwd: "/ws", sessionId: "s1" },
      { agentName: "gemini", cwd: "/ws", sessionId: "s1" },
      { agentName: "claude", cwd: "/ws", sessionId: "s2" },
    ],
  };
  const accepts = (payload: unknown): boolean => validateAgentsIntent(payload, rowState).accepted;

  it("copy-session-id: sessionId alone unchanged; the optional pair must be one current row", () => {
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1" }), true);
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1", agentName: "claude", cwd: "/ws" }), true);
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1", agentName: "gemini", cwd: "/ws" }), true);
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1", agentName: "claude" }), false, "agentName without cwd");
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1", cwd: "/ws" }), false, "cwd without agentName");
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1", agentName: "gemini", cwd: "/other" }), false, "foreign triple");
    assert.equal(accepts({ command: "agents/copy-session-id", sessionId: "s1", agentName: "claude", cwd: "/ws", extra: 1 }), false, "extra key");
  });

  it("forget-session follows the same optional-pair rule", () => {
    assert.equal(accepts({ command: "agents/forget-session", sessionId: "s1" }), true);
    assert.equal(accepts({ command: "agents/forget-session", sessionId: "s2", agentName: "claude", cwd: "/ws" }), true);
    assert.equal(accepts({ command: "agents/forget-session", sessionId: "s2", agentName: "gemini", cwd: "/ws" }), false);
    assert.equal(accepts({ command: "agents/forget-session", sessionId: "s2", cwd: "/ws" }), false);
  });

  it("authenticate and consent accept bounded echo strings (≤256, no control chars)", () => {
    assert.equal(accepts({ command: "agents/authenticate", agentName: "claude" }), true);
    assert.equal(accepts({ command: "agents/authenticate", agentName: "claude", methodId: "m-1" }), true);
    assert.equal(accepts({ command: "agents/authenticate", agentName: "claude", methodId: "" }), false);
    assert.equal(accepts({ command: "agents/authenticate", agentName: "claude", methodId: 42 }), false);
    assert.equal(accepts({ command: "agents/authenticate", agentName: "claude", methodId: "x".repeat(257) }), false);
    assert.equal(accepts({ command: "agents/authenticate", agentName: "claude", methodId: "ok\nbad" }), false);

    assert.equal(accepts({ command: "agents/consent", agentName: "claude" }), true);
    assert.equal(accepts({ command: "agents/consent", agentName: "claude", revision: "rev-1" }), true);
    assert.equal(accepts({ command: "agents/consent", agentName: "claude", revision: "" }), false);
    assert.equal(accepts({ command: "agents/consent", agentName: "claude", revision: "x".repeat(257) }), false);
    assert.equal(accepts({ command: "agents/consent", agentName: "claude", revision: "ok\u0001bad" }), false);
  });

  it("copy-result accepts only a current row and the copied/copy-failed outcome", () => {
    const ok = (outcome: unknown, triple = { agentName: "claude", cwd: "/ws", sessionId: "s1" }) =>
      accepts({ command: "agents/copy-result", ...triple, outcome });
    assert.equal(ok("copied"), true);
    assert.equal(ok("copy-failed"), true);
    assert.equal(ok("nope"), false, "unknown outcome");
    assert.equal(ok(undefined), false, "missing outcome");
    assert.equal(ok("copied", { agentName: "gemini", cwd: "/ws", sessionId: "s2" }), false, "foreign triple");
    assert.equal(
      accepts({ command: "agents/copy-result", agentName: "claude", cwd: "/ws", sessionId: "s1", outcome: "copied", extra: 1 }),
      false,
      "extra key",
    );
    assert.equal(
      accepts({ command: "agents/copy-result", agentName: "claude", sessionId: "s1", outcome: "copied" }),
      false,
      "missing cwd",
    );
  });
});
