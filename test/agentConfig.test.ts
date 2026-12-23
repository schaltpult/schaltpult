// AGT-03 (D-03/D-04/D-05/D-10): pure agentConfig core — form validation,
// write-target scope decision, merge planning (R05: literal argv only).

import assert from "node:assert";
import {
  resolveWriteTarget,
  planAgentWrite,
  planAgentRemoval,
} from "../src/discovery/agentConfig.js";
import { noopLog } from "../src/util/log.js";

const log = noopLog;

describe("resolveWriteTarget (D-05 scope precedence)", () => {
  it("workspaceFolderValue present → folder", () => {
    assert.deepStrictEqual(resolveWriteTarget({ workspaceFolderValue: {} }), { target: "folder" });
  });
  it("workspaceValue present (no folder) → workspace", () => {
    assert.deepStrictEqual(resolveWriteTarget({ workspaceValue: {} }), { target: "workspace" });
  });
  it("globalValue only → user", () => {
    assert.deepStrictEqual(resolveWriteTarget({ globalValue: {} }), { target: "user" });
  });
  it("no scopes defined → user", () => {
    assert.deepStrictEqual(resolveWriteTarget({}), { target: "user" });
  });
});

describe("planAgentWrite (sibling preservation, T-3-01)", () => {
  it("merges into the TARGET scope's own object only; other scopes untouched", () => {
    const inspection = {
      workspaceFolderValue: { otherFolder: { command: "folder-agent" } },
      workspaceValue: { wsAgent: { command: "ws-agent" } },
      globalValue: { userAgent: { command: "user-agent" } },
    };
    const { target, merged } = planAgentWrite(inspection, "newAgent", { command: "new" }, log);
    assert.strictEqual(target, "folder");
    assert.deepStrictEqual(merged, {
      otherFolder: { command: "folder-agent" },
      newAgent: { command: "new" },
    });
    // workspace/global scopes were not folded into the folder write
    assert.strictEqual((merged as Record<string, unknown>).wsAgent, undefined);
    assert.strictEqual((merged as Record<string, unknown>).userAgent, undefined);
  });

  it("workspace target merges from workspaceValue, not folder-overridden effective value", () => {
    const inspection = {
      workspaceValue: { wsSibling: { command: "w" } },
    };
    const { target, merged } = planAgentWrite(inspection, "added", { command: "a" }, log);
    assert.strictEqual(target, "workspace");
    assert.deepStrictEqual(merged, { wsSibling: { command: "w" }, added: { command: "a" } });
  });

  it("user target when nothing defines schaltpult.agents starts a fresh object", () => {
    const { target, merged } = planAgentWrite({}, "first", { command: "c" }, log);
    assert.strictEqual(target, "user");
    assert.deepStrictEqual(merged, { first: { command: "c" } });
  });

  it("idempotency: writing the same agent definition twice yields structurally equal merged objects", () => {
    const inspection = { globalValue: { other: { command: "keep" } } };
    const a = planAgentWrite(inspection, "x", { command: "c", args: ["--acp"] }, log);
    const b = planAgentWrite({ globalValue: a.merged as never }, "x", { command: "c", args: ["--acp"] }, log);
    assert.deepStrictEqual(a.merged, b.merged);
  });

  it("rename: delete-old-key flag removes the old name in the same merged object (D-06)", () => {
    const inspection = { globalValue: { old: { command: "c" }, sibling: { command: "s" } } };
    const { merged } = planAgentWrite(inspection, "new", { command: "c" }, log, { deleteOldKey: "old" });
    assert.deepStrictEqual(merged, { sibling: { command: "s" }, new: { command: "c" } });
  });

  it("F15: rename writes in the scope that defines the old key, keeping its siblings, env and protocol", () => {
    const inspection = {
      workspaceValue: { bar: { command: "b" }, keep: { command: "k" } },
      globalValue: {
        foo: { command: "f", env: { TOKEN: "t" }, protocol: "v2" as const },
        userSibling: { command: "u" },
      },
    };
    const { target, merged } = planAgentWrite(inspection, "baz", { command: "f" }, log, { deleteOldKey: "foo" });
    assert.strictEqual(target, "user");
    assert.deepStrictEqual(merged, {
      userSibling: { command: "u" },
      baz: { command: "f", env: { TOKEN: "t" }, protocol: "v2" },
    });
  });

  it("F15: rename skips higher scopes that do not define the old key and uses the highest defining scope", () => {
    const inspection = {
      workspaceFolderValue: { folderSibling: { command: "fs" } },
      workspaceValue: { foo: { command: "workspace" }, wsSibling: { command: "ws" } },
      globalValue: { foo: { command: "user" } },
    };
    const { target, merged } = planAgentWrite(inspection, "renamed", { command: "workspace" }, log, { deleteOldKey: "foo" });
    assert.strictEqual(target, "workspace");
    assert.deepStrictEqual(merged, {
      wsSibling: { command: "ws" },
      renamed: { command: "workspace" },
    });
  });

  it("preserves the stored env across a form edit/override-save (CR-01, D-03)", () => {
    const inspection = { globalValue: { agent: { command: "c", env: { API_KEY: "k" } } } };
    const { merged } = planAgentWrite(inspection, "agent", { command: "c2" }, log);
    assert.deepStrictEqual(merged, { agent: { command: "c2", env: { API_KEY: "k" } } });
  });

  it("carries the stored env across a rename (CR-01)", () => {
    const inspection = { globalValue: { old: { command: "c", env: { TOKEN: "t" } } } };
    const { merged } = planAgentWrite(inspection, "new", { command: "c" }, log, { deleteOldKey: "old" });
    assert.deepStrictEqual(merged, { new: { command: "c", env: { TOKEN: "t" } } });
  });

  it("does not resurrect env the agent definition itself omits-and-overrides with an explicit env", () => {
    const inspection = { globalValue: { agent: { command: "c", env: { OLD: "1" } } } };
    const { merged } = planAgentWrite(inspection, "agent", { command: "c", env: { NEW: "2" } }, log);
    assert.deepStrictEqual(merged, { agent: { command: "c", env: { NEW: "2" } } });
  });

  it("editing a user-scope agent writes to the workspace with env and protocol from the defining scope", () => {
    const inspection = {
      workspaceValue: { bar: { command: "bar" } },
      globalValue: {
        foo: {
          command: "c",
          env: { API_KEY: "x" },
          protocol: "v2" as const,
        },
      },
    };
    const { target, merged } = planAgentWrite(inspection, "foo", { command: "c", args: ["--new"] }, log);
    assert.strictEqual(target, "workspace");
    assert.deepStrictEqual(merged, {
      bar: { command: "bar" },
      foo: {
        command: "c",
        args: ["--new"],
        env: { API_KEY: "x" },
        protocol: "v2",
      },
    });
  });
});

