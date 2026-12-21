// T-19.1: a stale welcome/launch entry for an agent no longer in the catalog
// raises the shared missing-agent-definition sentence through the panel notice
// path, while still refreshing the welcome view.
import assert from "node:assert/strict";
import { loadHostPanel, postedMessages } from "./support/panelHostHarness.js";

describe("panel missing-agent-definition notice (T-19.1)", () => {
  it("a stale begin-chat entry notifies the missing-agent sentence and keeps the welcome refresh", () => {
    const h = loadHostPanel(undefined, undefined, { catalog: [] });
    try {
      h.panel.presentOpenSessionOutcome({
        status: "consent-required",
        entry: { name: "stale", agentDefinition: { command: "stale", args: [] } },
      });
      const notices = postedMessages(h);
      assert.deepEqual(notices.map(message => message.code), ["configuration.missing-agent-definition"]);
      assert.equal(
        notices[0]!.text,
        "stale is not in the current configuration. Open the agent management surface to add or restore this agent definition.",
      );
      assert.ok([...h.posts].reverse().some(post => post.t === "view" && post.view === "welcome"));
    } finally {
      h.dispose();
    }
  });
});
