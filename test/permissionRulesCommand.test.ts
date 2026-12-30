// The VS Code list of "always allow" rules: seen in full, removed only by the
// Remove choice.

import assert from "node:assert/strict";
import type { PermissionRules } from "../src/chat/permissionRules.js";
import { loadWithVscodeStub } from "./support/vscodeStub.js";

type Item = { label: string; detail?: string };

describe("the permission rules command (VS Code)", () => {
  function load(picks: ((items: Item[]) => Item | undefined)[]) {
    const shown: Item[][] = [];
    const vscode = { window: { showQuickPick: async (items: Item[]) => { shown.push(items); return picks.shift()?.(items); } } };
    const path = require.resolve("../src/vscode/permissionRulesCommand.js");
    const module = loadWithVscodeStub({ api: vscode, bust: [path] }, () => require(path) as typeof import("../src/vscode/permissionRulesCommand.js"));
    return { shown, module };
  }
  function fakeRules() {
    const list = [{ id: "a", title: "This exact command", lines: ["Command: echo $(trash)", "Runs in: /ws"] }];
    const removed: string[] = [];
    const rules = {
      list: () => ({ rules: list }),
      remove: async (_project: string, id: string) => { removed.push(id); list.length = 0; return { rules: list }; },
    } as unknown as PermissionRules;
    return { rules, removed };
  }

  it("removes a rule only through Remove", async () => {
    const back = load([items => items[0], items => items[0], () => undefined]);
    const kept = fakeRules();
    await back.module.createPermissionRulesCommand(kept.rules)();
    assert.deepEqual(kept.removed, []);
    assert.equal(back.shown[1]![0]!.label, "Back", "the first choice changes nothing");
    assert.ok(back.shown[1]!.some(item => item.label === "Command: echo \\$(trash)"), "agent text draws no icon");

    const remove = load([items => items[0], items => items.find(item => item.label.endsWith("Remove"))]);
    const gone = fakeRules();
    await remove.module.createPermissionRulesCommand(gone.rules)();
    assert.deepEqual(gone.removed, ["a"]);
    assert.equal(remove.shown.at(-1)![0]!.label, "No rules in this project.");
  });
});
