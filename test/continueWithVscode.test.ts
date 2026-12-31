// "Continue with another agent" in the VS Code panel: options, the new chat's
// draft, consent, and a failed start that returns to the source chat.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import {
  disposeHost,
  lastPost,
  lastView,
  loadHostPanel,
  postedMessages,
  startChat,
  waitForValue,
  type HostHarness,
} from "./support/panelHostHarness.js";

const CATALOG: CatalogEntry[] = [
  { name: "demo-agent", agentDefinition: { command: "mock", displayName: "Demo Agent" } },
  { name: "other-agent", agentDefinition: { command: "mock", displayName: "Other Agent" } },
];

async function sourceWithMessage(h: HostHarness): Promise<string> {
  const chatId = await startChat(h);
  await h.receive({ command: "chat/send", chatId, text: "hello from source" });
  await waitForValue(() => {
    const entry = h.registry.get(chatId);
    if (entry === undefined) return undefined;
    const hasUser = entry.chat.snapshot().items.some(item => item.type === "user");
    const idle = entry.chat.state().turn.phase === "idle";
    return hasUser && idle ? true : undefined;
  });
  return chatId;
}

describe("Continue with another agent (VS Code)", () => {
  it("answers the options with every other agent and its display name", async () => {
    const h = loadHostPanel(undefined, undefined, { catalog: CATALOG });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/continue-options", chatId });
      assert.deepEqual(lastPost(h, post => post.t === "continue-options"), {
        t: "continue-options",
        chatId,
        agents: [{ name: "other-agent", displayName: "Other Agent" }],
      });
    } finally {
      await disposeHost(h);
    }
  });

  it("opens a new chat with the other agent and puts the conversation into its draft", async () => {
    const h = loadHostPanel(undefined, undefined, { catalog: CATALOG });
    try {
      const sourceId = await sourceWithMessage(h);
      const sourceBefore = JSON.stringify(h.registry.get(sourceId)!.chat.snapshot().items);
      const before = h.posts.length;
      await h.receive({ command: "chat/continue-with", chatId: sourceId, agent: "other-agent", scope: "whole" });
      const shown = await waitForValue(() => {
        const post = h.posts.slice(before).find(p => p.t === "view" && p.view === "show-chat" && p.chatId !== sourceId);
        return post as { chatId?: string } | undefined;
      });
      const newId = String(shown.chatId);
      const draft = await waitForValue(() => h.posts.find(post => post.t === "draft-recovered" && post.chatId === newId));
      assert.equal(draft.source, "continue");
      assert.match(String(draft.text), /^# Demo Agent\n\n## You\n\nhello from source/);
      assert.ok(h.registry.get(sourceId), "the source chat stays open");
      assert.equal(h.registry.get(newId)?.agentName, "other-agent");
      assert.equal(JSON.stringify(h.registry.get(sourceId)!.chat.snapshot().items), sourceBefore, "the source transcript is unchanged");
      assert.equal(
        h.posts.some(post => post.t === "draft-recovered" && post.chatId === sourceId),
        false,
        "the source chat's draft is never touched",
      );
    } finally {
      await disposeHost(h);
    }
  });

  it("reports a chat without messages and starts nothing", async () => {
    const h = loadHostPanel(undefined, undefined, { catalog: CATALOG });
    try {
      const sourceId = await startChat(h);
      await h.receive({ command: "chat/continue-with", chatId: sourceId, agent: "other-agent", scope: "whole" });
      const message = postedMessages(h).find(entry => entry.code === "continue.no-messages");
      assert.ok(message, "the no-messages warning is raised");
      assert.deepEqual(message?.scope, { kind: "chat", chatId: sourceId });
      assert.equal(h.registry.all().length, 1);
    } finally {
      await disposeHost(h);
    }
  });

  it("asks for consent first; declining leaves the source chat as it was", async () => {
    let granted = true;
    const consent: ConsentStore = {
      has: () => granted,
      grant: () => { granted = true; },
      revoke: () => {},
      flush: async () => {},
    };
    const h = loadHostPanel(undefined, undefined, { catalog: CATALOG, consent });
    try {
      const sourceId = await sourceWithMessage(h);
      const sourceItems = h.registry.get(sourceId)!.chat.snapshot().items.length;
      granted = false;
      await h.receive({ command: "chat/continue-with", chatId: sourceId, agent: "other-agent", scope: "whole" });
      const card = lastPost(h, post => post.t === "view" && post.view === "consent");
      assert.ok(card, "a consent card is shown");
      assert.equal(h.registry.all().length, 1, "nothing starts before the answer");

      await h.receive({ command: "consent/decline", chatId: card.chatId });
      const view = lastView(h);
      assert.equal(view?.view, "show-chat");
      assert.equal(view?.chatId, sourceId);
      assert.equal(h.registry.all().length, 1);
      assert.equal(h.registry.get(sourceId)!.chat.snapshot().items.length, sourceItems);
      assert.equal(h.posts.some(post => post.t === "draft-recovered" && post.source === "continue"), false);
    } finally {
      await disposeHost(h);
    }
  });

  it("starts the new chat after consent is accepted", async () => {
    let granted = true;
    const consent: ConsentStore = {
      has: () => granted,
      grant: () => { granted = true; },
      revoke: () => {},
      flush: async () => {},
    };
    const h = loadHostPanel(undefined, undefined, { catalog: CATALOG, consent });
    try {
      const sourceId = await sourceWithMessage(h);
      granted = false;
      await h.receive({ command: "chat/continue-with", chatId: sourceId, agent: "other-agent", scope: "whole" });
      const card = lastPost(h, post => post.t === "view" && post.view === "consent");
      assert.ok(card);
      await h.receive({ command: "consent/accept", chatId: card.chatId });
      const newId = await waitForValue(() => {
        const entry = h.registry.all().find(candidate => candidate.chatId !== sourceId);
        return entry?.chatId;
      });
      const draft = await waitForValue(() => h.posts.find(post => post.t === "draft-recovered" && post.chatId === newId));
      assert.equal(draft.source, "continue");
      assert.match(String(draft.text), /hello from source/);
      assert.equal(granted, true);
      assert.ok(h.registry.get(sourceId));
    } finally {
      await disposeHost(h);
    }
  });

  it("a failed start raises the failure on the source chat and restores it", async () => {
    const h = loadHostPanel(undefined, undefined, {
      catalog: CATALOG,
      aggregateDeps: (chatIndex) => chatIndex === 1
        ? { initialize: async () => { throw new Error("boom"); } }
        : {},
    });
    try {
      const sourceId = await sourceWithMessage(h);
      await h.receive({ command: "chat/continue-with", chatId: sourceId, agent: "other-agent", scope: "whole" });
      const message = await waitForValue(() => postedMessages(h).find(entry => entry.code === "continue.failed"));
      assert.deepEqual(message.scope, { kind: "chat", chatId: sourceId });
      assert.equal(message.text, "Could not start the new chat: boom.");
      const view = await waitForValue(() => {
        const latest = lastView(h);
        return latest?.view === "show-chat" && latest.chatId === sourceId ? latest : undefined;
      });
      assert.equal(view.chatId, sourceId);
      assert.deepEqual(h.registry.all().map(entry => entry.chatId), [sourceId]);
      assert.equal(h.posts.some(post => post.t === "draft-recovered" && post.source === "continue"), false);
    } finally {
      await disposeHost(h);
    }
  });
});
