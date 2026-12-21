// Extracted from ./editFormMode.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Copy for the agent form: the primary button reads Save in both modes; the
// host's `editing` key only flips the title to Edit agent. Copy-only — submit
// behavior is unchanged and host-validated.
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { renderer, textOf } from "../support/fakeDom.js";

const saveLabel = (r: ReturnType<typeof renderer>): string =>
  r.root.querySelectorAll("button").find((b) => b.dataset.role === "agent-form-save")!.textContent ?? "";

describe("agent form edit mode (copy)", () => {
  it("plain add-form keeps the Add an agent title with a Save button", () => {
    const r = renderer();
    r.receive({ t: "view", view: "add-form" });
    assert.ok(textOf(r.root).includes("Add an agent"), "add title");
    assert.equal(saveLabel(r), "Save");
  });

  it("an editing message renders Edit agent with a Save button", () => {
    const r = renderer();
    r.receive({
      t: "view",
      view: "add-form",
      prefill: { name: "Codex CLI", displayName: "", command: "npx" },
      prefillArgs: ["-y", "@agentclientprotocol/codex-acp@latest"],
      editing: "Codex CLI",
    });
    assert.ok(textOf(r.root).includes("Edit agent"), "title names the edit");
    assert.ok(!textOf(r.root).includes("Add an agent"), "no Add copy leaks into the edit form");
    assert.equal(saveLabel(r), "Save");
  });
});
