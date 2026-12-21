// 5C round 2: unknown top-level configuration.json keys survive every rewrite
// after `version`/`records`. Record-level extras were already preserved.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { noopLog } from "../src/util/log.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "configuration.json");
const definition = { command: "/usr/bin/agent", args: ["--a", ""], env: { K: "V" }, displayName: "Smoke" };

const SEED = `{
  "version": 1,
  "records": [
    {
      "projectId": "legacy",
      "recipes": { "old": { "command": "/bin/old", "cwd": "/srv/old" } },
      "note": "record-extra",
      "settings": { "inactivityWarningSeconds": 30 }
    }
  ],
  "note": "top-level-extra",
  "__proto__": { "polluted": true },
  "constructor": "top-level-ctor"
}
`;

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

  function assertExtras(document: Record<string, unknown>): void {
    assert.deepEqual(Object.keys(document).slice(0, 2), ["version", "records"]);
    assert.deepEqual(document.note, "top-level-extra");
    assert.equal(Object.hasOwn(document, "__proto__"), true);
    assert.equal(Object.hasOwn(document, "constructor"), true);
    assert.deepEqual(document.__proto__, { polluted: true });
    assert.equal(document.constructor, "top-level-ctor");
    assert.equal(Object.getPrototypeOf(document), Object.prototype);
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  }

  it("keeps extras across agent-definition and settings create, update and remove", async () => {
    const dir = await stateDir();
    const file = join(dir, "configuration.json");
    await writeFile(file, SEED, "utf8");
    const store = createConfigurationStore({ stateDir: dir, log: noopLog });
    await store.load();

    const created = await store.saveAgentDefinition({ projectId: "p2", name: "smoke", agentDefinition: definition, expectedRevision: null });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    let document = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(document), ["version", "records", "note", "__proto__", "constructor"]);
    assertExtras(document);
    assert.deepEqual((document.records as Array<Record<string, unknown>>)[0].note, "record-extra");

    const updated = await store.saveAgentDefinition({ projectId: "p2", name: "smoke", agentDefinition: { command: "/bin/new" }, expectedRevision: created.entryRevision });
    assert.equal(updated.ok, true);
    const setting = await store.saveSetting({ projectId: "p2", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(setting.ok, true);
    if (!setting.ok) return;
    const removedSetting = await store.removeSetting({ projectId: "p2", key: "autoApprovePermissions", expectedRevision: setting.entryRevision });
    assert.equal(removedSetting.ok, true);
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    const removedDefinition = await store.removeAgentDefinition({ projectId: "p2", name: "smoke", expectedRevision: updated.entryRevision });
    assert.equal(removedDefinition.ok, true);

    document = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(document), ["version", "records", "note", "__proto__", "constructor"]);
    assertExtras(document);
  });
});
