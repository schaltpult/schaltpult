// Focused tests for the shared chat-mount harness: bridge ownership, JSON-cloned
// frames, manual timers, focus delivery and tracked disposal.

import assert from "node:assert/strict";
import {
  disposeChatMounts,
  mountChatViewHarness,
} from "./support/chatMountHarness.js";
import { minimalContext } from "./support/fakeDom.js";

const SHOW_CHAT = { t: "view", view: "show-chat", chatId: "c", cwd: "/ws" };
const ITEMS = Array.from({ length: 6 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));

describe("support/chatMountHarness", () => {
  afterEach(disposeChatMounts);

  it("primes the view and posts plain cloned frames through the bridge", () => {
    const harness = mountChatViewHarness({ prime: SHOW_CHAT });
    const input = harness.root.find((el) => el.dataset.role === "composer-input");
    assert.ok(input, "the primed view mounted its composer");
    input!.value = "hello";
    input!.dispatch("input");
    const draft = harness.sent.find((frame) => frame.command === "chat/draft");
    assert.deepEqual(draft, { command: "chat/draft", chatId: "c", text: "hello" });
    assert.equal(Object.getPrototypeOf(draft), Object.prototype, "cloned to the test realm");
    harness.dispose();
  });

  it("keeps clonePosts false for callers that inspect the raw VM frame", () => {
    const harness = mountChatViewHarness({ prime: SHOW_CHAT, clonePosts: false });
    const input = harness.root.find((el) => el.dataset.role === "composer-input")!;
    input.value = "x";
    input.dispatch("input");
    const draft = harness.sent.find((frame) => frame.command === "chat/draft")!;
    assert.notEqual(Object.getPrototypeOf(draft), Object.prototype);
    harness.dispose();
  });

  it("delivers host frames through the bridge subscription and through update", () => {
    const harness = mountChatViewHarness();
    harness.receive({ t: "view", view: "welcome", catalog: [] });
    assert.equal(harness.root.querySelector("[data-role='composer-input']"), undefined);
    harness.update(SHOW_CHAT);
    assert.ok(harness.root.querySelector("[data-role='composer-input']"), "update mounts the chat");
    harness.dispose();
  });

  it("runs manual timers only on demand and counts them until disposed", () => {
    const harness = mountChatViewHarness({
      manualTimers: true,
      capabilities: { viewportReports: true },
      prime: SHOW_CHAT,
    });
    harness.receive({ t: "snapshot", chatId: "c", rev: 1, items: ITEMS });
    const timeline = harness.root.querySelector("[data-role='timeline']")!;
    timeline.clientHeight = 50;
    timeline.scrollTop = 100;
    timeline.dispatch("scroll");
    assert.equal(harness.pendingTimers(), 1, "the trailing scroll idle is a manual timer");
    assert.deepEqual(harness.sent.filter((frame) => frame.command === "chat/anchor"), []);
    harness.runIdle();
    assert.equal(harness.pendingTimers(), 0);
    assert.equal(harness.sent.filter((frame) => frame.command === "chat/anchor").length, 1);
    harness.dispose();
  });

  it("lets configure adjust the fake DOM before loading the module", () => {
    const env = minimalContext();
    const harness = mountChatViewHarness({
      env,
      configure: (dom) => { dom.root.dataset.connection = "reconnecting"; },
    });
    harness.receive(SHOW_CHAT);
    assert.equal(harness.root.dataset.connection, "reconnecting");
    assert.equal(harness.document, env.document);
    harness.dispose();
  });

  it("exposes the bridge persisted state to the test", () => {
    const harness = mountChatViewHarness({ state: { composerHeight: 120 } });
    harness.receive(SHOW_CHAT);
    harness.receive({
      t: "view", view: "show-chat", chatId: "c", cwd: "/ws",
    });
    assert.equal(harness.state().composerHeight, 120);
    harness.dispose();
  });

  it("disposes idempotently and disposeChatMounts retires every tracked mount", () => {
    const first = mountChatViewHarness({ prime: SHOW_CHAT });
    const second = mountChatViewHarness({ prime: SHOW_CHAT });
    first.dispose();
    first.dispose();
    assert.equal(first.root.children.length, 0);
    assert.ok(second.root.children.length > 0);
    disposeChatMounts();
    assert.equal(second.root.children.length, 0, "the tracked mount was disposed too");
    disposeChatMounts();
  });
});
