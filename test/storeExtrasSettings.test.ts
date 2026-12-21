// 5C round 2: unknown top-level settings.json keys survive every rewrite,
// after the authoritative `version`/`settings`, in their parsed order.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettingsStore } from "../src/server/settingsStore.js";
import { noopLog } from "../src/util/log.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "settings.json");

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

  it("keeps extras across create, update and remove, after the known keys", async () => {
    const dir = await configDir();
    const path = join(dir, "settings.json");
    await writeFile(path, `{
  "version": 1,
  "settings": { "autoApprovePermissions": "ask" },
  "zeta": { "nested": true },
  "alpha": [1, 2]
}
`, "utf8");
    const store = createSettingsStore({ configDir: dir, log: noopLog });
    await store.load();

    const created = await store.save({ key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
    assert.equal(created.ok, true);
    let written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(written), ["version", "settings", "zeta", "alpha"]);
    assert.deepEqual(written.zeta, { nested: true });
    assert.deepEqual(written.alpha, [1, 2]);
    assert.deepEqual(written.settings, { autoApprovePermissions: "ask", inactivityWarningSeconds: 60 });

    if (!created.ok) return;
    const updated = await store.save({ key: "inactivityWarningSeconds", value: 120, expectedRevision: created.entryRevision });
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    const removed = await store.remove({ key: "inactivityWarningSeconds", expectedRevision: updated.entryRevision });
    assert.equal(removed.ok, true);
    written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(written), ["version", "settings", "zeta", "alpha"]);
    assert.deepEqual(written.settings, { autoApprovePermissions: "ask" });
  });

  it("keeps __proto__ and constructor as own data keys without touching the prototype", async () => {
    const dir = await configDir();
    const path = join(dir, "settings.json");
    await writeFile(path, `{
  "version": 1,
  "settings": {},
  "__proto__": { "polluted": true },
  "constructor": { "prototype": { "polluted": true } }
}
`, "utf8");
    const store = createSettingsStore({ configDir: dir, log: noopLog });
    const saved = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(saved.ok, true);

    const written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(written), ["version", "settings", "__proto__", "constructor"]);
    assert.equal(Object.hasOwn(written, "__proto__"), true);
    assert.equal(Object.hasOwn(written, "constructor"), true);
    assert.deepEqual(written.__proto__, { polluted: true });
    assert.deepEqual(written.constructor, { prototype: { polluted: true } });
    assert.equal(Object.getPrototypeOf(written), Object.prototype);
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  });
});
