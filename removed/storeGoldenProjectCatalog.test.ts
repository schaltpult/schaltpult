// Golden bytes for projects.json: ensure, idempotent ensure, touch, forget,
// seeded-with-unknowns ensure and a failed write. Normalizes only the minted
// id, the ISO timestamps and the temp-root prefix (design §6).

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { checkStoreGolden, normalizeIsoField, replaceLiteral } from "./support/storeGolden.js";

function normalize(text: string, root: string): string {
  let out = replaceLiteral(text, root, "<root>");
  out = out.replace(/"id": "[^"]*"/g, '"id": "<id>"');
  out = normalizeIsoField(out, "createdAt");
  out = normalizeIsoField(out, "lastOpenedAt");
  return out;
}

describe("store golden: projects.json", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await chmod(root, 0o700).catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("pins the current bytes across the fixed mutation sequence", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "acp-golden-catalog-")));
    roots.push(root);
    const stateDir = join(root, "state");
    const projectA = join(root, "project-a");
    const projectB = join(root, "project-b");
    const projectC = join(root, "project-c");
    await mkdir(projectA);
    await mkdir(projectB);
    await mkdir(projectC);
    const pathA = await realpath(projectA);
    const pathB = await realpath(projectB);
    const pathC = await realpath(projectC);
    const file = join(stateDir, "projects.json");
    const catalog = createProjectCatalog({ stateDir, log: () => {} });
    const steps: Record<string, string> = {};
    const snapshot = async (name: string): Promise<void> => {
      steps[name] = normalize(await readFile(file, "utf8"), root);
    };

    const ensured = await catalog.ensureProject({ chosenPath: pathA, canonicalDir: pathA });
    assert.equal(ensured.ok, true);
    await snapshot("01-ensure");

    const again = await catalog.ensureProject({ chosenPath: pathA, canonicalDir: pathA });
    assert.equal(again.ok, true);
    await snapshot("02-ensure-again");

    assert.equal(ensured.ok, true);
    const touched = await catalog.touchOpenedAt(ensured.record.id);
    assert.equal(touched.ok, true);
    await snapshot("03-touch");

    const forgotten = await catalog.forget(ensured.record.id);
    assert.equal(forgotten.ok, true);
    await snapshot("04-forget");

    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "seed-1",
            displayName: "seed",
            chosenPath: "/work/seed",
            canonicalDir: "/work/seed",
            createdAt: "2020-01-01T00:00:00.000Z",
            lastOpenedAt: "2020-01-01T00:00:00.000Z",
            note: "drop me",
          },
          { bad: true },
        ],
        note: "top-level-extra",
      }),
      "utf8",
    );
    const seeded = createProjectCatalog({ stateDir, log: () => {} });
    const ensuredB = await seeded.ensureProject({ chosenPath: pathB, canonicalDir: pathB });
    assert.equal(ensuredB.ok, true);
    await snapshot("05-seeded-with-unknowns");

    const before = await readFile(file, "utf8");
    await chmod(stateDir, 0o500);
    try {
      const failed = await seeded.ensureProject({ chosenPath: pathC, canonicalDir: pathC });
      assert.equal(failed.ok, false);
      assert.equal(await readFile(file, "utf8"), before);
    } finally {
      await chmod(stateDir, 0o700);
    }
    await snapshot("06-failed-write");

    await checkStoreGolden("projectCatalog", steps);
  });
});
