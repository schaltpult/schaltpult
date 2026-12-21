// 5C round 2: unknown fields inside a valid projects.json record and unknown
// top-level keys survive every catalog rewrite, after the known fields.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { noopLog } from "../src/util/log.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "projectCatalog.json");

const SEED = `{
  "version": 1,
  "projects": [
    {
      "note": "record-extra",
      "id": "seeded-id",
      "displayName": "seed",
      "chosenPath": "/work/seed",
      "canonicalDir": "/work/seed",
      "constructor": { "prototype": { "polluted": true } },
      "createdAt": "2020-01-01T00:00:00.000Z",
      "__proto__": { "polluted": true },
      "lastOpenedAt": "2020-01-01T00:00:00.000Z"
    },
    { "bad": true }
  ],
  "note": "top-level-extra",
  "__proto__": { "polluted": true },
  "constructor": "top-level-ctor"
}
`;

const KNOWN_RECORD_KEYS = ["id", "displayName", "chosenPath", "canonicalDir", "createdAt", "lastOpenedAt"];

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

  function assertExtras(document: Record<string, unknown>): void {
    assert.deepEqual(document.note, "top-level-extra");
    assert.equal(Object.hasOwn(document, "__proto__"), true);
    assert.equal(Object.hasOwn(document, "constructor"), true);
    assert.deepEqual(document.__proto__, { polluted: true });
    assert.equal(document.constructor, "top-level-ctor");
    assert.equal(Object.getPrototypeOf(document), Object.prototype);
  }

  function assertRecordExtras(record: Record<string, unknown>): void {
    assert.deepEqual(record.note, "record-extra");
    assert.equal(Object.hasOwn(record, "__proto__"), true);
    assert.equal(Object.hasOwn(record, "constructor"), true);
    assert.deepEqual(record.__proto__, { polluted: true });
    assert.deepEqual(record.constructor, { prototype: { polluted: true } });
    assert.equal(Object.getPrototypeOf(record), Object.prototype);
  }

  it("keeps record and top-level extras across ensure, touch and forget of other records", async () => {
    const dir = await root();
    const stateDir = join(dir, "state");
    const pathB = await project(dir, "project-b");
    const file = join(stateDir, "projects.json");
    await mkdir(stateDir, { recursive: true });
    await writeFile(file, SEED, "utf8");

    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const ensuredB = await catalog.ensureProject({ chosenPath: pathB, canonicalDir: pathB });
    assert.equal(ensuredB.ok, true);
    let document = JSON.parse(await readFile(file, "utf8")) as { version: number; projects: Array<Record<string, unknown>> };
    assert.deepEqual(Object.keys(document), ["version", "projects", "note", "__proto__", "constructor"]);
    assertExtras(document);
    const seeded = document.projects[0];
    assert.deepEqual(Object.keys(seeded), [...KNOWN_RECORD_KEYS, "note", "constructor", "__proto__"]);
    assertRecordExtras(seeded);
    assert.deepEqual(document.projects[1], { bad: true });

    const touched = await catalog.touchOpenedAt("seeded-id");
    assert.equal(touched.ok, true);
    document = JSON.parse(await readFile(file, "utf8")) as { version: number; projects: Array<Record<string, unknown>> };
    assert.deepEqual(Object.keys(document.projects[0]), [...KNOWN_RECORD_KEYS, "note", "constructor", "__proto__"]);
    assertRecordExtras(document.projects[0]);
    assert.deepEqual(Object.keys(document), ["version", "projects", "note", "__proto__", "constructor"]);

    const forgotten = await catalog.forget("seeded-id");
    assert.equal(forgotten.ok, true);
    document = JSON.parse(await readFile(file, "utf8")) as { version: number; projects: Array<Record<string, unknown>> };
    assert.deepEqual(document.projects[0], { bad: true });
    assert.equal(document.projects[1].displayName, "project-b");
    assertExtras(document);
  });

  it("canonicalDir matching and duplicate detection ignore extras", async () => {
    const dir = await root();
    const stateDir = join(dir, "state");
    const pathB = await project(dir, "project-b");
    const file = join(stateDir, "projects.json");
    await mkdir(stateDir, { recursive: true });
    await writeFile(file, SEED, "utf8");
    const catalog = createProjectCatalog({ stateDir, log: noopLog });

    // canonicalDir identity is unchanged by extras: the seeded record wins and no write happens.
    const before = await readFile(file, "utf8");
    const again = await catalog.ensureProject({ chosenPath: "/work/seed", canonicalDir: "/work/seed" });
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.created, false);
    assert.equal(again.record.id, "seeded-id");
    assert.equal(await readFile(file, "utf8"), before);

    // A duplicate id is still first-wins even though the first record carries extras.
    const duplicated = SEED.replace(
      "{ \"bad\": true }",
      `{ "id": "seeded-id", "displayName": "duplicate", "chosenPath": "/work/dup", "canonicalDir": "/work/dup", "createdAt": "2020-01-01T00:00:00.000Z", "lastOpenedAt": "2020-01-01T00:00:00.000Z" }`,
    );
    await writeFile(file, duplicated, "utf8");
    const second = createProjectCatalog({ stateDir, log: noopLog });
    const snapshot = await second.load();
    assert.equal(snapshot.state === "ready" ? snapshot.projects.length : -1, 1);
    const ensuredB = await second.ensureProject({ chosenPath: pathB, canonicalDir: pathB });
    assert.equal(ensuredB.ok, true);
    const document = JSON.parse(await readFile(file, "utf8")) as { version: number; projects: Array<Record<string, unknown>> };
    assert.deepEqual(document.projects.map(record => record.displayName), ["seed", "duplicate", "project-b"]);
    assertRecordExtras(document.projects[0]);
  });
});
