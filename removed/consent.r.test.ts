// Extracted from ./consent.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// AGT-07: consent remembered per workspace + agent definition fingerprint.

import assert from "node:assert";
import {
  createConsentStore,
  consentFingerprint,
  CONSENT_LOCAL_CODE_WARNING,
  CONSENT_NPX_NOTE,
} from "../src/discovery/consent.js";
import { encodeConsentIdentity, parseTrustedIdentity } from "../src/storage/consentIdentity.js";
import { memoryState } from "./support/memoryState.js";

const nobs = { command: "nobs", args: ["--acp"] };

describe("createConsentStore", () => {

  it("consent wording constants exist for 01-05 (identity, local-code warning, npx note)", () => {
    assert.match(CONSENT_LOCAL_CODE_WARNING, /local/i);
    assert.match(CONSENT_NPX_NOTE, /npx|@latest/);
  });
});

describe("B11 createConsentStore refuses legacy trust", () => {

  it("stored records are otherwise unchanged by read (decline records nothing still holds)", () => {
    const state = memoryState();
    const store = createConsentStore(state);
    assert.strictEqual(store.has("nobs", nobs), false);
    assert.strictEqual(state.get("consentedAgents"), undefined);
  });
});

// --- B11 Task 3: discard-confirmed migration policy (docs/CONSENT-MIGRATION.md) ---

describe("B11 discard-confirmed migration", () => {
  it("grant discards legacy entries (stored state holds only versioned tuples)", () => {
    const state = memoryState();
    state.update("consentedAgents", [
      consentFingerprint("a", { command: "b:c" }),
      encodeConsentIdentity("keep", nobs),
      consentFingerprint("nobs", nobs),
    ]);
    createConsentStore(state).grant("a", { command: "b:c" });
    const stored = state.get("consentedAgents") as unknown[];
    assert.strictEqual(stored.length, 2);
    assert.ok(stored.every((e) => parseTrustedIdentity(e) !== null));
    assert.ok(stored.includes(encodeConsentIdentity("keep", nobs)));
    assert.ok(stored.includes(encodeConsentIdentity("a", { command: "b:c" })));
  });
});
