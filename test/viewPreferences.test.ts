// W-03: disclosure preferences are keyed by transcript scope — the root and a
// child both number their items from 1, so `thought-1` must not collide.

import assert from "node:assert/strict";
import { ViewPreferences, type DisclosureKey } from "../src/webview/viewPreferences.js";

describe("view preferences disclosure scope (W-03)", () => {
  it("a root and a child thought-1 choice do not bleed across transcripts", () => {
    const prefs = new ViewPreferences();
    const root: DisclosureKey = { chatId: "c", itemId: "thought-1", kind: "thought", scope: "root" };
    const childKey: DisclosureKey = { chatId: "c", itemId: "thought-1", kind: "thought", scope: "child-1" };

    prefs.setExplicit(root, false);
    assert.equal(prefs.isOpen(root), false);
    assert.equal(prefs.hasExplicitChoice(childKey), false, "the child has no choice yet");

    prefs.setExplicit(childKey, true);
    assert.equal(prefs.isOpen(childKey), true);
    assert.equal(prefs.isOpen(root), false, "the root choice is untouched");

    prefs.setDefault(childKey, false);
    assert.equal(prefs.isOpen(childKey), true, "a default never overrides an explicit child choice");
  });
});
