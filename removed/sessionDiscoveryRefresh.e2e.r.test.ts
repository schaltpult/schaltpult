// Extracted from ./sessionDiscoveryRefresh.e2e.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R

// 06-05 (G-06-2): refresh-aware integration regressions against the REAL
// compiled extension/provider/discovery/initializeConnection/model/stores —
// only VS Code, spawn/transport/RPC boundaries and the chat panel are fake
// (test/support/sessionDiscoveryHarness.ts). Canonical successor of the
// bounded diagnosis reproduction (temp/session-discovery-refresh-loop.cjs).
//
// Task 1 (tracer): explicit expansion produces exactly one initialize/list
// cycle and one greeting; observational reads produce zero work and the
// invalidation queue drains to quiescence.
// Task 2: fetching indicators are bound to ACCEPTED discovery work, and every
// cursor-bearing successful page exposes idle, actionable pagination.

import assert from "node:assert/strict";
import { createHistoryDiscoveryCoordinator } from "../src/host/historyDiscoveryCoordinator.js";
import { type DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import { type SessionDiscoveryHarness } from "./support/sessionDiscoveryHarness.js";

function agentRowOf(h: SessionDiscoveryHarness) {
  const root = h.readRoot();
  assert.ok(root.length > 0, "catalog renders at least one agent row");
  const agent = root[0];
  assert.equal(agent.type, "agent");
  return agent;
}

/** The explicit user expansion path (onDidExpandElement — never getChildren). */
async function expandAgent(h: SessionDiscoveryHarness) {
  const agent = agentRowOf(h);
  h.fireExpand(agent);
  await h.turn();
  return agent;
}

describe("B06/A03 discovery target identity + unified folder transitions (06.2-07 Task 1)", () => {
  const agentDefinition = { command: "discovery-agent", args: [] };

  function coordinatorFixture(opts: { folders?: string[] } = {}) {
    let setting: string | undefined;
    let folders = opts.folders ?? ["/ws"];
    const calls: string[] = [];
    const targets: DiscoveryTarget[] = [];
    const reconciles: unknown[] = [];
    let refreshes = 0;
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => setting,
      workspaceFolderPaths: () => folders,
      catalog: () => [{ name: "mock", agentDefinition }],
      sessionListCapable: () => true,
      listing: {
        expand: (target) => {
          targets.push(target);
          calls.push(`expand:${target.cwd}:${target.generation}`);
          return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
        },
        loadMore: async (agentName, cwd) => {
          calls.push(`loadMore:${agentName}:${cwd}`);
        },
        closeBranch: (agentName, cwd) => {
          calls.push(`close:${agentName}:${cwd}`);
        },
        retryAfterAuth: async () => {},
        authenticate: async () => {},
        authMethods: () => [],
      },
      reconcile: (input) => reconciles.push(input),
      refreshTree: () => {
        refreshes += 1;
      },
      log: () => {},
    });
    return {
      coord,
      calls,
      targets,
      reconciles,
      refreshCount: () => refreshes,
      setSetting(value: string | undefined) {
        setting = value;
      },
      setFolders(value: string[]) {
        folders = value;
      },
    };
  }

  it("B06: a defaultWorkingDirectory setting change routes through the SAME transition", () => {
    const f = coordinatorFixture();
    f.coord.expandAgent("mock");
    f.setSetting("/b");
    f.coord.onSettingChanged();
    assert.deepEqual(
      f.calls.filter((c) => c.startsWith("close:") || c.startsWith("expand:")),
      ["expand:/ws:0", "close:mock:/ws", "expand:/b:1"],
      "setting A→B revokes A and refreshes B under a new generation",
    );
  });

  it("B06: a workspace-folder change transitions; an explicit override stays authoritative", () => {
    const f = coordinatorFixture();
    f.setSetting(undefined);
    f.coord.expandAgent("mock");
    f.setFolders(["/multi-1", "/multi-2"]);
    f.coord.onWorkspaceFoldersChanged();
    assert.equal(f.coord.historyCwd(), undefined, "multi-root resolves no folder");
    assert.ok(f.calls.includes("close:mock:/ws"), "old folder revoked");

    f.setFolders(["/single"]);
    f.coord.onWorkspaceFoldersChanged();
    assert.equal(f.coord.historyCwd(), "/single");

    f.coord.chooseFolder("/picked");
    f.setSetting("/setting-ignored");
    f.setFolders(["/folders-ignored"]);
    f.coord.onSettingChanged();
    f.coord.onWorkspaceFoldersChanged();
    assert.equal(f.coord.historyCwd(), "/picked", "override beats setting and workspace folders");
    assert.equal(
      f.calls.filter((c) => c.startsWith("expand:")).length,
      3,
      "no re-listing while the override is authoritative",
    );
  });

  it("B06: a late old-target event is inert — no rows, no reconcile, no refresh", () => {
    const f = coordinatorFixture();
    f.coord.expandAgent("mock");
    const oldTarget = f.targets[0];
    f.coord.chooseFolder("/other");
    const refreshesBefore = f.refreshCount();
    f.coord.handleEvent(oldTarget, {
      type: "page",
      rows: [{ sessionId: "old", cwd: "/ws", title: "Old", lastActiveAt: undefined }],
      nextCursor: null,
      restart: true,
    });
    f.coord.handleEvent(oldTarget, { type: "complete", rows: [] });
    const snapshot = f.coord.snapshotListings();
    assert.ok(
      (snapshot.mock?.state.rows ?? []).every((r) => r.sessionId !== "old"),
      "late old-target rows never attach to the new folder",
    );
    assert.deepEqual(f.reconciles, [], "old-target completion never reconciles/prunes");
    assert.equal(f.refreshCount(), refreshesBefore, "inert events schedule no refresh");
  });
});
