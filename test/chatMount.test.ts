import * as assert from "node:assert/strict";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { Element } from "./support/fakeDom";

describe("chat mount", () => {
  afterEach(disposeChatMounts);

  it("isolates mount updates and ignores messages after disposal", () => {
    const roots = [new Element("div"), new Element("div")];
    const mounts = roots.map(root => mountChatViewHarness({ root }));
    mounts[0]!.receive({ t: "view", view: "welcome", catalog: [] });
    // Each mount owns a message bar (the last child of its root) next to the view.
    assert.equal(roots[0]!.children.length, 2);
    assert.equal(roots[0]!.children[1]!.dataset.role, "message-bar", "the bar is the last child");
    assert.equal(roots[1]!.children.length, 1);
    mounts[0]!.dispose();
    mounts[0]!.dispose();
    mounts[0]!.view.update({ t: "view", view: "welcome", catalog: [] });
    assert.equal(roots[0]!.children.length, 0);
    assert.equal(mounts[0]!.unsubscribed(), 1);
    mounts[1]!.dispose();
  });
});
