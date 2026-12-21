// Extracted from ./storeExtrasConfiguration.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 5C round 2: unknown top-level configuration.json keys survive every rewrite
// after `version`/`records`. Record-level extras were already preserved.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigurationStore } from "../src/server/configurationStore.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "configuration.json");
const definition = { command: "/usr/bin/agent", args: ["--a", ""], env: { K: "V" }, displayName: "Smoke" };

async function goldenStep(name: string): Promise<string> {
  const steps = JSON.parse(await readFile(GOLDEN, "utf8")) as Record<string, string>;
  return steps[name];
}

describe("configuration.json top-level extras", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function stateDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "acp-extras-configuration-"));
    roots.push(dir);
    return dir;
  }

  it("a file without extras stays byte-identical to the round-1 golden", async () => {
    const dir = await stateDir();
    const store = createConfigurationStore({ stateDir: dir, log: () => {} });
    const created = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: definition, expectedRevision: null });
    assert.equal(created.ok, true);
    assert.equal(await readFile(join(dir, "configuration.json"), "utf8"), await goldenStep("01-create-definition"));
  });

  it("computes the same entry and document revisions with and without extras", async () => {
    const plainDir = await stateDir();
    const extrasDir = await stateDir();
    await writeFile(join(plainDir, "configuration.json"), JSON.stringify({ version: 2, records: [] }), "utf8");
    await writeFile(
      join(extrasDir, "configuration.json"),
      JSON.stringify({ version: 2, records: [], note: "hand edit", future: { policy: ["a"] } }),
      "utf8",
    );
    const plain = createConfigurationStore({ stateDir: plainDir, log: () => {} });
    const extras = createConfigurationStore({ stateDir: extrasDir, log: () => {} });
    await plain.load();
    await extras.load();

    const plainDefinition = await plain.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: definition, expectedRevision: null });
    const extrasDefinition = await extras.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: definition, expectedRevision: null });
    assert.equal(plainDefinition.ok, true);
    assert.equal(extrasDefinition.ok, true);
    if (!plainDefinition.ok || !extrasDefinition.ok) return;
    assert.equal(extrasDefinition.entryRevision, plainDefinition.entryRevision);
    assert.equal(extrasDefinition.revision, plainDefinition.revision);

    const plainSetting = await plain.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    const extrasSetting = await extras.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(plainSetting.ok, true);
    assert.equal(extrasSetting.ok, true);
    if (!plainSetting.ok || !extrasSetting.ok) return;
    assert.equal(extrasSetting.entryRevision, plainSetting.entryRevision);
    assert.equal(extrasSetting.revision, plainSetting.revision);
  });
});
