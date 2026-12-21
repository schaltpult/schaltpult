// V4 P: the `protocol` setting is validated at every definition boundary and
// survives paths that cannot express it (edit forms, store saves).

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCatalog, agentDefinitionEntryRevision } from "../src/discovery/catalog.js";
import {
  agentDefinitionToManagementForm,
  literalFormToAgentDefinition,
  planAgentWrite,
} from "../src/discovery/agentConfig.js";
import { validateAgentDefinitionEntry } from "../src/server/agentDefinitionStoreSupport.js";
import { createAgentDefinitionFile } from "../src/server/config.js";
import { protocolOf } from "../src/protocol/peer.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

describe("agent protocol setting (V4)", () => {
  it("catalog keeps a valid protocol and skips an invalid one with a diagnostic", () => {
    const logs: string[] = [];
    const entries = getCatalog({
      agents: {
        v2: { command: "agent", protocol: "v2" },
        auto: { command: "agent", protocol: "auto" },
        broken: { command: "agent", protocol: "v3" },
      },
    }, collectLog((line) => logs.push(line)));
    assert.deepEqual(
      entries.map((entry) => [entry.name, entry.agentDefinition.protocol]),
      [["auto", "auto"], ["v2", "v2"]],
    );
    assert.ok(logs.some((line) => line.includes('protocol must be "v1", "v2" or "auto"')));
  });

  it("store validation accepts the enum and rejects anything else", () => {
    for (const protocol of ["v1", "v2", "auto"]) {
      const result = validateAgentDefinitionEntry("a", { command: "a", protocol });
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.agentDefinition.protocol, protocol);
    }
    const invalid = validateAgentDefinitionEntry("a", { command: "a", protocol: "v9" });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.match(invalid.diagnostic, /protocol must be/);
  });

  it("the revision changes when the protocol changes", () => {
    const v1 = agentDefinitionEntryRevision("a", { command: "a" });
    const v2 = agentDefinitionEntryRevision("a", { command: "a", protocol: "v2" });
    assert.notEqual(v1, v2);
  });

  it("a form save keeps the stored protocol", () => {
    const inspection = { globalValue: { a: { command: "a", protocol: "v2" as const } } };
    const { merged } = planAgentWrite(inspection, "a", { command: "a", args: ["--new"] });
    assert.equal(merged.a!.protocol, "v2");
    assert.deepEqual(merged.a!.args, ["--new"]);
    const explicit = planAgentWrite(inspection, "a", { command: "a", protocol: "v1" });
    assert.equal(explicit.merged.a!.protocol, "v1");
  });

  it("the VS Code literal form writes the chosen protocol, including switching back to v1", () => {
    const form = { name: "a", displayName: "", command: "a", args: [] as string[] };
    assert.deepEqual(literalFormToAgentDefinition({ ...form, protocol: "v2" }), { command: "a", protocol: "v2" });
    assert.deepEqual(literalFormToAgentDefinition({ ...form, protocol: "auto", args: ["--acp"], displayName: "A" }), {
      command: "a", args: ["--acp"], displayName: "A", protocol: "auto",
    });
    assert.equal("protocol" in literalFormToAgentDefinition(form), false, "a form without a choice stays silent");
    const inspection = { globalValue: { a: { command: "a", protocol: "v2" as const } } };
    const back = planAgentWrite(inspection, "a", literalFormToAgentDefinition({ ...form, protocol: "v1" }));
    assert.equal(back.merged.a!.protocol, "v1", "an explicit v1 replaces the stored v2");
    const untouched = planAgentWrite(inspection, "a", literalFormToAgentDefinition(form));
    assert.equal(untouched.merged.a!.protocol, "v2", "an older form keeps the stored protocol");
  });

  it("management/literal form projections accept a valid protocol and refuse an invalid one", () => {
    const management = agentDefinitionToManagementForm({ command: "a", protocol: "auto" });
    assert.equal(management.ok, true);
    if (management.ok) assert.equal(management.values.protocol, "auto");
    const missing = agentDefinitionToManagementForm({ command: "a" });
    assert.equal(missing.ok, true);
    if (missing.ok) assert.equal(missing.values.protocol, "v1");
    const invalidManagement = agentDefinitionToManagementForm({ command: "a", protocol: 3 });
    assert.equal(invalidManagement.ok, false);
  });

  it("a store save without a protocol keeps the stored value (flat agents.json)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-protocol-"));
    try {
      const path = join(dir, "agents.json");
      const store = createAgentDefinitionFile({ path, log: noopLog });
      await store.load();
      const created = await store.saveAgentDefinition({
        name: "a",
        agentDefinition: { command: "a", protocol: "v2" },
        expectedRevision: null,
      });
      assert.equal(created.ok, true);
      assert.ok(created.ok && created.entryRevision !== null);
      const saved = await store.saveAgentDefinition({
        name: "a",
        agentDefinition: { command: "a", args: ["--x"] },
        expectedRevision: created.ok ? created.entryRevision : null,
      });
      assert.equal(saved.ok, true);
      const document = JSON.parse(await readFile(path, "utf8")) as Record<string, { protocol?: string }>;
      assert.equal(document.a?.protocol, "v2");
      assert.deepEqual((document.a as { args?: string[] }).args, ["--x"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("protocolOf selects v2 only for an explicit v2; auto is v1 until V8", () => {
    assert.equal(protocolOf({}), 1);
    assert.equal(protocolOf({ protocol: "v1" }), 1);
    assert.equal(protocolOf({ protocol: "auto" }), 1);
    assert.equal(protocolOf({ protocol: "v2" }), 2);
  });

  it("the schaltpult.agents schema documents the protocol enum", async () => {
    const pkg = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      contributes: { configuration: { properties: Record<string, { additionalProperties: { properties: Record<string, { enum?: string[] }> } }> } };
    };
    const schema = pkg.contributes.configuration.properties["schaltpult.agents"]!.additionalProperties.properties.protocol!;
    assert.deepEqual(schema.enum, ["v1", "v2", "auto"]);
  });
});
