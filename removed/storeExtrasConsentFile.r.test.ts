// Extracted from ./storeExtrasConsentFile.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 5C round 2: unknown fields inside a valid consent record and grant, plus
// unknown top-level keys, survive every rewrite in their parsed order.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConsentFile } from "../src/server/consentFile.js";
import { normalizeIsoField } from "./support/storeGolden.js";

const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "storeGolden", "consentFile.json");
const nobs = { command: "nobs", args: ["--acp"] };
const other = { command: "nobs", args: ["--other"] };

async function goldenStep(name: string): Promise<string> {
  const steps = JSON.parse(await readFile(GOLDEN, "utf8")) as Record<string, string>;
  return steps[name];
}

const SEED = `{
  "version": 1,
  "records": [
    {
      "projectId": "seeded",
      "note": "record-extra",
      "grants": [
        {
          "v": 1,
          "agent": "nobs",
          "command": "nobs",
          "args": ["--acp"],
          "grantedAt": "2020-01-01T00:00:00.000Z",
          "note": "grant-extra",
          "constructor": { "prototype": { "polluted": true } },
          "__proto__": { "polluted": true }
        },
        {
          "v": 1,
          "agent": "other",
          "command": "nobs",
          "args": ["--other"],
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

  it("an identical re-grant leaves the document byte-identical", async () => {
    const dir = await stateDir();
    const file = join(dir, "consent.json");
    await writeFile(file, SEED, "utf8");
    const consent = createConsentFile({ stateDir: dir, log: () => {} });
    await consent.load();
    const store = consent.store("seeded");
    // Canonicalise the seeded document first: the raw seed uses compact arrays.
    store.grant("nobs", other);
    await store.flush();
    const before = await readFile(file, "utf8");
    store.grant("nobs", other);
    await store.flush();
    assert.equal(await readFile(file, "utf8"), before, "the identical tuple adds no grant and no extra");
  });

  it("a file without extras stays byte-identical to the round-1 golden", async () => {
    const dir = await stateDir();
    const consent = createConsentFile({ stateDir: dir, log: () => {} });
    await consent.load();
    const store = consent.store("project-1");
    store.grant("nobs", nobs);
    await store.flush();
    const written = normalizeIsoField(await readFile(join(dir, "consent.json"), "utf8"), "grantedAt");
    assert.equal(written, await goldenStep("01-grant"));
  });
});
