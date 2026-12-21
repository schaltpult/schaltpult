// Extracted from ./agentsViewProjection.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 13-02 Task 1: the pure Agents-view projection — buildSessionTree output
// flattened into AgentsRowView[] with BYTE-IDENTICAL strings (D13-16/AV-07/
// AV-08/AV-21: every label/description/tooltip/suffix is copied verbatim
// from the model, never recomputed here). Fixtures follow sessionTree.test.ts.

import assert from "node:assert/strict";
import { type SessionTreeState } from "../src/sessionTree/model.js";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";

const NOW = 1_000_000_000_000;
const CWD = "/ws/project";

function entry(agentName: string, sessionId: string, lastActiveAt = NOW - 5 * 60_000): HistoryEntry {
  return { agentName, cwd: CWD, sessionId, title: undefined, firstPrompt: undefined, createdAt: 1, lastActiveAt };
}

function baseState(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return {
    agents: [
      { name: "nobs", displayName: "Nobs" },
      { name: "helper", displayName: "Helper" },
    ],
    historyCwd: CWD,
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

const rowsOf = (state: SessionTreeState, expanded: string[] = ["nobs", "helper"]) =>
  projectAgentsSnapshot({ state, expandedAgents: new Set(expanded), focusedRowId: null }).rows;

describe("agentsView projection: hint glyphs (UI-SPEC state table, 13-UI-REVIEW Top-2)", () => {

  it("the History-unavailable retry leaf carries the circle-slash glyph", () => {
    const state = baseState({
      capabilities: { nobs: { sessionList: false, loadSession: false, sessionResume: false } as never },
      entries: [entry("nobs", "any")],
    });
    const hint = rowsOf(state).find((r) => r.type === "hint");
    assert.notEqual(hint, undefined);
    assert.equal(hint?.label, "History unavailable");
    assert.equal(hint?.hintGlyph, "slash");
  });
});
