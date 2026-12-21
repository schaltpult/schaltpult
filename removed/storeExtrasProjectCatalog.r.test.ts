// Extracted from ./storeExtrasProjectCatalog.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 5C round 2: unknown fields inside a valid projects.json record and unknown
// top-level keys survive every catalog rewrite, after the known fields.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { normalizeIsoField, replaceLiteral } from "./support/storeGolden.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "projectCatalog.json");

async function goldenStep(name: string): Promise<string> {
  const steps = JSON.parse(await readFile(GOLDEN, "utf8")) as Record<string, string>;
  return steps[name];
}

describe("projects.json extras", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function root(): Promise<string> {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-extras-catalog-")));
    roots.push(dir);
    return dir;
  }

  async function project(rootDir: string, name: string): Promise<string> {
    const dir = join(rootDir, name);
    await mkdir(dir);
    return realpath(dir);
  }

  it("a file without extras stays byte-identical to the round-1 golden", async () => {
    const dir = await root();
    const stateDir = join(dir, "state");
    const pathA = await project(dir, "project-a");
    const catalog = createProjectCatalog({ stateDir, log: () => {} });
    const ensured = await catalog.ensureProject({ chosenPath: pathA, canonicalDir: pathA });
    assert.equal(ensured.ok, true);
    const written = await readFile(join(stateDir, "projects.json"), "utf8");
    let normalized = replaceLiteral(written, dir, "<root>");
    normalized = normalized.replace(/"id": "[^"]*"/g, '"id": "<id>"');
    normalized = normalizeIsoField(normalized, "createdAt");
    normalized = normalizeIsoField(normalized, "lastOpenedAt");
    assert.equal(normalized, await goldenStep("01-ensure"));
  });
});
