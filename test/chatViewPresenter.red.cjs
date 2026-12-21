const { test } = require("node:test");
const assert = require("node:assert/strict");
test("shared replay presenter is available", () => {
  let factory;
  try { factory = require("../dist-test/src/presentation/chatViewPresenter.js").createChatViewPresenter; } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
  }
  assert.equal(typeof factory, "function");
});
