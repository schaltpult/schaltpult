// 42-01: durable configuration persistence. Every state root and config path
// is a temp directory — never the developer's home. Task 1 covers the
// project-override store; Task 2 extends this file with the raw-preserving
// global writer and per-entry compare-and-commit.

import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { createAgentDefinitionFile } from "../src/server/config.js";
import { agentDefinitionEntryRevision } from "../src/discovery/catalog.js";
import { configurationSnapshotRevision, toConfigurationSnapshot } from "../src/server/projectEvents.js";
import { settingsEntryRevision } from "../src/server/settings.js";
import { noopLog } from "../src/util/log.js";
import { createRecordingLog } from "./support/recordingLog.js";

const sampleAgentDefinition = { command: "/usr/bin/agent", args: ["--a", ""], env: { K: "V" }, displayName: "Smoke" };

describe("project configuration store", () => {
  it("saves a project override durably as a versioned record with a reserved settings section", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const saved = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: null });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.equal(saved.scope, "project");
    const file = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8")) as {
      version: number;
      records: { projectId: string; agentDefinitions: Record<string, unknown>; settings: Record<string, unknown> }[];
    };
    assert.equal(file.version, 2);
    assert.deepEqual(file.records, [{ projectId: "p1", agentDefinitions: { smoke: sampleAgentDefinition }, settings: {} }]);
    assert.deepEqual(store.agentDefinitionsFor("p1").smoke, sampleAgentDefinition);
  });

  it("the same save submitted twice with the current revision is idempotent", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const first = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: null });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const second = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: first.entryRevision });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.entryRevision, first.entryRevision);
    const raw = await readFile(join(stateDir, "configuration.json"), "utf8");
    assert.deepEqual(JSON.parse(raw).records[0].agentDefinitions.smoke, sampleAgentDefinition);
  });

  it("settings survive an agent definition write byte-for-byte", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const first = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: null });
    assert.equal(first.ok, true);
    const raw = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8"));
    raw.records[0].settings = { future: { policy: ["a", 1] } };
    await writeFile(join(stateDir, "configuration.json"), JSON.stringify(raw), "utf8");
    const reopened = createConfigurationStore({ stateDir, log: noopLog });
    const second = await reopened.saveAgentDefinition({ projectId: "p1", name: "other", agentDefinition: { command: "/bin/other" }, expectedRevision: null });
    assert.equal(second.ok, true);
    const after = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8"));
    assert.deepEqual(after.records[0].settings, { future: { policy: ["a", 1] } });
    assert.equal(agentDefinitionEntryRevision("smoke", sampleAgentDefinition), agentDefinitionEntryRevision("smoke", sampleAgentDefinition));
  });
});

