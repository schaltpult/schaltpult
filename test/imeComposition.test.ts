// Shared IME guard: an in-composition key event belongs to the IME.

import assert from "node:assert/strict";
import { isImeComposing } from "../src/webview/ime.js";

describe("isImeComposing", () => {
  it("returns true when isComposing is set", () => {
    assert.equal(isImeComposing({ isComposing: true, keyCode: 13 } as KeyboardEvent), true);
  });

  it("returns true for the legacy keyCode 229 composition signal", () => {
    assert.equal(isImeComposing({ isComposing: false, keyCode: 229 } as KeyboardEvent), true);
  });

  it("returns false for a plain Enter keydown", () => {
    assert.equal(isImeComposing({ isComposing: false, keyCode: 13, key: "Enter" } as KeyboardEvent), false);
  });
});
