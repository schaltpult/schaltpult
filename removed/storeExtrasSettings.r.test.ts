// Extracted from ./storeExtrasSettings.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 5C round 2: unknown top-level settings.json keys survive every rewrite,
// after the authoritative `version`/`settings`, in their parsed order.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettingsStore } from "../src/server/settingsStore.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "settings.json");

async function goldenStep(name: string): Promise<string> {
  const steps = JSON.parse(await readFile(GOLDEN, "utf8")) as Record<string, string>;
  return steps[name];
}

describe("settings top-level extras", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function configDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "acp-extras-settings-"));
    roots.push(dir);
    return dir;
  }

  it("a file without extras stays byte-identical to the round-1 golden", async () => {
    const dir = await configDir();
    const store = createSettingsStore({ configDir: dir, log: () => {} });
    const saved = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(saved.ok, true);
    assert.equal(await readFile(join(dir, "settings.json"), "utf8"), await goldenStep("01-create"));
  });

  it("computes the same entry and document revisions with and without extras", async () => {
    const plainDir = await configDir();
    const extrasDir = await configDir();
    await writeFile(join(plainDir, "settings.json"), JSON.stringify({ version: 1, settings: {} }), "utf8");
    await writeFile(
      join(extrasDir, "settings.json"),
      JSON.stringify({ version: 1, settings: {}, note: "hand edit", future: { policy: ["a"] } }),
      "utf8",
    );
    const plain = createSettingsStore({ configDir: plainDir, log: () => {} });
    const extras = createSettingsStore({ configDir: extrasDir, log: () => {} });
    await plain.load();
    await extras.load();

    const plainCreated = await plain.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    const extrasCreated = await extras.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(plainCreated.ok, true);
    assert.equal(extrasCreated.ok, true);
    if (!plainCreated.ok || !extrasCreated.ok) return;
    assert.equal(extrasCreated.entryRevision, plainCreated.entryRevision);
    assert.equal(extrasCreated.revision, plainCreated.revision);

    const plainUpdated = await plain.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: plainCreated.entryRevision });
    const extrasUpdated = await extras.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: extrasCreated.entryRevision });
    assert.equal(plainUpdated.ok, true);
    assert.equal(extrasUpdated.ok, true);
    if (!plainUpdated.ok || !extrasUpdated.ok) return;
    assert.equal(extrasUpdated.entryRevision, plainUpdated.entryRevision);
    assert.equal(extrasUpdated.revision, plainUpdated.revision);
  });
});