describe("raw-preserving global writer", () => {
  it("re-reads the file inside the mutation FIFO so a hand edit survives a UI save", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    await writeFile(path, JSON.stringify({ first: { command: "/bin/first" } }, null, 2), "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    await file.load();
    // A user edits the file while the server is running.
    await writeFile(path, JSON.stringify({ first: { command: "/bin/first" }, hand: { command: "/bin/hand" } }, null, 2), "utf8");
    const saved = await file.saveAgentDefinition({ name: "ui", agentDefinition: { command: "/bin/ui" }, expectedRevision: null });
    assert.equal(saved.ok, true);
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(parsed).sort(), ["first", "hand", "ui"]);
    assert.deepEqual(parsed.hand, { command: "/bin/hand" });
  });

  it("a later load/diagnostics read never reverts the committed view", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    await writeFile(path, JSON.stringify({ first: { command: "/bin/first" } }, null, 2), "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    await file.load();
    await file.saveAgentDefinition({ name: "first", agentDefinition: { command: "/bin/updated" }, expectedRevision: agentDefinitionEntryRevision("first", { command: "/bin/first" }) });
    await file.load();
    assert.deepEqual(file.current().first, { command: "/bin/updated" });
  });

  it("an edit preserves a hand-edited invalid sibling verbatim and never materializes demo-agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    await writeFile(path, JSON.stringify({ good: { command: "/bin/good" }, broken: { args: [1] } }, null, 2), "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const saved = await file.saveAgentDefinition({ name: "good", agentDefinition: { command: "/bin/better", args: [] }, expectedRevision: agentDefinitionEntryRevision("good", { command: "/bin/good" }) });
    assert.equal(saved.ok, true);
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(parsed.broken, { args: [1] });
    assert.deepEqual(Object.keys(parsed).sort(), ["broken", "good"]);
    assert.equal("demo-agent" in parsed, false);
    assert.deepEqual(parsed.good, { command: "/bin/better", args: [] });
  });

  it("first save into a missing file writes only the user entry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const saved = await file.saveAgentDefinition({ name: "mine", agentDefinition: { command: "/bin/mine" }, expectedRevision: null });
    assert.equal(saved.ok, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { mine: { command: "/bin/mine" } });
  });

  it("round-trips an own __proto__ env key through the durable writer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    const env = JSON.parse('{"__proto__":"kept"}') as Record<string, string>;
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const saved = await file.saveAgentDefinition({ name: "mine", agentDefinition: { command: "/bin/mine", env }, expectedRevision: null });
    assert.equal(saved.ok, true);
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, { env?: Record<string, string> }>;
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.mine.env, "__proto__"), true);
    assert.equal(parsed.mine.env!.__proto__, "kept");
    assert.equal(Object.keys(parsed.mine.env!).includes("__proto__"), true);
  });

  it("a stale expectedRevision writes nothing and returns the current entry with scope and revision", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    const original = `${JSON.stringify({ smoke: { command: "/bin/smoke" } }, null, 2)}\n`;
    await writeFile(path, original, "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const rejected = await file.saveAgentDefinition({ name: "smoke", agentDefinition: { command: "/bin/other" }, expectedRevision: "not-the-current-revision" });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "stale");
    assert.equal(rejected.scope, "global");
    assert.deepEqual(rejected.current, { command: "/bin/smoke" });
    assert.equal(rejected.entryRevision, agentDefinitionEntryRevision("smoke", { command: "/bin/smoke" }));
    assert.equal(typeof rejected.revision, "string");
    assert.equal(await readFile(path, "utf8"), original);
  });

  it("expectedRevision null on an existing entry refuses and writes nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    const original = `${JSON.stringify({ smoke: { command: "/bin/smoke" } }, null, 2)}\n`;
    await writeFile(path, original, "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const rejected = await file.saveAgentDefinition({ name: "smoke", agentDefinition: { command: "/bin/other" }, expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.ok(rejected.reason === "stale" || rejected.reason === "not-found");
    assert.equal(await readFile(path, "utf8"), original);
  });

  it("two concurrent saves to different entries both land (FIFO, no lost update)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const [a, b] = await Promise.all([
      file.saveAgentDefinition({ name: "a", agentDefinition: { command: "/bin/a" }, expectedRevision: null }),
      file.saveAgentDefinition({ name: "b", agentDefinition: { command: "/bin/b" }, expectedRevision: null }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(parsed).sort(), ["a", "b"]);
  });

  it("a stale remove refuses and deletes nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    const original = `${JSON.stringify({ smoke: { command: "/bin/smoke" } }, null, 2)}\n`;
    await writeFile(path, original, "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const rejected = await file.removeAgentDefinition({ name: "smoke", expectedRevision: "wrong" });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "stale");
    assert.equal(await readFile(path, "utf8"), original);
    const absent = await file.removeAgentDefinition({ name: "absent", expectedRevision: null });
    assert.equal(absent.ok, false);
    if (!absent.ok) assert.equal(absent.reason, "not-found");
  });

  it("a corrupt global file is an explicit error state: writes refuse and the file is untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-config-home-"));
    const path = join(dir, "agents.json");
    await writeFile(path, "{ not json", "utf8");
    const file = createAgentDefinitionFile({ path, log: noopLog });
    const rejected = await file.saveAgentDefinition({ name: "smoke", agentDefinition: { command: "/bin/smoke" }, expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "config-error");
    assert.equal(await readFile(path, "utf8"), "{ not json");
  });
});

