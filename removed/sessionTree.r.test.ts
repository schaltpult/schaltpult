// Extracted from ./sessionTree.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// D-01..D-03/D-06 + HIST-01/02/03 (plan 06-01 Task 2): the pure Agents tree
// model — label caps/precedence, open-in-Chat suffix, state hints, purity —
// plus the mock-store end-to-end tracer: upsert → tree rows → findBySession
// → focus path invoked.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSessionTree, type SessionTreeState } from "../src/sessionTree/model.js";
import type { ChatRegistryEntry } from "../src/chat/chatRegistry.js";

const NOW = 1_000_000_000_000;

function baseState(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return {
    agents: [{ name: "nobs", displayName: "Nobs" }],
    historyCwd: "/ws/project",
    capabilities: {},
    entries: [],
    openSessions: [],
    consented: {},
    listings: {},
    refreshing: {},
    now: NOW,
    ...overrides,
  };
}

describe("sessionTree model: tiers + states (D-01..D-03, D-06)", () => {

  it("terminology (§12): no user-facing 'open in tab' string remains anywhere in the tree module", () => {
    const source = readFileSync(join(process.cwd(), "src", "sessionTree", "model.ts"), "utf8");
    assert.ok(!source.includes("open in tab"), "the tree must say Open in Chat, never open in tab");
  });

  it("purity: identical state input produces identical rows across repeated renders", () => {
    const state = baseState({
      entries: [
        { agentName: "nobs", cwd: "/ws/project", sessionId: "s1", firstPrompt: "p".repeat(200), createdAt: 1, lastActiveAt: NOW },
      ],
      openSessions: [{ agentName: "nobs", cwd: "/ws/project", sessionId: "s1" }],
      capabilities: { nobs: { sessionList: false, loadSession: true, sessionResume: false } },
    });
    assert.deepEqual(buildSessionTree(state), buildSessionTree(state));
  });
});
