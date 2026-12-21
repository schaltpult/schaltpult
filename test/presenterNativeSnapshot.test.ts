import assert from "node:assert/strict";
import { loadHostPanel, startChatted, flushTwice, activateChat } from "./support/panelHostHarness.js";

describe("native snapshot delivery", () => {
  it("keeps two panels on different chats when registry focus changes", async () => {
    const a = loadHostPanel();
    const b = loadHostPanel(undefined, () => a.registry, { service: a.service });
    try {
      const first = await startChatted(a);
      const second = await startChatted(a);
      await activateChat(a, first);
      await activateChat(b, second);
      await a.receive({ command: "chat/draft", chatId: first, text: "first draft" });
      await b.receive({ command: "chat/draft", chatId: second, text: "second draft" });
      const startA = a.posts.length;
      const startB = b.posts.length;
      a.toolsFor(first).deliver({ sessionId: "s1", update: {
        sessionUpdate: "agent_message_chunk", messageId: "first-live", content: { type: "text", text: "first" },
      } });
      a.toolsFor(second).deliver({ sessionId: "s1", update: {
        sessionUpdate: "agent_message_chunk", messageId: "second-live", content: { type: "text", text: "second" },
      } });
      await flushTwice();
      assert.deepEqual(a.posts.slice(startA).filter((p) => p.t === "op").map((p) => p.chatId), [first]);
      assert.deepEqual(b.posts.slice(startB).filter((p) => p.t === "op").map((p) => p.chatId), [second]);
      await a.receive({ command: "webview/ready" });
      await b.receive({ command: "webview/ready" });
      const viewA = a.posts.slice(startA).find((p) => p.t === "view" && p.view === "show-chat");
      const viewB = b.posts.slice(startB).find((p) => p.t === "view" && p.view === "show-chat");
      assert.equal(viewA?.chatId, first);
      assert.equal(viewA?.draft, "first draft");
      assert.equal(viewB?.chatId, second);
      assert.equal(viewB?.draft, "second draft");
    } finally { b.dispose(); a.dispose(); }
  });
  it("posts a reentrant live operation after its snapshot", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      await flushTwice();
      let triggered = false;
      h.onPost((message) => {
        if (message.t !== "snapshot" || message.chatId !== chatId || triggered) return;
        triggered = true;
        const count = h.posts.length;
        h.toolsFor(chatId).deliver({ sessionId: "s1", update: {
          sessionUpdate: "agent_message_chunk", messageId: "reentrant", content: { type: "text", text: "reentrant output" },
        } });
        assert.equal(h.posts.slice(count).filter((post) => post.t === "op").length, 0);
      });
      const start = h.posts.length;
      await h.receive({ command: "webview/ready" });
      await flushTwice();
      const posts = h.posts.slice(start);
      const snapshotIndex = posts.findIndex((message) => message.t === "snapshot" && message.chatId === chatId);
      const snapshot = posts[snapshotIndex];
      const operations = posts.slice(snapshotIndex + 1).filter((message) => message.t === "op" && message.chatId === chatId);
      assert.ok(triggered && snapshot);
      assert.equal(operations.length, 1);
      assert.ok((operations[0]!.rev as number) > (snapshot.rev as number));
    } finally { h.dispose(); }
  });
  it("isolates native drafts and delivery while sharing chat facts", async () => {
    const a = loadHostPanel();
    const b = loadHostPanel(undefined, () => a.registry, { service: a.service });
    try {
      const chatId = await startChatted(a);
      await activateChat(b, chatId);
      await a.receive({ command: "chat/draft", chatId, text: "private A" });
      await b.receive({ command: "chat/draft", chatId, text: "private B" });
      const startA = a.posts.length;
      const startB = b.posts.length;
      await a.receive({ command: "webview/ready" });
      await b.receive({ command: "webview/ready" });
      const viewA = a.posts.slice(startA).find((p) => p.t === "view" && p.view === "show-chat");
      const viewB = b.posts.slice(startB).find((p) => p.t === "view" && p.view === "show-chat");
      assert.equal(viewA?.draft, "private A");
      assert.equal(viewB?.draft, "private B");
      const beforeA = a.posts.length;
      const beforeB = b.posts.length;
      a.toolsFor(chatId).deliver({ sessionId: "s1", update: {
        sessionUpdate: "agent_message_chunk", messageId: "shared", content: { type: "text", text: "shared" },
      } });
      await flushTwice();
      assert.equal(a.posts.slice(beforeA).filter((p) => p.t === "op" && p.chatId === chatId).length, 1);
      assert.equal(b.posts.slice(beforeB).filter((p) => p.t === "op" && p.chatId === chatId).length, 1);
    } finally { b.dispose(); a.dispose(); }
  });

});
