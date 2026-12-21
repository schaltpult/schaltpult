// Extracted from ./extensionAdapters.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Phase 3 extension-adapter gap coverage (nyquist audit): the five
// extension.ts behaviors that were previously verified only by grep/build —
// the saveAgentLiteral write-back adapter (R05, AGT-03/T-3-01), the
// onDidChangeConfiguration → panel.onAgentsConfigChanged wiring (03-01-03,
// AGT-06/D-12), the confirmUi non-modal removal adapter (03-02-02,
// AGT-03/T-3-05), the schaltpult.debugAgentsConfig command (03-03-03, AGT-05/T-3-08),
// and the activate() telemetry wiring (03-04-02, OBS-02). All tests drive the
// ACTUAL compiled extension through a controlled `vscode` import stub and
// assert on real side effects (config updates, posts, commands).

import assert from "node:assert/strict";
import {
  AgentConfigurationRepository,
  type AgentConfigurationHost,
} from "../src/host/agentConfigurationRepository.js";

function folderUri(fsPath: string) {
  return { fsPath, toString: () => `file://${fsPath}` };
}

// --- R06 (06.2-10): scope-aware agent configuration repository -------------------

type RepoScope = Record<string, { command: string }>;

function repoHarness(initial: {
  folder?: RepoScope;
  workspace?: RepoScope;
  user?: RepoScope;
}) {
  const state = {
    folder: initial.folder === undefined ? undefined : { ...initial.folder },
    workspace: initial.workspace === undefined ? undefined : { ...initial.workspace },
    user: initial.user === undefined ? undefined : { ...initial.user },
  };
  const writes: { value: unknown; target: string; resource?: unknown }[] = [];
  const f1 = folderUri("/w/f1"); // the one multi-root folder defining schaltpult.agents
  const host: AgentConfigurationHost = {
    inspectAgents: (resource?: unknown) => {
      if (resource === f1) {
        // Real VS Code resource inspect still carries the outer layers.
        return {
          ...(state.folder === undefined ? {} : { workspaceFolderValue: state.folder }),
          ...(state.workspace === undefined ? {} : { workspaceValue: state.workspace }),
          ...(state.user === undefined ? {} : { globalValue: state.user }),
        };
      }
      return {
        ...(state.folder === undefined ? {} : { workspaceFolderValue: state.folder }),
        ...(state.workspace === undefined ? {} : { workspaceValue: state.workspace }),
        ...(state.user === undefined ? {} : { globalValue: state.user }),
      };
    },
    effectiveAgents: () => state.folder ?? state.workspace ?? state.user,
    folderDefiningAgents: () => (state.folder === undefined ? undefined : { resource: f1 }),
    writeAgents: async (value, target, resource) => {
      writes.push({ value, target, resource });
      if (target === "folder") state.folder = value as RepoScope;
      else if (target === "workspace") state.workspace = value as RepoScope;
      else state.user = value as RepoScope;
    },
  };
  return { repo: new AgentConfigurationRepository(host), state, writes, f1 };
}

describe("agent configuration repository (R06)", () => {

  it("concurrent sibling edit during the confirm window survives the apply-time recheck", async () => {
    const { repo, writes, state } = repoHarness({
      user: { agent: { command: "u" }, keep: { command: "k" } },
    });
    const plan = repo.planRemoval("agent");
    assert.ok(plan.ok);

    // a hand settings.json edit in the confirm window adds a sibling
    state.user!.handAdded = { command: "hand-added" };
    const applyResult = await repo.applyRemoval("agent");

    assert.equal(applyResult.status, "applied");
    assert.deepEqual(
      writes[0].value,
      { keep: { command: "k" }, handAdded: { command: "hand-added" } },
      "the recheck clones the scope's CURRENT object",
    );
  });
});
