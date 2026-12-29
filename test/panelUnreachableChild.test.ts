// RQ9: the panel answers a presentation of a vanished child with the same
// navigable unreachable child view the server posts (R-round decision, section
// 10), never a silent return. Reload replay is the panel path that reaches
// presentChild for a child that left the tree while displayed.

import assert from "node:assert/strict";
import { flushTwice, loadHostPanel, startChat, waitForValue, waitUntil } from "./support/panelHostHarness.js";

describe("panel presentChild: a vanished child is unreachable", function () {
  this.timeout(60_000);

  it("posts the unreachable show-child frame and banner, and no snapshot of a missing node", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "root turn" });
      await waitUntil(() => tools.mock.received.prompt.length === 1 ? true : undefined);
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
      const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
      assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
      await flushTwice();

      // The child leaves the tree while it is displayed.
      h.overrideChat(chatId, {
        childNodes: () => [],
        subagentTree: () => ({ rootChatId: chatId, groups: [] }),
      });

      const from = h.posts.length;
      h.reResolve();
      await flushTwice();
      const posted = h.posts.slice(from);

      const shown = posted.find(p => p.t === "view" && p.view === "show-child");
      assert.ok(shown !== undefined && shown.t === "view" && shown.view === "show-child", "a show-child frame was posted");
      assert.equal(shown.chatId, chatId);
      assert.equal(shown.childId, childId);
      assert.equal(shown.unavailable, true);
      assert.equal(shown.historical, true);
      assert.equal(shown.cancelPermitted, false);
      assert.equal(shown.cancelPending, false);
      assert.equal(shown.designation, "Subagent");
      assert.equal(shown.pinnedNotice, "");
      assert.equal(shown.usage, null);
      assert.equal(shown.draft, null);
      assert.deepEqual(shown.dirs, {});
      assert.ok(Array.isArray(shown.breadcrumb) && shown.breadcrumb.length === 1, "the root is the one breadcrumb entry");
      assert.equal(Object.entries(shown.breadcrumb[0] as object).find(([k]) => k === "chatId")?.[1], chatId);

      const recovery = posted.find(p => p.t === "child-recovery");
      assert.ok(recovery !== undefined && recovery.t === "child-recovery", "the unreachable banner was posted");
      assert.equal(recovery.kind, "unreachable");
      assert.equal(recovery.chatId, chatId);
      assert.equal(recovery.childId, childId);
      assert.equal(recovery.text, "This subagent view cannot be shown. Open an ancestor to continue.");

      assert.equal(posted.some(p => p.t === "snapshot" && p.chatId === chatId && p.childId === childId), false, "no snapshot of a missing node");
    } finally {
      h.dispose();
    }
  });
});
