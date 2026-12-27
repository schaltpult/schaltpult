// "Add to chat" of VS Code against the real panel: what is added to the
// message, and what the user hears when there is no place for it.

import assert from "node:assert/strict";
import { loadHostPanel, startChat } from "./support/panelHostHarness.js";
import { MESSAGE_CAP } from "../src/client/composerSubmission.js";

type Harness = ReturnType<typeof loadHostPanel>;
const drafts = (h: Harness): unknown[] => h.posts.filter(post => post.t === "draft-recovered").map(post => post.text);

describe("Add to chat (VS Code)", () => {
  it("has no directory and adds nothing without a chat", () => {
    const h = loadHostPanel();
    try {
      assert.equal(h.panel.chatDirectory(), undefined);
      assert.equal(h.panel.addToMessage("@a.ts "), false);
      assert.deepEqual(drafts(h), []);
    } finally { h.dispose(); }
  });

  it("adds below the draft, and leaves the draft alone when the message would get too long", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      assert.equal(typeof h.panel.chatDirectory(), "string");
      await h.receive({ command: "chat/draft", chatId, text: "look at" });
      assert.equal(h.panel.addToMessage("@a.ts "), true);
      assert.deepEqual(drafts(h), ["look at\n\n@a.ts "]);
      assert.equal(h.panel.addToMessage("x".repeat(MESSAGE_CAP)), false);
      assert.equal(drafts(h).length, 1);
      assert.equal(h.panel.addToMessage("@b.ts "), true);
      assert.equal(drafts(h)[1], "look at\n\n@a.ts\n\n@b.ts ");
    } finally { h.dispose(); }
  });

  it("answers a new chat request with VS Code's own command", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/new-chat", chatId });
      assert.ok(h.commandCalls.some(call => call.command === "schaltpult.newConversation"));
    } finally { h.dispose(); }
  });

  it("adds nothing to a draft of the full length: the box can hold more than the host has", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/draft", chatId, text: `${"x".repeat(MESSAGE_CAP - 100)}${" ".repeat(100)}` });
      assert.equal(h.panel.addToMessage("@a.ts "), false);
      assert.deepEqual(drafts(h), []);
    } finally { h.dispose(); }
  });
});
