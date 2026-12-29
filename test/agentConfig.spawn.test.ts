// AGT-03 (D-03/D-04/D-05/D-10): pure agentConfig core — form validation,
// write-target scope decision, merge planning (R05: literal argv only).

import assert from "node:assert/strict";
import {
  resolveWriteTarget,
  planAgentWrite,
  planAgentRemoval,
} from "../src/discovery/agentConfig.js";
import { noopLog } from "../src/util/log.js";

const log = noopLog;

import {
  validateLiteralAgentForm,
  agentDefinitionToManagementForm,
  rawJsonToManagementForm,
} from "../src/discovery/agentConfig.js";
import {
  AgentConfigurationRepository,
  type AgentConfigurationHost,
} from "../src/host/agentConfigurationRepository.js";


import { once } from "node:events";
import { spawnAgent } from "../src/connection/spawn.js";

const CHILD_MOCK = "dist-test/test/child-mock.js";

/** Spawns the written agent definition against the real adapter; echoes argv back. */
async function spawnEcho(agentDefinition: { command: string; args?: string[] }): Promise<string[]> {
  const spawned = spawnAgent(
    { command: agentDefinition.command, args: [CHILD_MOCK, ...(agentDefinition.args ?? [])] },
    process.cwd(),
    { baseEnv: { ...process.env, MOCK_SCRIPT: "argv-echo" } },
  );
  try {
    const child = spawned.child;
    assert.ok(child.stdout);
    child.stdout.setEncoding("utf8");
    const [chunk] = (await once(child.stdout, "data")) as [string];
    await spawned.exited;
    return JSON.parse(chunk.trim()) as string[];
  } finally {
    // argv-echo self-exits; this only owns the child when a later step throws.
    await spawned.kill().catch(() => {});
  }
}

describe("repository consumes the literal agent definition shape directly (R05)", () => {
  function repoHarness(initial: {
    workspace?: Record<string, unknown>;
    user?: Record<string, unknown>;
  }) {
    const state = {
      workspace: initial.workspace === undefined ? undefined : { ...initial.workspace },
      user: initial.user === undefined ? undefined : { ...initial.user },
    };
    const writes: { value: unknown; target: string }[] = [];
    const host: AgentConfigurationHost = {
      inspectAgents: () => ({
        ...(state.workspace === undefined ? {} : { workspaceValue: state.workspace }),
        ...(state.user === undefined ? {} : { globalValue: state.user }),
      }),
      effectiveAgents: () => state.workspace ?? state.user,
      folderDefiningAgents: () => undefined,
      writeAgents: async (value, target) => {
        writes.push({ value, target });
        if (target === "workspace") state.workspace = value as Record<string, unknown>;
        else state.user = value as Record<string, unknown>;
      },
    };
    return { repo: new AgentConfigurationRepository(host), state, writes };
  }

  it("exact vector write preserves [\"\"], quoted args, stored env and scope siblings", async () => {
    const { repo, writes } = repoHarness({
      workspace: {
        sibling: { command: "keep", env: { A: "1" } },
        edited: { command: "old", args: ["old"], env: { KEEP: "me" } },
      },
    });
    const result = await repo.applyWrite(
      repo.planWrite("edited", {
        command: "new",
        args: ['a "b" c', ""],
      }),
    );
    assert.deepStrictEqual(result, { status: "applied", target: "workspace" });
    assert.equal(writes.length, 1);
    assert.deepStrictEqual(writes[0]!.value, {
      sibling: { command: "keep", env: { A: "1" } },
      edited: { command: "new", args: ['a "b" c', ""], env: { KEEP: "me" } },
    });
  });

  it("a rejected save changes nothing — no write leaves the repository", async () => {
    // Folder target with no resolvable folder: planWrite targets folder only
    // when a folder scope defines schaltpult.agents; simulate via a folder-defining
    // host whose folder disappears between plan and apply.
    const state = { folder: { a: { command: "f" } } };
    let folderPresent = true;
    const writes: unknown[] = [];
    const host: AgentConfigurationHost = {
      inspectAgents: () => ({ workspaceFolderValue: state.folder }),
      effectiveAgents: () => state.folder,
      folderDefiningAgents: () => (folderPresent ? { resource: "f1" } : undefined),
      writeAgents: async (value) => {
        writes.push(value);
      },
    };
    const repo = new AgentConfigurationRepository(host);
    const plan = repo.planWrite("b", { command: "x", args: [""] });
    folderPresent = false; // the folder vanishes before the confirmed write
    const result = await repo.applyWrite(plan);
    assert.deepStrictEqual(result, {
      status: "refused",
      reason: "the folder scope that defined schaltpult.agents is no longer present; re-open the settings to retry",
    });
    assert.deepStrictEqual(writes, [], "a refused save must not write any scope");
  });
});

describe("configured write traces byte-identically to the spawn adapter (R05)", () => {
  function harness() {
    const state = { workspace: {} as Record<string, unknown> | undefined };
    const writes: unknown[] = [];
    const host: AgentConfigurationHost = {
      inspectAgents: () => (state.workspace === undefined ? {} : { workspaceValue: state.workspace }),
      effectiveAgents: () => state.workspace,
      folderDefiningAgents: () => undefined,
      writeAgents: async (value) => {
        writes.push(value);
        state.workspace = value as Record<string, unknown>;
      },
    };
    return { repo: new AgentConfigurationRepository(host), writes, state };
  }

  const tricky = ['a "b" c', "sp ace", "tab\there", "l1\nl2", "back\\slash", "ünïcode→", "%VAR%", "--flag", ""];

  async function writeAndExtract(args: string[]): Promise<{ command: string; args: string[] }> {
    const command = process.execPath;
    const form = { name: "myAgent", displayName: "", command, args };
    const validated = validateLiteralAgentForm(form);
    assert.deepStrictEqual(validated, { ok: true });
    const { repo, writes, state } = harness();
    const result = await repo.applyWrite(repo.planWrite("myAgent", { command, args }));
    assert.deepStrictEqual(result, { status: "applied", target: "workspace" });
    assert.equal(writes.length, 1);
    // Read the agent definition back from the state the host would persist — the
    // write value is the configured source of truth, never a local copy.
    const persisted = (state.workspace as Record<string, { command: string; args?: string[] }>).myAgent;
    return { command: persisted.command, args: persisted.args ?? [] };
  }

  it("hand-picked literal vector: editor write → settings value → OS argv, exact", async () => {
    const agentDefinition = await writeAndExtract(tricky);
    assert.deepEqual(await spawnEcho(agentDefinition), tricky);
  });

  it("zero argv and [\"\"] spawn distinctly through the same trace", async () => {
    assert.deepEqual(await spawnEcho(await writeAndExtract([])), []);
    assert.deepEqual(await spawnEcho(await writeAndExtract([""])), [""]);
  });
});