describe("planAgentRemoval (D-10)", () => {
  it("deletes exactly one key from the scope that defines it; siblings survive", () => {
    const inspection = {
      workspaceValue: { gone: { command: "g" }, stays: { command: "s" } },
    };
    const plan = planAgentRemoval(inspection, "gone", ["gone", "stays", "demo-agent"], log);
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.strictEqual(plan.target, "workspace");
      assert.deepStrictEqual(plan.merged, { stays: { command: "s" } });
    }
  });

  it("name not in catalog at all → refuse", () => {
    const plan = planAgentRemoval({}, "ghost", ["demo-agent"], log);
    assert.ok(!plan.ok);
    if (!plan.ok) assert.strictEqual(plan.refuse, "not-found");
  });
});

describe("planAgentRemoval defining-scope resolution (B10)", () => {
  const names = ["userAgent", "workspaceAgent", "demo-agent"];

  it("user-scope key plus an unrelated workspace map removes the user key", () => {
    const plan = planAgentRemoval(
      {
        globalValue: { userAgent: { command: "u" }, keepUser: { command: "k" } },
        workspaceValue: { workspaceAgent: { command: "w" } },
      },
      "userAgent",
      names,
      log,
    );
    assert.ok(plan.ok, "the user-defined key must be removable");
    if (plan.ok) {
      assert.strictEqual(plan.target, "user", "the key's owning scope is user");
      assert.deepStrictEqual(plan.merged, { keepUser: { command: "k" } });
    }
  });

  it("workspace-scope key plus an unrelated folder map removes the workspace key", () => {
    const plan = planAgentRemoval(
      {
        workspaceFolderValue: { workspaceAgent: { command: "f" } },
        workspaceValue: { userAgent: { command: "w" }, keepWs: { command: "k" } },
        globalValue: { keepUser: { command: "k" } },
      },
      "userAgent",
      names,
      log,
    );
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.strictEqual(plan.target, "workspace");
      assert.deepStrictEqual(plan.merged, { keepWs: { command: "k" } });
    }
  });

  it("same-key override chain: removing the folder override reports the revealed workspace definition", () => {
    const plan = planAgentRemoval(
      {
        workspaceFolderValue: { userAgent: { command: "f" }, folderOther: { command: "fo" } },
        workspaceValue: { userAgent: { command: "w" }, other: { command: "o" } },
        globalValue: { keep: { command: "k" } },
      },
      "userAgent",
      names,
      log,
    );
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.strictEqual(plan.target, "folder");
      assert.strictEqual((plan as { reveals?: string }).reveals, "workspace");
      assert.deepStrictEqual(plan.merged, { folderOther: { command: "fo" } });
    }
  });

  it("same-key override chain: removing the workspace override reports the revealed user definition", () => {
    const plan = planAgentRemoval(
      {
        workspaceValue: { userAgent: { command: "w" } },
        globalValue: { userAgent: { command: "u" }, keep: { command: "k" } },
      },
      "userAgent",
      names,
      log,
    );
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.strictEqual(plan.target, "workspace");
      assert.strictEqual((plan as { reveals?: string }).reveals, "user");
    }
  });

  it("no lower definition behind the removed key → no reveals field", () => {
    const plan = planAgentRemoval(
      { globalValue: { userAgent: { command: "u" } } },
      "userAgent",
      names,
      log,
    );
    assert.ok(plan.ok);
    if (plan.ok) assert.strictEqual("reveals" in plan, false);
  });
});

