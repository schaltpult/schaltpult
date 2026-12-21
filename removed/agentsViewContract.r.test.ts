// Extracted from ./agentsViewContract.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 13-01 (D13-14/T-13-01): the Agents-view wire contract + intent validator —
// type-level snapshot shape assertions plus the exhaustive accept/reject table.

import assert from "node:assert/strict";
import type { AgentsRowView, AgentsSnapshot, AgentsHostMessage } from "../src/agentsView/contract.js";
import { validateAgentsIntent, type AgentsIntentVerdict } from "../src/agentsView/intentValidator.js";

const agentRow: AgentsRowView = {
  id: "agent:claude",
  type: "agent",
  level: 1,
  label: "Claude",
  description: "acpgui",
  tooltip: "Claude\nHistory folder: /home/buz/code/acpgui",
  expanded: true,
  agentName: "claude",
};

const sessionRow: AgentsRowView = {
  id: "session:claude:/ws:s1",
  type: "session",
  level: 2,
  label: "Refactor (open in Chat)",
  description: "5m ago",
  tooltip: "Claude\ns1\n/ws",
  source: "live",
  agentName: "claude",
  cwd: "/ws",
  sessionId: "s1",
};

const loadMoreRow: AgentsRowView = {
  id: "agent:claude:load-more",
  type: "load-more",
  level: 2,
  label: "Load more…",
  commandHint: "schaltpult.loadMoreSessions",
  agentName: "claude",
};

const snapshot: AgentsSnapshot = {
  rev: 3,
  rows: [agentRow, sessionRow, loadMoreRow],
  focusedRowId: null,
};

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
  describe("snapshot shape (D13-14)", () => {
    it("accepts a full example snapshot with flat rows", () => {
      assert.equal(snapshot.rev, 3);
      assert.equal(snapshot.rows.length, 3);
      assert.equal(snapshot.rows[0]!.type, "agent");
      assert.equal(snapshot.rows[1]!.source, "live");
      assert.equal(snapshot.rows[2]!.type, "load-more");
    });

    it("host message wraps the snapshot under t: agents", () => {
      const message: AgentsHostMessage = { t: "agents", snapshot };
      assert.equal(message.t, "agents");
      assert.equal(message.snapshot.rows[0]!.id, "agent:claude");
    });
  });

  describe("validateAgentsIntent", () => {

    it("verdicts form an accepted/rejected union with a reason string", () => {
      const accepted: AgentsIntentVerdict = { accepted: true, intent: { command: "agents/ready" } };
      const rejected: AgentsIntentVerdict = { accepted: false, reason: "unknown command" };
      assert.equal(accepted.accepted, true);
      assert.equal(typeof rejected.reason, "string");
    });

    describe("current-row tuple correlation (FIX-17)", () => {
      const open = (agentName: string, cwd: string, sessionId: string): AgentsIntentVerdict =>
        validateAgentsIntent(
          { command: "agents/open-session", agentName, cwd, sessionId },
          state,
        );

      it("rejects a one-character session id difference and an empty row set", () => {
        assert.equal(open("claude", "/ws", "s1 ").accepted, false);
        assert.equal(open("claude", "/ws", "S1").accepted, false);
        assert.equal(
          validateAgentsIntent(
            { command: "agents/open-session", agentName: "claude", cwd: "/ws", sessionId: "s1" },
            { agentNames: ["claude"], sessionIds: ["s1"], sessionRows: [] },
          ).accepted,
          false,
        );
      });
    });
  });
});