describe("project configuration compare-and-commit", () => {
  it("re-reads configuration.json inside the FIFO so a hand-edited agent definition survives a UI save", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.saveAgentDefinition({ projectId: "p1", name: "first", agentDefinition: { command: "/bin/first" }, expectedRevision: null });
    await store.load();
    const path = join(stateDir, "configuration.json");
    const raw = JSON.parse(await readFile(path, "utf8")) as { records: Array<{ projectId: string; agentDefinitions: Record<string, unknown>; settings: Record<string, unknown> }> };
    raw.records[0].agentDefinitions.hand = { command: "/bin/hand" };
    await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
    const saved = await store.saveAgentDefinition({ projectId: "p1", name: "ui", agentDefinition: { command: "/bin/ui" }, expectedRevision: null });
    assert.equal(saved.ok, true);
    const after = JSON.parse(await readFile(path, "utf8")) as { records: Array<{ agentDefinitions: Record<string, unknown> }> };
    assert.deepEqual(Object.keys(after.records[0].agentDefinitions).sort(), ["first", "hand", "ui"]);
    assert.deepEqual(after.records[0].agentDefinitions.hand, { command: "/bin/hand" });
  });

  it("a later load never reverts the committed project view", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.saveAgentDefinition({ projectId: "p1", name: "first", agentDefinition: { command: "/bin/first" }, expectedRevision: null });
    await store.load();
    assert.deepEqual(store.agentDefinitionsFor("p1").first, { command: "/bin/first" });
  });

  it("a stale project save writes nothing and returns the current entry with scope, entryRevision and document revision", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const first = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: null });
    assert.equal(first.ok, true);
    const raw = await readFile(join(stateDir, "configuration.json"), "utf8");
    const rejected = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: { command: "/bin/other" }, expectedRevision: "stale" });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "stale");
    assert.equal(rejected.scope, "project");
    assert.deepEqual(rejected.current, sampleAgentDefinition);
    assert.equal(rejected.entryRevision, agentDefinitionEntryRevision("smoke", sampleAgentDefinition));
    assert.equal(typeof rejected.revision, "string");
    assert.equal(await readFile(join(stateDir, "configuration.json"), "utf8"), raw);
  });

  it("two concurrent project saves to different entries both land", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const [a, b] = await Promise.all([
      store.saveAgentDefinition({ projectId: "p1", name: "a", agentDefinition: { command: "/bin/a" }, expectedRevision: null }),
      store.saveAgentDefinition({ projectId: "p1", name: "b", agentDefinition: { command: "/bin/b" }, expectedRevision: null }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    const file = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8"));
    assert.deepEqual(Object.keys(file.records[0].agentDefinitions).sort(), ["a", "b"]);
  });

  it("a stale or absent project remove refuses and preserves every other entry", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.saveAgentDefinition({ projectId: "p1", name: "a", agentDefinition: { command: "/bin/a" }, expectedRevision: null });
    const b = await store.saveAgentDefinition({ projectId: "p1", name: "b", agentDefinition: { command: "/bin/b" }, expectedRevision: null });
    assert.equal(b.ok, true);
    const before = await readFile(join(stateDir, "configuration.json"), "utf8");
    const stale = await store.removeAgentDefinition({ projectId: "p1", name: "a", expectedRevision: "wrong" });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "stale");
    const absent = await store.removeAgentDefinition({ projectId: "p1", name: "absent", expectedRevision: null });
    assert.equal(absent.ok, false);
    if (!absent.ok) assert.equal(absent.reason, "not-found");
    assert.equal(await readFile(join(stateDir, "configuration.json"), "utf8"), before);
  });

  it("a future configuration version is an explicit error state: writes refuse and the file is untouched", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    await writeFile(path, JSON.stringify({ version: 3, records: [] }), "utf8");
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const rejected = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: { command: "/bin/smoke" }, expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "config-error");
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { version: 3, records: [] });
  });

  it("refuses an agent definition save against a raw project record without appending a duplicate", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    const raw = { version: 1, records: [{ projectId: "p1", recipes: { broken: { args: [1] } }, settings: {} }] };
    await writeFile(path, JSON.stringify(raw, null, 2), "utf8");
    const before = await readFile(path, "utf8");
    const recorded = createRecordingLog();
    const store = createConfigurationStore({ stateDir, log: recorded.log });
    const rejected = await store.saveAgentDefinition({
      projectId: "p1",
      name: "added",
      agentDefinition: { command: "/bin/added" },
      expectedRevision: null,
    });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "config-error");
    assert.match(rejected.diagnostic ?? "", /project p1 configuration record is invalid/);
    assert.equal(await readFile(path, "utf8"), before, "the invalid record is preserved with no duplicate appended");
    assert.ok(recorded.lines().some(line => /refused agent definition write — project p1 record is invalid/.test(line)));
  });

  it("reads a v1 recipes file and rewrites it as v2 agentDefinitions", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    await writeFile(path, JSON.stringify({
      version: 1,
      records: [{ projectId: "p1", recipes: { kept: { command: "/bin/kept" } }, settings: {} }],
    }), "utf8");
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.load();
    assert.deepEqual(store.agentDefinitionsFor("p1").kept, { command: "/bin/kept" });
    const saved = await store.saveAgentDefinition({ projectId: "p1", name: "added", agentDefinition: { command: "/bin/added" }, expectedRevision: null });
    assert.equal(saved.ok, true);
    const file = JSON.parse(await readFile(path, "utf8"));
    assert.equal(file.version, 2);
    assert.deepEqual(file.records[0], {
      projectId: "p1",
      agentDefinitions: { kept: { command: "/bin/kept" }, added: { command: "/bin/added" } },
      settings: {},
    });
    assert.equal("recipes" in file.records[0], false);
  });

  it("round-trips a v2 agentDefinitions file", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    await writeFile(path, JSON.stringify({
      version: 2,
      records: [{ projectId: "p1", agentDefinitions: { kept: { command: "/bin/kept" } }, settings: {} }],
    }), "utf8");
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const saved = await store.saveAgentDefinition({ projectId: "p1", name: "added", agentDefinition: { command: "/bin/added" }, expectedRevision: null });
    assert.equal(saved.ok, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
      version: 2,
      records: [{ projectId: "p1", agentDefinitions: { kept: { command: "/bin/kept" }, added: { command: "/bin/added" } }, settings: {} }],
    });
  });

  it("lets v2 agentDefinitions win over a legacy recipes key in one record", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    await writeFile(path, JSON.stringify({
      version: 2,
      records: [{
        projectId: "p1",
        recipes: { legacy: { command: "/bin/legacy" } },
        agentDefinitions: { current: { command: "/bin/current" } },
        settings: {},
      }],
    }), "utf8");
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.load();
    assert.deepEqual({ ...store.agentDefinitionsFor("p1") }, { current: { command: "/bin/current" } });
    const saved = await store.saveAgentDefinition({ projectId: "p1", name: "added", agentDefinition: { command: "/bin/added" }, expectedRevision: null });
    assert.equal(saved.ok, true);
    const record = JSON.parse(await readFile(path, "utf8")).records[0];
    assert.deepEqual(record.agentDefinitions, {
      current: { command: "/bin/current" },
      added: { command: "/bin/added" },
    });
    assert.equal("recipes" in record, false);
  });
});