describe("agentConfig B08 (own-key writes for prototype-named agents)", () => {
  const agentDefinition = { command: "run" };

  it("planAgentWrite stores a __proto__-named agent as an own key, siblings preserved", () => {
    const inspection = { workspaceValue: { keep: { command: "k" } } };
    const { merged } = planAgentWrite(inspection, "__proto__", agentDefinition);
    assert.equal(Object.hasOwn(merged, "__proto__"), true, "own key, not a prototype mutation");
    assert.equal(Object.getPrototypeOf(merged), Object.prototype);
    assert.deepEqual(merged.keep, { command: "k" });
    const persisted = JSON.parse(JSON.stringify(merged)) as Record<string, unknown>;
    assert.equal(Object.hasOwn(persisted, "__proto__"), true, "survives settings serialization");
  });

  it("a constructor-named agent never inherits env from Object.prototype", () => {
    const { merged } = planAgentWrite({}, "constructor", agentDefinition);
    assert.equal(Object.hasOwn(merged, "constructor"), true);
    const written = (merged as unknown as Record<string, Record<string, unknown>>).constructor;
    assert.equal("env" in written, false, "no env inherited from Object.prototype");
  });

  it("planAgentRemoval deletes an own __proto__-defined agent and reveals lower scopes", () => {
    const protoScope = () => JSON.parse('{"__proto__": {"command": "run"}}');
    const inspection = { workspaceValue: protoScope(), globalValue: protoScope() };
    const own = (inspection.workspaceValue as object);
    assert.equal(Object.hasOwn(own, "__proto__"), true, "fixture: own key");
    const plan = planAgentRemoval(inspection, "__proto__", ["__proto__"]);
    assert.ok(plan.ok, "removable — defined in a settings scope");
    if (plan.ok) {
      assert.equal(plan.target, "workspace");
      assert.equal(Object.hasOwn(plan.merged, "__proto__"), false, "deleted from the merged write");
      assert.equal(plan.reveals, "user", "the user-scope definition is reported revealed");
    }
  });
});

// --- R05 (06.2-31): pure literal-vector validation + repository integration ---

import {
  validateLiteralAgentForm,
  agentDefinitionToManagementForm,
  rawJsonToManagementForm,
} from "../src/discovery/agentConfig.js";
import {
  AgentConfigurationRepository,
  type AgentConfigurationHost,
} from "../src/host/agentConfigurationRepository.js";

