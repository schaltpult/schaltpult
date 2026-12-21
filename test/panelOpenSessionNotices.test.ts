// T-1: VS Code presents the shared saved-session outcome sentences through the
// panel notice path (the same catalog messages the web app shows).
import assert from "node:assert/strict";
import { loadHostPanel, postedMessages } from "./support/panelHostHarness.js";

describe("panel saved-session outcome notices (T-1)", () => {
  it("a gone-session reopen failure raises agents.open-gone", () => {
    const h = loadHostPanel();
    try {
      h.panel.presentOpenSessionOutcome({ status: "failed", reason: "gone", error: new Error("gone") });
      assert.deepEqual(postedMessages(h).map(message => message.code), ["agents.open-gone"]);
    } finally {
      h.dispose();
    }
  });

  it("an unknown-agent open outcome raises agents.open-unknown-agent", () => {
    const h = loadHostPanel();
    try {
      h.panel.presentOpenSessionOutcome({ status: "unknown-agent" });
      assert.deepEqual(postedMessages(h).map(message => message.code), ["agents.open-unknown-agent"]);
    } finally {
      h.dispose();
    }
  });
});
