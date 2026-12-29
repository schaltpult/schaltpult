// S01-F11: structured child-confirmation keys have no delimiter ambiguity.

import assert from "node:assert/strict";
import { childConfirmKey, matchesChildConfirm } from "../src/webview/overviewTypes.js";

describe("overview child confirmation key helpers", () => {
  it("matches a chat and child by fields, with or without the child id", () => {
    const key = childConfirmKey("chat-1", "child-2");
    assert.equal(matchesChildConfirm(key, "chat-1", "child-2"), true);
    assert.equal(matchesChildConfirm(key, "chat-1"), true);
    assert.equal(matchesChildConfirm(key, "chat-1", "child-3"), false);
    assert.equal(matchesChildConfirm(key, "chat-2", "child-2"), false);
    assert.equal(matchesChildConfirm(null, "chat-1"), false);
  });

  it("keeps ids containing a slash distinct", () => {
    const key = childConfirmKey("a/b", "c");
    assert.equal(matchesChildConfirm(key, "a/b", "c"), true);
    assert.equal(matchesChildConfirm(key, "a", "b/c"), false, "the old string key would have collided");
    assert.equal(matchesChildConfirm(key, "a"), false, "chat ids are compared whole");
  });
});
