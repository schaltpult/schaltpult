// Extracted from ./agentsListing.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57-05 (HIST-02): buildAgentsSnapshot assembles the browser snapshot purely
// from host facts. The placeholder "history is unavailable in the browser yet"
// row no longer exists; the shared session-tree model decides every state.
import assert from "node:assert/strict";
import type { AgentsRowView } from "../src/agentsView/contract.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { SessionCapabilityRecord } from "../src/discovery/capabilityCache.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";
import { BROWSER_AGENTS_ACTIONS, buildAgentsSnapshot, type BuildAgentsSnapshotInput } from "../src/server/agentsListing.js";

const catalog: CatalogEntry[] = [
  { name: "claude", agentDefinition: { command: "claude", args: ["--acp"], displayName: "Claude" } },
  { name: "gemma", agentDefinition: { command: "gemma" } },
];
const CWD = "/work/project";
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

function entry(agentName: string, sessionId: string): HistoryEntry {
  return {
    agentName,
    cwd: CWD,
    sessionId,
    title: `Saved ${sessionId}`,
    createdAt: NOW - 86_400_000,
    lastActiveAt: NOW - 3_600_000,
  };
}

function input(overrides: Partial<BuildAgentsSnapshotInput> = {}): BuildAgentsSnapshotInput {
  return {
    catalog,
    historyCwd: CWD,
    capabilities: {},
    entries: [],
    openSessions: [],
    consented: {},
    listings: {},
    refreshing: {},
    refreshable: new Set<string>(),
    expanded: new Set<string>(),
    focusedRowId: null,
    permittedActions: BROWSER_AGENTS_ACTIONS,
    now: NOW,
    ...overrides,
  };
}

function sessionRows(snapshot: { rows: readonly AgentsRowView[] }): AgentsRowView[] {
  return snapshot.rows.filter(row => row.type === "session");
}

describe("buildAgentsSnapshot (browser host projection, 57-05)", () => {

  it("a known no-capability agent keeps its saved rows inert", () => {
    const capabilities: Record<string, SessionCapabilityRecord> = {
      claude: { sessionList: false, loadSession: false, sessionResume: false },
    };
    const snapshot = buildAgentsSnapshot(input({
      capabilities,
      entries: [entry("claude", "local-1")],
      expanded: new Set(["claude"]),
    }));
    const sessions = sessionRows(snapshot);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]!.openable, false);
  });

  it("collapsed agents carry their tier-1 row only", () => {
    const snapshot = buildAgentsSnapshot(input({
      entries: [entry("claude", "local-1")],
      capabilities: { claude: { sessionList: false, loadSession: true, sessionResume: false } },
    }));
    assert.deepEqual(snapshot.rows.map(row => row.type), ["agent", "agent"]);
  });
});
