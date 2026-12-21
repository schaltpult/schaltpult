// Golden bytes for consent.json: grant, second grant, inert re-grant, revoke
// and the seeded-with-unknowns grant. Normalizes `grantedAt` (design §6).

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConsentFile } from "../src/server/consentFile.js";
import { checkStoreGolden, normalizeIsoField } from "./support/storeGolden.js";

const nobs = { command: "nobs", args: ["--acp"] };
const other = { command: "nobs", args: ["--other"] };

function normalize(text: string): string {
  return normalizeIsoField(text, "grantedAt");
}

describe("store golden: consent.json", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("pins the current bytes across the fixed mutation sequence", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-golden-consent-"));
    roots.push(stateDir);
    const file = join(stateDir, "consent.json");
    const consent = createConsentFile({ stateDir, log: () => {} });
    await consent.load();
    const store = consent.store("project-1");
    const steps: Record<string, string> = {};
    const snapshot = async (name: string): Promise<void> => {
      steps[name] = normalize(await readFile(file, "utf8"));
    };

    store.grant("nobs", nobs);
    await store.flush();
    await snapshot("01-grant");

    store.grant("other", other);
    await store.flush();
    await snapshot("02-grant-second");

    store.grant("nobs", nobs);
    await store.flush();
    await snapshot("03-inert-regrant");

    store.revoke("nobs", nobs);
    await store.flush();
    await snapshot("04-revoke");

    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        records: [
          {
            projectId: "seeded",
            grants: [
              {
                v: 1,
                agent: "nobs",
                command: "nobs",
                args: ["--acp"],
                grantedAt: "2020-01-01T00:00:00.000Z",
                note: "drop me",
              },
              "legacy-string-grant",
            ],
          },
        ],
        note: "top-level-drop",
      }),
      "utf8",
    );
    const seeded = createConsentFile({ stateDir, log: () => {} });
    await seeded.load();
    seeded.store("second").grant("agent", { command: "/bin/agent", args: [] });
    await seeded.store("second").flush();
    await snapshot("05-seeded-with-unknowns");

    await checkStoreGolden("consentFile", steps);
  });
});
