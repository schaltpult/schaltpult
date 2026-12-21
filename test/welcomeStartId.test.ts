// welcome/click carries an optional opaque startId minted by the launcher when
// it has a first message to correlate; the shared validator bounds it.

import assert from "node:assert/strict";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";

function state(): PanelHostState {
  return {
    view: "welcome",
    chatId: "",
    live: false,
    crashed: false,
    openChatIds: [],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
  };
}

describe("welcome/click startId bounds", () => {
  it("accepts no startId and carries an accepted startId into the intent", () => {
    const absent = validatePanelIntent({ command: "welcome/click", name: "agent" }, state());
    assert.equal(absent.accepted, true);
    if (absent.accepted) {
      assert.equal("startId" in absent.intent, false);
    }
    const atBound = "a".repeat(128);
    const accepted = validatePanelIntent({ command: "welcome/click", name: "agent", startId: atBound }, state());
    assert.equal(accepted.accepted, true);
    if (accepted.accepted) {
      assert.equal((accepted.intent as { startId?: string }).startId, atBound);
    }
  });

  it("rejects an empty, non-string or over-long startId", () => {
    for (const startId of ["", 7, "a".repeat(129)]) {
      const verdict = validatePanelIntent({ command: "welcome/click", name: "agent", startId }, state());
      assert.equal(verdict.accepted, false, `startId ${JSON.stringify(startId)} must be rejected`);
    }
  });
});
