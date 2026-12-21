// 5C round 2: unknown fields inside a valid consent record and grant, plus
// unknown top-level keys, survive every rewrite in their parsed order.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConsentFile } from "../src/server/consentFile.js";
import { noopLog } from "../src/util/log.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "consentFile.json");
const demoAgent = { command: "demo-agent", args: ["--acp"] };
const other = { command: "demo-agent", args: ["--other"] };

const EMPTY_ENV_DIGEST = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";

const SEED = `{
  "version": 1,
  "records": [
    {
      "projectId": "seeded",
      "note": "record-extra",
      "grants": [
        {
          "v": 2,
          "agent": "demo-agent",
          "command": "demo-agent",
          "args": ["--acp"],
          "envKeys": [],
          "envDigest": "${EMPTY_ENV_DIGEST}",
          "grantedAt": "2020-01-01T00:00:00.000Z",
          "note": "grant-extra",
          "constructor": { "prototype": { "polluted": true } },
          "__proto__": { "polluted": true }
        },
        {
          "v": 2,
          "agent": "other",
          "command": "demo-agent",
          "args": ["--other"],
          "envKeys": [],
          "envDigest": "${EMPTY_ENV_DIGEST}",
          "grantedAt": "2020-01-01T00:00:00.000Z",
          "note": "second-grant-extra"
        }
      ],
      "alpha": "record-extra-2"
    }
  ],
  "note": "top-level-extra",
  "__proto__": { "polluted": true },
  "constructor": "top-level-ctor"
}
`;

const KNOWN_GRANT_KEYS = ["v", "agent", "command", "args", "envKeys", "envDigest", "grantedAt"];

describe("consent.json extras", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function stateDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "acp-extras-consent-"));
    roots.push(dir);
    return dir;
  }

  function assertDocumentExtras(document: Record<string, unknown>): void {
    assert.deepEqual(document.note, "top-level-extra");
    assert.equal(Object.hasOwn(document, "__proto__"), true);
    assert.equal(Object.hasOwn(document, "constructor"), true);
    assert.deepEqual(document.__proto__, { polluted: true });
    assert.equal(document.constructor, "top-level-ctor");
    assert.equal(Object.getPrototypeOf(document), Object.prototype);
  }

  function assertSeededRecord(record: Record<string, unknown>): void {
    assert.deepEqual(Object.keys(record), ["projectId", "grants", "note", "alpha"]);
    assert.equal(record.note, "record-extra");
    assert.equal(record.alpha, "record-extra-2");
    const grants = record.grants as Array<Record<string, unknown>>;
    assert.deepEqual(Object.keys(grants[0]), [...KNOWN_GRANT_KEYS, "note", "constructor", "__proto__"]);
    assert.equal(grants[0].note, "grant-extra");
    assert.equal(Object.hasOwn(grants[0], "__proto__"), true);
    assert.deepEqual(grants[0].__proto__, { polluted: true });
    assert.deepEqual(grants[0].constructor, { prototype: { polluted: true } });
    assert.equal(Object.getPrototypeOf(grants[0]), Object.prototype);
    assert.deepEqual(Object.keys(grants[1]), [...KNOWN_GRANT_KEYS, "note"]);
    assert.equal(grants[1].note, "second-grant-extra");
  }

  it("keeps grant, record and top-level extras across grants and revokes of other tuples", async () => {
    const dir = await stateDir();
    const file = join(dir, "consent.json");
    await writeFile(file, SEED, "utf8");
    const consent = createConsentFile({ stateDir: dir, log: noopLog });
    assert.equal((await consent.load()).state, "ready");

    const seeded = consent.store("seeded");
    assert.equal(seeded.has("demo-agent", demoAgent), true, "extras stay outside identity");
    seeded.grant("demo-agent", other);
    await seeded.flush();
    consent.store("second").grant("agent", { command: "/bin/agent", args: [] });
    await consent.store("second").flush();

    let document = JSON.parse(await readFile(file, "utf8")) as { records: Array<Record<string, unknown>> } & Record<string, unknown>;
    assert.deepEqual(Object.keys(document), ["version", "records", "note", "__proto__", "constructor"]);
    assertDocumentExtras(document);
    const first = document.records[0];
    assert.deepEqual(Object.keys(first), ["projectId", "grants", "note", "alpha"]);
    assertSeededRecord(first);
    assert.equal((first.grants as unknown[]).length, 3, "the new tuple joins the seeded grants");

    seeded.revoke("demo-agent", other);
    await seeded.flush();
    document = JSON.parse(await readFile(file, "utf8")) as { records: Array<Record<string, unknown>> } & Record<string, unknown>;
    assertSeededRecord(document.records[0]);
    assertDocumentExtras(document);
    assert.equal((document.records[0].grants as unknown[]).length, 2, "only the revoked tuple disappears");
  });
});
