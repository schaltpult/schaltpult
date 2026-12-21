// Extracted from ./sessionUpdateMirrorV2.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V3: the generated v2 mirror parses every raw v2 fixture, keeps the
// extensibility catch-all semantics, rejects malformed known variants, and is
// reproducible. The header pin proves it was generated from the installed SDK
// (same TESTED_SDK_INTEGRITY as the v1 mirror and test/sdkPin.ts).

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { TESTED_SDK_INTEGRITY, TESTED_SDK_VERSION } from "./sdkPin.js";

const ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES = path.join(ROOT, "test", "fixtures", "protocol", "v2");
const MIRROR = path.join(ROOT, "src", "protocol", "v2", "sessionUpdateMirror.ts");

const fixtures = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => ({
    name,
    update: JSON.parse(readFileSync(path.join(FIXTURES, name), "utf8")) as Record<string, unknown>,
  }));

describe("v2 sessionUpdateMirror", () => {

  it("records the installed SDK version and integrity in its header", () => {
    const mirror = readFileSync(MIRROR, "utf8");
    const integrity = /^\/\/ SDK integrity: (\S+)/m.exec(mirror);
    assert.ok(integrity, "the v2 mirror must record the SDK integrity it was generated from");
    assert.equal(integrity[1], TESTED_SDK_INTEGRITY);
    assert.match(mirror, new RegExp(`^// Source: @agentclientprotocol/sdk@${TESTED_SDK_VERSION.replace(/\./g, "\\.")} schema/v2/schema\\.unstable\\.json`, "m"));
    assert.match(mirror, /^\/\/ Regenerate with: node scripts\/generateSessionUpdateMirror\.mjs --version 2$/m);
  });
});
