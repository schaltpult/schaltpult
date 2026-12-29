// Pure AgentConfigurationRepository tests — no compiled extension loader.
import assert from "node:assert/strict";
import {
  AgentConfigurationRepository,
  type AgentConfigurationHost,
} from "../src/host/agentConfigurationRepository.js";

function folderUri(fsPath: string) {
  return { fsPath, toString: () => `file://${fsPath}` };
}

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
  it("B10: removal targets the key's owning scope even when a higher scope holds an unrelated map", async () => {
    const { repo, state, writes } = repoHarness({
      folder: { other: { command: "f" } },
      user: { userAgent: { command: "u" }, keep: { command: "k" } },
    });

    const plan = repo.planRemoval("userAgent");
    assert.ok(plan.ok, "the shadowed user key is removable from its defining scope");
    const result = await repo.applyRemoval("userAgent");

    assert.deepEqual(result, { status: "applied", target: "user" });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].target, "user");
    assert.deepEqual(writes[0].value, { keep: { command: "k" } });
    assert.deepEqual(state.folder, { other: { command: "f" } }, "folder scope untouched");
  });

  it("B10: removableNames unions every scope's own keys with the effective catalog", () => {
    const { repo } = repoHarness({
      folder: { folderOnly: { command: "f" } },
      workspace: { wsOnly: { command: "w" } },
      user: { userOnly: { command: "u" } },
    });

    const names = repo.removableNames();
    for (const expected of ["folderOnly", "wsOnly", "userOnly"]) {
      assert.ok(names.includes(expected), `${expected} must be removable`);
    }
  });

  it("override chain: folder removal writes the owning folder resource and reports the revealed workspace agent definition", async () => {
    const { repo, state, writes, f1 } = repoHarness({
      folder: { agent: { command: "f" }, fOther: { command: "fo" } },
      workspace: { agent: { command: "w" }, wOther: { command: "wo" } },
    });

    const plan = repo.planRemoval("agent");
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.equal(plan.target, "folder");
      assert.equal((plan as { reveals?: string }).reveals, "workspace");
      assert.equal(plan.folderResource, f1, "the owning folder resource is captured for the write");
    }
    const result = await repo.applyRemoval("agent", plan.ok ? plan.folderResource : undefined);

    assert.deepEqual(result, { status: "applied", target: "folder", reveals: "workspace" });
    assert.equal(writes[0].target, "folder");
    assert.equal(writes[0].resource, f1, "multi-root write lands on the defining folder");
    assert.deepEqual(state.folder, { fOther: { command: "fo" } });
    assert.deepEqual(
      state.workspace,
      { agent: { command: "w" }, wOther: { command: "wo" } },
      "the revealed workspace definition survives untouched",
    );
  });

  it("stale: the key deleted concurrently before apply refuses with no write", async () => {
    const { repo, writes, state } = repoHarness({ user: { agent: { command: "u" } } });
    const plan = repo.planRemoval("agent");
    assert.ok(plan.ok);

    delete state.user!.agent; // concurrent hand edit removes the key first

    const result = await repo.applyRemoval("agent");
    assert.equal(result.status, "stale");
    if (result.status === "stale") {
      assert.match(result.reason, /changed while the removal was pending/);
    }
    assert.deepEqual(writes, [], "no write on the stale apply");
  });

  it("write apply rechecks too: a sibling added after planning survives the write", async () => {
    const { repo, writes, state } = repoHarness({
      user: { keep: { command: "k" } },
    });
    const plan = repo.planWrite("agent", { command: "x" });

    state.user!.handAdded = { command: "hand-added" };
    const result = await repo.applyWrite(plan);

    assert.deepEqual(result, { status: "applied", target: "user" });
    assert.deepEqual(writes[0].value, {
      keep: { command: "k" },
      handAdded: { command: "hand-added" },
      agent: { command: "x" },
    });
  });
});