describe("configuration broadcast projection", () => {
  it("serializes env out of every entry and layer while keeping args literal", () => {
    const [entry] = toConfigurationSnapshot([{
      name: "agent",
      scope: "project",
      agentDefinition: { command: "/bin/agent", args: ["", "--x"], env: { TOKEN: "secret" }, displayName: "Agent" },
      entryRevision: "revision",
      layers: {
        global: { agentDefinition: { command: "/bin/global", env: { OTHER: "secret" } }, revision: "g" },
        project: { agentDefinition: { command: "/bin/agent", env: { TOKEN: "secret" } }, revision: "p" },
      },
    }]);
    assert.deepEqual(entry.agentDefinition, { command: "/bin/agent", args: ["", "--x"], displayName: "Agent" });
    assert.equal(entry.layers.project?.agentDefinition.env, undefined);
    assert.equal(entry.layers.global?.agentDefinition.env, undefined);
    assert.equal(JSON.stringify(entry).includes("secret"), false);
  });

  it("derives one stable snapshot revision from the projected facts", () => {
    const entries = [{
      name: "agent",
      scope: "global" as const,
      agentDefinition: { command: "/bin/agent", env: { A: "1" } },
      entryRevision: "revision",
      layers: { global: { agentDefinition: { command: "/bin/agent", env: { A: "1" } }, revision: "g" } },
    }];
    assert.equal(configurationSnapshotRevision(entries), configurationSnapshotRevision(entries));
    assert.notEqual(
      configurationSnapshotRevision(entries),
      configurationSnapshotRevision([{ ...entries[0], agentDefinition: { command: "/bin/other", env: { A: "1" } } }]),
    );
  });

  it("keeps protocol and other non-secret fields in the projection and its revision", () => {
    const [entry] = toConfigurationSnapshot([{
      name: "agent",
      scope: "project",
      agentDefinition: { command: "/bin/agent", env: { TOKEN: "secret" }, protocol: "v2" },
      entryRevision: "revision",
      layers: {
        global: { agentDefinition: { command: "/bin/agent", env: { OTHER: "secret" }, protocol: "auto" }, revision: "g" },
        project: { agentDefinition: { command: "/bin/agent", env: { TOKEN: "secret" }, protocol: "v2" }, revision: "p" },
      },
    }]);
    assert.equal(entry.agentDefinition.protocol, "v2");
    assert.equal(entry.layers.project?.agentDefinition.protocol, "v2");
    assert.equal(entry.layers.global?.agentDefinition.protocol, "auto");
    assert.equal(JSON.stringify(entry).includes("secret"), false);
    const entries = [{
      name: "agent",
      scope: "global" as const,
      agentDefinition: { command: "/bin/agent", env: { A: "1" }, protocol: "v1" as const },
      entryRevision: "revision",
      layers: { global: { agentDefinition: { command: "/bin/agent", env: { A: "1" }, protocol: "v1" as const }, revision: "g" } },
    }];
    assert.notEqual(
      configurationSnapshotRevision(entries),
      configurationSnapshotRevision([{ ...entries[0], agentDefinition: { ...entries[0].agentDefinition, protocol: "v2" } }]),
    );
  });
});

