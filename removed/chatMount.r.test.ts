// Extracted from ./chatMount.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

describe("chat mount", () => {
  it("exports an import-pure mount without browser globals", () => {
    const file = path.resolve(__dirname, "../src/webview/chatMount.js");
    assert.ok(fs.existsSync(file), "shared chat mount module exists");
    const mount: unknown = require(file);
    assert.equal(typeof (mount as { mountChatView?: unknown }).mountChatView, "function");
  });
});
