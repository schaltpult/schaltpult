// Extracted from ./browserSubagentCapability.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-15 (SUB-01, T-56-43): the browser's capability claim is exactly one
// additive member on top of the delivered elicitation modes, and the native
// VSIX default is untouched. Pure: no server, no child process.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BROWSER_ELICITATION_SUPPORT } from "../src/server/standalonePorts.js";

describe("browser subagent capability (56-15, T-56-43)", () => {

  it("keeps the shipped elicitation support switch frozen and enabled", () => {
    assert.deepEqual(BROWSER_ELICITATION_SUPPORT, { form: true, url: true });
    assert.ok(Object.isFrozen(BROWSER_ELICITATION_SUPPORT));
  });

  it("leaves the native default capability line byte-identical", () => {
    const source = readFileSync("src/connection/connection.ts", "utf8");
    assert.equal(source.match(/subagents: \{\}/g)?.length, 1);
    assert.match(
      source,
      /clientCapabilities: \{ auth: \{ terminal: true \}, elicitation: \{ form: \{\}, url: \{\} \}, subagents: \{\} \},/,
    );
  });
});