describe("validateLiteralAgentForm (R05)", () => {
  const base = { name: "myAgent", displayName: "", command: "my-agent", args: ["--acp"] };

  it("zero argv and one empty-string argument are both valid and distinct", () => {
    assert.deepStrictEqual(validateLiteralAgentForm({ ...base, args: [] }), { ok: true });
    assert.deepStrictEqual(validateLiteralAgentForm({ ...base, args: [""] }), { ok: true });
  });

  it("quotes, newlines, backslashes and Unicode are data — always valid", () => {
    assert.deepStrictEqual(
      validateLiteralAgentForm({
        ...base,
        args: ['a "b" c', "line\nbreak", "tab\there", "C:\\path\\%", "héllo → 😀", "%VAR%", "  padded  "],
      }),
      { ok: true },
    );
  });

  it("malformed values are rejected with field errors, never coerced to an empty argv", () => {
    for (const bad of [
      { ...base, name: "" },
      { ...base, name: "a.b" },
      { ...base, name: " pad" },
      { ...base, command: "   " },
      { ...base, args: "--acp" },
      { ...base, args: ["ok", 42] },
      { ...base, args: null },
    ] as unknown as Parameters<typeof validateLiteralAgentForm>[0][]) {
      const r = validateLiteralAgentForm(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
    }
    const malformed = validateLiteralAgentForm({ ...base, args: 5 } as unknown as Parameters<typeof validateLiteralAgentForm>[0]);
    assert.ok(!malformed.ok && malformed.errors.args, "non-array args is an args field error");
  });

  it("accepts the three protocol values and rejects an unknown one", () => {
    for (const protocol of ["v1", "v2", "auto"] as const) {
      assert.deepStrictEqual(validateLiteralAgentForm({ ...base, protocol }), { ok: true });
    }
    const invalid = validateLiteralAgentForm({ ...base, protocol: "v3" } as unknown as Parameters<typeof validateLiteralAgentForm>[0]);
    assert.ok(!invalid.ok && invalid.errors.protocol);
  });
});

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

// --- R05 (06.2-20): configured write → spawn adapter trace ----------------------
// The editor contract is only proven when the vector that survives the
// settings write is the vector the OS receives: not serializer
// self-comparison, but a real spawnAgent argv-echo roundtrip.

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

/** Deterministic generated vector — no package, fixed seed, reproducible. */
function generatedVector(seed: number, count: number): string[] {
  const pieces = ['a "b" c', "sp ace", "tab\ttab", "l1\nl2", "back\\slash", "ünïcode→", "%VAR%", "--flag", "-x", ""];
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) % 2147483648);
  return Array.from({ length: count }, () => pieces[next() % pieces.length]);
}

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

  it("deterministic generated vectors round-trip the full pipeline reproducibly", async () => {
    for (const seed of [1, 42, 20261004]) {
      const vector = generatedVector(seed, 25);
      const agentDefinition = await writeAndExtract(vector);
      assert.deepEqual(await spawnEcho(agentDefinition), vector, `seed ${seed}`);
    }
  });

  it("zero argv and [\"\"] spawn distinctly through the same trace", async () => {
    assert.deepEqual(await spawnEcho(await writeAndExtract([])), []);
    assert.deepEqual(await spawnEcho(await writeAndExtract([""])), [""]);
  });
});

