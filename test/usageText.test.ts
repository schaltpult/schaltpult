// Token counts must not print "1000k" at the border of a million.
import assert from "node:assert/strict";
import { contextText, contextTitle } from "../src/presentation/usageText.js";

describe("usage text", () => {
  it("reads the borders around a thousand and a million as one value", () => {
    const text = (used: number): string => contextText({ used });
    assert.equal(text(999), "999 tokens");
    assert.equal(text(1000), "1k tokens");
    assert.equal(text(999499), "999k tokens");
    assert.equal(text(999500), "1m tokens");
    assert.equal(text(999999), "1m tokens");
    assert.equal(text(1000000), "1m tokens");
    assert.equal(text(1500000), "1.5m tokens");
    assert.equal(contextTitle({ used: 999500 }), "1m tokens used");
  });
});
