// Golden bytes for configuration.json: definition/setting create, stale
// refusals, update, removal and the seeded v1-recipes rewrite. No volatile
// fields; the fixture is literal.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { checkStoreGolden } from "./support/storeGolden.js";

const firstDefinition = { command: "/usr/bin/agent", args: ["--a", ""], env: { K: "V" }, displayName: "Smoke" };
const updatedDefinition = { command: "/usr/bin/agent", args: ["--b"], displayName: "Renamed" };

describe("store golden: configuration.json", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("pins the current bytes across the fixed mutation sequence", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-golden-configuration-"));
    roots.push(stateDir);
    const file = join(stateDir, "configuration.json");
    const store = createConfigurationStore({ stateDir, log: () => {} });
    const steps: Record<string, string> = {};
    const snapshot = async (name: string): Promise<void> => {
      steps[name] = await readFile(file, "utf8");
    };

    const created = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: firstDefinition, expectedRevision: null });
    assert.equal(created.ok, true);
    await snapshot("01-create-definition");

    const setting = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(setting.ok, true);
    await snapshot("02-save-setting");

    assert.equal(created.ok, true);
    const staleSave = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: updatedDefinition, expectedRevision: "wrong" });
    assert.equal(staleSave.ok, false);
    await snapshot("03-stale-save-definition");

    const staleRemove = await store.removeAgentDefinition({ projectId: "p1", name: "smoke", expectedRevision: "wrong" });
    assert.equal(staleRemove.ok, false);
    await snapshot("04-stale-remove-definition");

    const updated = await store.saveAgentDefinition({ projectId: "p1", name: "smoke", agentDefinition: updatedDefinition, expectedRevision: created.entryRevision });
    assert.equal(updated.ok, true);
    await snapshot("05-update-definition");

    assert.equal(updated.ok, true);
    const removedDefinition = await store.removeAgentDefinition({ projectId: "p1", name: "smoke", expectedRevision: updated.entryRevision });
    assert.equal(removedDefinition.ok, true);
    await snapshot("06-remove-definition");

    assert.equal(setting.ok, true);
    const removedSetting = await store.removeSetting({ projectId: "p1", key: "autoApprovePermissions", expectedRevision: setting.entryRevision });
    assert.equal(removedSetting.ok, true);
    await snapshot("07-remove-setting");

    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        records: [
          {
            projectId: "legacy",
            recipes: { old: { command: "/bin/old", cwd: "/srv/old" } },
            note: "record-key",
            settings: { inactivityWarningSeconds: 30 },
          },
        ],
        note: "top-level-extra",
      }),
      "utf8",
    );
    const seeded = await store.saveAgentDefinition({ projectId: "p2", name: "new", agentDefinition: { command: "/bin/new" }, expectedRevision: null });
    assert.equal(seeded.ok, true);
    await snapshot("08-seeded-v1-recipes");

    await checkStoreGolden("configuration", steps);
  });
});