describe("project settings overrides", () => {
  it("creates a project record with an empty agent definitions map and per-key content revisions", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const saved = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.equal(saved.created, true);
    assert.equal(saved.entryRevision, settingsEntryRevision("autoApprovePermissions", "allowAll"));
    const file = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8"));
    assert.deepEqual(file.records, [{ projectId: "p1", agentDefinitions: {}, settings: { autoApprovePermissions: "allowAll" } }]);
    assert.deepEqual(store.settingsFor("p1"), { autoApprovePermissions: "allowAll" });
  });

  it("updates and removes one key without touching sibling agent definitions", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: null });
    const created = await store.saveSetting({ projectId: "p1", key: "inactivityWarningSeconds", value: 0, expectedRevision: null });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const updated = await store.saveSetting({ projectId: "p1", key: "inactivityWarningSeconds", value: 120, expectedRevision: created.entryRevision });
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    const removed = await store.removeSetting({ projectId: "p1", key: "inactivityWarningSeconds", expectedRevision: updated.entryRevision });
    assert.equal(removed.ok, true);
    const file = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8"));
    assert.deepEqual(file.records[0].settings, {});
    assert.deepEqual(file.records[0].agentDefinitions.smoke, sampleAgentDefinition);
  });

  it("a stale settings write changes nothing and returns the current value and revision", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    const before = await readFile(join(stateDir, "configuration.json"), "utf8");
    const rejected = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "allowAll", expectedRevision: "wrong" });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "stale");
    assert.equal(rejected.current, "ask");
    assert.equal(rejected.entryRevision, settingsEntryRevision("autoApprovePermissions", "ask"));
    assert.equal(typeof rejected.revision, "string");
    assert.equal(await readFile(join(stateDir, "configuration.json"), "utf8"), before);
    const absent = await store.removeSetting({ projectId: "p1", key: "inactivityWarningSeconds", expectedRevision: null });
    assert.equal(absent.ok, false);
    if (!absent.ok) assert.equal(absent.reason, "not-found");
  });

  it("refuses a settings mutation against a raw project record and preserves it", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    const raw = { version: 1, records: [{ projectId: "p1", recipes: { broken: { args: [1] } }, settings: { future: true } }] };
    await writeFile(path, JSON.stringify(raw, null, 2), "utf8");
    const before = await readFile(path, "utf8");
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const rejected = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "config-error");
    assert.equal(await readFile(path, "utf8"), before);
  });

  it("preserves a non-object settings section verbatim instead of dropping it", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const path = join(stateDir, "configuration.json");
    const raw = { version: 1, records: [{ projectId: "p1", recipes: {}, settings: ["not", "an", "object"] }] };
    await writeFile(path, JSON.stringify(raw, null, 2), "utf8");
    const before = await readFile(path, "utf8");
    const store = createConfigurationStore({ stateDir, log: noopLog });
    assert.deepEqual(store.settingsFor("p1"), {});
    const rejected = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.reason, "config-error");
    assert.equal(await readFile(path, "utf8"), before);
  });

  it("rejects an invalid settings value before persistence", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const rejected = await store.saveSetting({ projectId: "p1", key: "inactivityWarningSeconds", value: -1, expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "invalid");
    await assert.rejects(readFile(join(stateDir, "configuration.json"), "utf8"), { code: "ENOENT" });
  });

  it("an agent definition save after a settings save on the same project still succeeds (F6)", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-state-"));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    const setting = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(setting.ok, true);
    const agentDefinition = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: sampleAgentDefinition, expectedRevision: null });
    assert.equal(agentDefinition.ok, true);
    if (!agentDefinition.ok) return;
    assert.equal(agentDefinition.entryRevision, agentDefinitionEntryRevision("smoke", sampleAgentDefinition));
    const file = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8"));
    assert.deepEqual(file.records[0].settings, { autoApprovePermissions: "allowAll" });
    assert.deepEqual(file.records[0].agentDefinitions.smoke, sampleAgentDefinition);
  });
});

