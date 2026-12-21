// Extracted from ./shellDuplicateTab.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 48-19 (TAB-03): the Duplicate tab action's DOM contract. The control is the
// third #chat-actions button, project-gated and never inside a card. Its
// busy/result states are covered in real Chromium by duplicate.spec.ts.

import assert from "node:assert/strict";
import { minimalContext, type Element } from "./support/fakeDom.js";
import { createShellFixture } from "./support/shellFixture.js";

type ShellLike = {
  regions: { chatActions: Element; duplicateTab: Element };
  setProject(label: { name: string; path: string } | undefined): void;
  dispose(): void;
};

const create = (): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike } => createShellFixture<ShellLike>();

const byId = (root: Element, id: string): Element | undefined => root.find(node => node.id === id);

describe("duplicate tab action", () => {
  it("is the third #chat-actions button: icon, hidden label and the exact accessible name and title", () => {
    const { shell } = create();
    const actions = shell.regions.chatActions;
    assert.equal(actions.children.length, 3);
    assert.equal(actions.children[0]!.id, "stop-chat");
    assert.equal(actions.children[1]!.id, "new-conversation");
    assert.equal(actions.children[2]!.id, "duplicate-tab");

    const duplicate = shell.regions.duplicateTab;
    assert.equal(duplicate.tag, "button");
    assert.equal((duplicate as unknown as { type: string }).type, "button");
    // R2-8 (F22): the visible label appears from 900px; below that it is
    // CSS-hidden and the icon, tooltip and accessible name carry the action.
    assert.equal(duplicate.children.length, 2);
    assert.equal(duplicate.children[0]!.tag, "svg", "the icon leads");
    assert.equal(duplicate.children[1]!.textContent, "Duplicate");
    assert.equal(duplicate.getAttribute("aria-label"), "Duplicate tab");
    assert.equal(duplicate.title, "Duplicate tab");
    assert.equal(duplicate.closest(".card"), null, "never inside a card");
  });
});