// 42-03: the management DTO extends the literal form with explicit env; the
// structured form's projection refuses anything it cannot represent losslessly.
describe("management form env (42-03)", () => {
  const base = { name: "myAgent", displayName: "", command: "my-agent", args: [""] };

  it("validates env key/value rows as literal data", () => {
    assert.deepStrictEqual(validateLiteralAgentForm({ ...base, env: { TOKEN: "a b", PATH: "" } }), { ok: true });
    const bad = validateLiteralAgentForm({ ...base, env: { TOKEN: 1 } as unknown as Record<string, string> });
    assert.ok(!bad.ok && bad.errors.env);
    const emptyKey = validateLiteralAgentForm({ ...base, env: { "": "value" } });
    assert.ok(!emptyKey.ok && emptyKey.errors.env);
  });

  it("projects command/args/env exactly and keeps an empty argument distinct", () => {
    const r = agentDefinitionToManagementForm({ command: "demo-agent", args: ["", "--x"], env: { A: "1" }, displayName: "Demo Agent" });
    assert.ok(r.ok);
    if (r.ok) {
      assert.deepStrictEqual(r.values.args, ["", "--x"]);
      assert.deepStrictEqual(r.values.env, { A: "1" });
      assert.equal(r.values.displayName, "Demo Agent");
    }
    const none = agentDefinitionToManagementForm({ command: "demo-agent" });
    assert.ok(none.ok);
    if (none.ok) {
      assert.deepStrictEqual(none.values.args, []);
      assert.deepStrictEqual(none.values.env, {});
    }
  });

  it("refuses an irrepresentable agent definition instead of silently dropping fields", () => {
    for (const bad of [
      { command: "demo-agent", args: [1] },
      { command: "demo-agent", env: { A: 1 } },
      { command: "demo-agent", displayName: 1 },
      { args: [] },
    ]) {
      const r = agentDefinitionToManagementForm(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
    }
  });

  it("projects the stored protocol and defaults a missing one to v1", () => {
    const v2 = agentDefinitionToManagementForm({ command: "demo-agent", protocol: "v2" });
    assert.ok(v2.ok);
    if (v2.ok) assert.equal(v2.values.protocol, "v2");
    const missing = agentDefinitionToManagementForm({ command: "demo-agent" });
    assert.ok(missing.ok);
    if (missing.ok) assert.equal(missing.values.protocol, "v1");
  });
});

describe("raw JSON editor projection", () => {
  const fallback = { fallbackName: "typed" };

  it("projects a well-typed object, copying argv/env including an own __proto__ key", () => {
    const r = rawJsonToManagementForm(JSON.parse('{"name":"a","command":"/bin/a","args":["--x",""],"env":{"__proto__":"kept"},"protocol":"v2","extra":1}'), fallback);
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.values.name, "a");
      assert.equal(r.values.command, "/bin/a");
      assert.deepStrictEqual(r.values.args, ["--x", ""]);
      assert.deepStrictEqual(Object.entries(r.values.env), [["__proto__", "kept"]]);
      assert.equal(Object.prototype.hasOwnProperty.call(r.values.env, "__proto__"), true);
      assert.equal(r.values.protocol, "v2");
    }
  });

  it("absent known keys take the form defaults; an absent name takes the fallback", () => {
    assert.deepStrictEqual(rawJsonToManagementForm({ name: "a", command: "/bin/a" }, fallback), {
      ok: true,
      values: { name: "a", displayName: "", command: "/bin/a", args: [], env: {}, protocol: "v1", hiddenOptions: [] },
    });
    const unnamed = rawJsonToManagementForm({ command: "/bin/a" }, fallback);
    assert.ok(unnamed.ok);
    if (unnamed.ok) assert.equal(unnamed.values.name, "typed");
  });

  it("refuses a wrong-typed known value instead of defaulting it", () => {
    for (const [raw, error] of [
      [{ name: "a", command: "/bin/a", args: "--verbose" }, "Arguments must be an array of strings"],
      [{ name: "a", command: "/bin/a", args: null }, "Arguments must be an array of strings"],
      [{ name: "a", command: "/bin/a", env: "TOKEN=1" }, "Environment must be a key/value map"],
      [{ name: "a", command: "/bin/a", env: null }, "Environment must be a key/value map"],
      [{ name: "a", command: "/bin/a", displayName: 1 }, "Display name must be a string"],
      [{ name: "a", command: null }, "Command must be a string"],
      [{ name: ["a"], command: "/bin/a" }, "Name must be a string"],
      [{ name: "a", command: "/bin/a", protocol: "v3" }, 'Protocol must be "v1", "v2" or "auto"'],
      [{ name: "a", command: "/bin/a", protocol: null }, 'Protocol must be "v1", "v2" or "auto"'],
      [[], "raw JSON must be an object"],
      [null, "raw JSON must be an object"],
      ["text", "raw JSON must be an object"],
    ] as const) {
      assert.deepStrictEqual(rawJsonToManagementForm(raw, fallback), { ok: false, error }, JSON.stringify(raw));
    }
  });

  it("leaves the element rules to validateLiteralAgentForm, which then refuses", () => {
    for (const raw of [{ name: "a", command: "/bin/a", args: [1] }, { name: "a", command: "/bin/a", env: { A: 1 } }]) {
      const r = rawJsonToManagementForm(raw, fallback);
      assert.ok(r.ok, JSON.stringify(raw));
      if (r.ok) assert.equal(validateLiteralAgentForm(r.values).ok, false, JSON.stringify(raw));
    }
  });

  it("pins the name of the definition being edited; a new one takes it from the text", () => {
    const editing = { fallbackName: "a", pinnedName: "a" };
    assert.deepStrictEqual(rawJsonToManagementForm({ name: "b", command: "/bin/a" }, editing), { ok: false, error: 'Name cannot change while editing "a"' });
    for (const raw of [{ name: "a", command: "/bin/a" }, { command: "/bin/a" }]) {
      const r = rawJsonToManagementForm(raw, editing);
      assert.ok(r.ok);
      if (r.ok) assert.equal(r.values.name, "a");
    }
    const fresh = rawJsonToManagementForm({ name: "b", command: "/bin/a" }, fallback);
    assert.ok(fresh.ok);
    if (fresh.ok) assert.equal(fresh.values.name, "b");
  });
});
