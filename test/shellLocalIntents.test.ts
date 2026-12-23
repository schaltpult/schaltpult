// The browser shell has no VS Code context keys, owns Escape locally and
// persists the composer height in browser storage, so the VSIX host's
// renderer-local signals are absorbed here. Anything else still reaches the
// server's authority gate, where an unknown command refuses.

import assert from "node:assert/strict";
import { isShellLocalCommand } from "../src/client/shellLocalIntents.js";

describe("webapp shell-local intents", () => {
  it("absorbs the VSIX host's renderer-local signals", () => {
    assert.equal(isShellLocalCommand("chat/popup-state"), true);
    assert.equal(isShellLocalCommand("chat/open-inactivity-settings"), true);
    assert.equal(isShellLocalCommand("overview/local-ui"), true);
    assert.equal(isShellLocalCommand("ui/composer-height"), true);
    assert.equal(isShellLocalCommand("tool/open-location"), true);
  });

  it("forwards every server command and unknown command to the authority gate", () => {
    for (const command of [
      "chat/send",
      "chat/draft",
      "overview/activate",
      "overview/ready",
      "webview/ready",
      "not/a-command",
      "",
    ]) {
      assert.equal(isShellLocalCommand(command), false, command);
    }
    assert.equal(isShellLocalCommand(undefined), false);
    assert.equal(isShellLocalCommand(42), false);
  });
});
