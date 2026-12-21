// Extracted from ./themeRegistry.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Round 2 (F23/D9): the built-in theme registry and its CSS emission. Constant
// level only; the webapp spec proves the applied result in a browser.

import assert from "node:assert/strict";
import { LATTE, MOCHA, THEMES } from "../src/webview/standalone/tokens.js";
const MOCHA_KEYS = Object.keys(MOCHA).sort();

describe("built-in theme registry (round 2)", () => {

  it("keeps the shipped Mocha and Latte palettes byte-identical", () => {
    assert.equal(THEMES.find(theme => theme.id === "mocha")?.tokens, MOCHA);
    assert.equal(THEMES.find(theme => theme.id === "latte")?.tokens, LATTE);
  });
});
