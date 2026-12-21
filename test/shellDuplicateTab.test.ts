// 48-19 (TAB-03): the Duplicate tab action's DOM contract. The control is the
// third #chat-actions button, project-gated and never inside a card. Its
// busy/result states are covered in real Chromium by duplicate.spec.ts.

import assert from "node:assert/strict";
import { minimalContext, type Element } from "./support/fakeDom.js";
import { createShellFixture } from "./support/shellFixture.js";

type ShellLike = {
  regions: { chatActions: Element; duplicateTab: Element };
  setProject(label: { name: string; path: string } | undefined): void;
  setSelection(selection: { t: "conversation"; chatId: string } | { t: "none" } | undefined, title?: string): void;
  showSurface(surface: "launcher" | "empty" | "chat"): void;
  dispose(): void;
};

const create = (): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike } => createShellFixture<ShellLike>();

const byId = (root: Element, id: string): Element | undefined => root.find(node => node.id === id);

describe("duplicate tab action", () => {

  it("is hidden without a project or conversation, and while the launcher is shown", () => {
    const { shell } = create();
    assert.equal(shell.regions.duplicateTab.hidden, true);
    shell.setProject({ name: "demo", path: "/workspace/demo" });
    assert.equal(shell.regions.duplicateTab.hidden, true, "a project alone selects no conversation");
    shell.setSelection({ t: "conversation", chatId: "c1" });
    assert.equal(shell.regions.duplicateTab.hidden, false);
    shell.showSurface("launcher");
    assert.equal(shell.regions.duplicateTab.hidden, true, "the launcher hides Duplicate");
    shell.showSurface("chat");
    assert.equal(shell.regions.duplicateTab.hidden, false, "a shown conversation restores Duplicate");
    shell.setSelection({ t: "none" });
    assert.equal(shell.regions.duplicateTab.hidden, true, "no conversation hides Duplicate");
    shell.setSelection({ t: "conversation", chatId: "c1" });
    shell.setProject(undefined);
    assert.equal(shell.regions.duplicateTab.hidden, true);
  });
});
