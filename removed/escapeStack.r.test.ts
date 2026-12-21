// Extracted from ./escapeStack.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-06: Escape precedence is one closed union resolved top-down
// (menu → rename → confirm → search → drawer → launcher). A consumed Escape
// never reaches the chat renderer's cancel path.

import assert from "node:assert/strict";
import { createEscapeStack } from "../src/webapp/escapeStack.js";

describe("escape stack", () => {

  it("orders launcher below search and drawer", () => {
    const stack = createEscapeStack();
    stack.open("launcher");
    stack.open("search");
    stack.open("drawer");
    assert.equal(stack.consume(), "search");
    assert.equal(stack.consume(), "drawer");
    assert.equal(stack.consume(), "launcher");
  });
});
