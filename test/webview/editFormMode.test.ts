// Copy for the agent form: the primary button reads Save in both modes; the
// host's `editing` key only flips the title to Edit agent. Copy-only — submit
// behavior is unchanged and host-validated.
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { renderer, textOf } from "../support/fakeDom.js";

const saveLabel = (r: ReturnType<typeof renderer>): string =>
  r.root.querySelectorAll("button").find((b) => b.dataset.role === "agent-form-save")!.textContent ?? "";

describe("agent form edit mode (copy)", () => {

  it("edit copy survives error and override re-pushes when the host carries editing", () => {
    const r = renderer();
    r.receive({
      t: "view",
      view: "add-form",
      prefill: { name: "ag", displayName: "", command: "c" },
      editing: "ag",
    });
    r.receive({
      t: "view",
      view: "add-form",
      literalValues: { name: "ag", displayName: "", command: "c", args: [] },
      errors: { command: "write failed" },
      editing: "ag",
    });
    assert.equal(saveLabel(r), "Save", "failed-write re-push stays an edit");
    r.receive({
      t: "view",
      view: "add-form",
      literalValues: { name: "other", displayName: "", command: "c", args: [] },
      overrideConfirm: { name: "other" },
      editing: "ag",
    });
    assert.equal(saveLabel(r), "Save", "rename-collision re-push stays an edit");
  });

  describe("question about an existing agent", () => {
    const button = (r: ReturnType<typeof renderer>, label: string) =>
      r.root.querySelectorAll("button").find((b) => b.textContent === label);
    const asked = () => {
      const r = renderer();
      r.receive({
        t: "view", view: "add-form",
        literalValues: { name: "other", displayName: "", command: "c", args: ["a"] },
        overrideConfirm: { name: "other" },
      });
      const command = r.root.querySelectorAll("input").find((i) => i.value === "c")!;
      command.value = "edited";
      return { r, command, intents: () => r.sent.filter((m) => String(m.command).startsWith("agent-form/")) };
    };

    it("Override & save sends what the form shows now", () => {
      const { r, intents } = asked();
      button(r, "Override & save")!.click();
      assert.deepEqual(JSON.parse(JSON.stringify(intents())), [{
        command: "agent-form/override-accept",
        values: { name: "other", displayName: "", command: "edited", args: ["a"], protocol: "v1" },
      }]);
    });

    it("Cancel removes only the question and submits nothing", () => {
      const { r, command, intents } = asked();
      button(r, "Cancel")!.click();
      assert.deepEqual(intents().map((m) => m.command), ["agent-form/override-cancel"]);
      assert.equal(button(r, "Override & save"), undefined);
      assert.ok(!textOf(r.root).includes("already exists"));
      assert.equal(command.value, "edited", "the form keeps what was typed");
      assert.ok(r.root.querySelectorAll("input").includes(command));
      assert.equal(saveLabel(r), "Save");
    });
  });

  describe("ACP protocol selector", () => {
    const select = (r: ReturnType<typeof renderer>) =>
      r.root.querySelectorAll("select").find((e) => e.dataset.role === "agent-form-protocol")!;
    const click = (r: ReturnType<typeof renderer>) =>
      r.root.querySelectorAll("button").find((b) => b.dataset.role === "agent-form-save")!.click();
    const submitted = (r: ReturnType<typeof renderer>) =>
      r.sent.filter((m) => m.command === "agent-form/submit-argv").map((m) => m.values as { protocol?: string });

    it("offers v1, v2 and auto, defaulting a new agent to v1", () => {
      const r = renderer();
      r.receive({ t: "view", view: "add-form" });
      assert.deepEqual(select(r).children.map((o) => o.value), ["v1", "v2", "auto"]);
      assert.deepEqual(select(r).children.map((o) => o.textContent), ["ACP v1", "ACP v2", "Auto"]);
      assert.equal(select(r).value, "v1");
      assert.ok(textOf(r.root).includes("ACP protocol"));
    });

    it("an edit shows the stored protocol and submits a changed choice", () => {
      const r = renderer();
      r.receive({
        t: "view",
        view: "add-form",
        prefill: { name: "ag", displayName: "", command: "c", protocol: "v2" },
        editing: "ag",
      });
      assert.equal(select(r).value, "v2");
      select(r).value = "auto";
      click(r);
      assert.equal(submitted(r)[0]?.protocol, "auto");
    });

    it("a new agent submits ACP v2 when chosen, and v1 when untouched", () => {
      const r = renderer();
      r.receive({ t: "view", view: "add-form", prefill: { name: "ag", displayName: "", command: "c" } });
      select(r).value = "v2";
      click(r);
      assert.equal(submitted(r)[0]?.protocol, "v2");
      const again = renderer();
      again.receive({ t: "view", view: "add-form" });
      click(again);
      assert.equal(submitted(again)[0]?.protocol, "v1");
    });

    it("a re-pushed form after an error keeps the entered protocol", () => {
      const r = renderer();
      r.receive({
        t: "view",
        view: "add-form",
        literalValues: { name: "ag", displayName: "", command: "", args: [], protocol: "v2" },
        errors: { command: "Command is required" },
      });
      assert.equal(select(r).value, "v2");
    });
  });
});
