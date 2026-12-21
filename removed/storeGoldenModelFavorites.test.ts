// Golden bytes for model-favorites.json: create, add, no-op add/remove, clear
// and the seeded-with-unknowns rewrite. No volatile fields.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelFavoritesStore } from "../src/server/modelFavoritesStore.js";
import { checkStoreGolden } from "./support/storeGolden.js";

const favorite = (projectId: string, value: string, on: boolean) => ({
  projectId,
  agentName: "smoke",
  configId: "model",
  value,
  favorite: on,
});

describe("store golden: model-favorites.json", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("pins the current bytes across the fixed mutation sequence", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-golden-favorites-"));
    roots.push(stateDir);
    const file = join(stateDir, "model-favorites.json");
    const store = createModelFavoritesStore({ stateDir, log: () => {} });
    await store.load();
    const steps: Record<string, string> = {};
    const snapshot = async (name: string): Promise<void> => {
      steps[name] = await readFile(file, "utf8");
    };

    assert.deepEqual(await store.set(favorite("p1", "m2", true)), { ok: true });
    await snapshot("01-create");

    assert.deepEqual(await store.set(favorite("p1", "m3", true)), { ok: true });
    await snapshot("02-add");

    assert.deepEqual(await store.set(favorite("p1", "m2", true)), { ok: true });
    await snapshot("03-noop-add");

    assert.deepEqual(await store.set(favorite("p1", "m9", false)), { ok: true });
    await snapshot("04-noop-remove-absent");

    assert.deepEqual(await store.set(favorite("p1", "m3", false)), { ok: true });
    await snapshot("05-remove-one");

    assert.deepEqual(await store.set(favorite("p1", "m2", false)), { ok: true });
    await snapshot("06-remove-last");

    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        records: [
          { projectId: "p9", agents: { smoke: { model: "not-a-string-array" } } },
          { nope: true },
        ],
        note: { keep: ["a", 1] },
        future: 7,
      }),
      "utf8",
    );
    assert.deepEqual(await store.set(favorite("p4", "m1", true)), { ok: true });
    await snapshot("07-seeded-with-unknowns");

    await checkStoreGolden("modelFavorites", steps);
  });
});
