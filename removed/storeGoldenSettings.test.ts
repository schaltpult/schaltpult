// Golden bytes for settings.json: create, update, stale refusals, remove and
// the seeded-with-unknowns rewrite. No volatile fields; the fixture is literal.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettingsStore } from "../src/server/settingsStore.js";
import { checkStoreGolden } from "./support/storeGolden.js";

describe("store golden: settings.json", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("pins the current bytes across the fixed mutation sequence", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "acp-golden-settings-"));
    roots.push(configDir);
    const file = join(configDir, "settings.json");
    const store = createSettingsStore({ configDir, log: () => {} });
    const steps: Record<string, string> = {};
    const snapshot = async (name: string): Promise<void> => {
      steps[name] = await readFile(file, "utf8");
    };

    const created = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(created.ok, true);
    await snapshot("01-create");

    assert.equal(created.ok, true);
    const updated = await store.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: created.entryRevision });
    assert.equal(updated.ok, true);
    await snapshot("02-update");

    const stale = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: "wrong" });
    assert.equal(stale.ok, false);
    await snapshot("03-stale-revision");

    const staleNull = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(staleNull.ok, false);
    await snapshot("04-stale-null-on-existing");

    assert.equal(updated.ok, true);
    const removed = await store.remove({ key: "autoApprovePermissions", expectedRevision: updated.entryRevision });
    assert.equal(removed.ok, true);
    await snapshot("05-remove");

    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        settings: { future: { policy: ["a", 1] }, inactivityWarningSeconds: "soon" },
        note: "x",
      }),
      "utf8",
    );
    const saved = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(saved.ok, true);
    await snapshot("06-seeded-with-unknowns");

    await checkStoreGolden("settings", steps);
  });
});