describe("rewrites keep unrecognised keys", () => {
  it("keeps unknown global agent definition keys on both the edited and the untouched entries", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "acp-keys-")), "agents.json");
    await writeFile(path, JSON.stringify({
      kept: { command: "a", description: "mine" },
      edited: { command: "b", cwd: "/x", displayName: "Old" },
    }));
    const file = createAgentDefinitionFile({ path, log: noopLog });
    await file.load();
    const result = await file.saveAgentDefinition({
      name: "edited",
      agentDefinition: { command: "c" },
      expectedRevision: agentDefinitionEntryRevision("edited", { command: "b", displayName: "Old" }),
    });
    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
      kept: { command: "a", description: "mine" },
      edited: { command: "c", cwd: "/x" },
    });
  });

  it("keeps unknown project record and agent definition keys across an agent definition save", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-keys-"));
    const path = join(stateDir, "configuration.json");
    await writeFile(path, JSON.stringify({
      version: 1,
      records: [{ projectId: "p", note: "mine", recipes: { kept: { command: "a", cwd: "/x" } }, settings: {} }],
    }));
    const store = createConfigurationStore({ stateDir, log: noopLog });
    await store.load();
    const result = await store.saveAgentDefinition({ projectId: "p", name: "added", agentDefinition: { command: "b" }, expectedRevision: null });
    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).records[0], {
      projectId: "p",
      note: "mine",
      agentDefinitions: { kept: { command: "a", cwd: "/x" }, added: { command: "b" } },
      settings: {},
    });
  });
});
