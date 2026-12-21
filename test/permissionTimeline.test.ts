import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { renderer } from "./support/fakeDom.js";
import { loadHostPanel, startChat, flushTwice } from "./support/panelHostHarness.js";

describe("permission timeline chronology", () => {
  it("orders settled permissions sharing an anchor by registration, not settlement", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [{ type: "agent", id: "before", html: "Before" }, { type: "agent", id: "after", html: "After" }] });
    const card = (id: string, order: number) => ({ interactionId: id, interactionOrder: order, title: id, options: [], chosenOptionId: "allow", autoPicked: false, outcome: "answered", afterItemId: "before" });
    r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [card("second", 2), card("first", 1)] });
    const rows = r.root.find(e => e.dataset.role === "timeline")!.children;
    const index = (id: string) => rows.findIndex(e => e.querySelector(`[data-interaction-id="${id}"]`));
    assert.ok(index("first") >= 0 && index("first") < index("second"));
    assert.ok(index("second") < rows.findIndex(e => e.dataset.id === "after"));
  });

  it("orders mixed pending and settled interactions at the same anchor across replay", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    const items = [{ type: "agent", id: "before", html: "Before" }, { type: "agent", id: "after", html: "After" }];
    const pending = { kind: "permission", interactionId: "first", interactionOrder: 1, afterItemId: "before", title: "First", toolKind: "other", rawInput: "", locations: [], options: [] };
    const settled = { kind: "elicitation", interactionId: "second", interactionOrder: 2, afterItemId: "before", mode: "form", message: "Second", outcome: "cancelled" };
    const push = () => r.receive({ t: "interactions", chatId: "c", interactions: [pending], settled: [], settledElicitations: [settled] });
    const check = () => {
      const rows = r.root.find(e => e.dataset.role === "timeline")!.children;
      const index = (id: string) => rows.findIndex(e => e.querySelector(`[data-interaction-id="${id}"]`));
      assert.ok(index("first") >= 0 && index("first") < index("second"));
      assert.ok(index("second") < rows.findIndex(e => e.dataset.id === "after"));
    };
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items });
    push(); check();
    r.receive({ t: "snapshot", chatId: "c", rev: 2, items });
    push(); check();
  });

  it("places a pending permission before later transcript content", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [{ type: "agent", id: "before", html: "Before" }, { type: "agent", id: "after", html: "After" }] });
    r.receive({ t: "interactions", chatId: "c", interactions: [{ kind: "permission", interactionId: "p", interactionOrder: 1, afterItemId: "before", title: "Sandbox", toolKind: "other", rawInput: "", locations: [], options: [] }], settled: [] });
    const rows = r.root.find(e => e.dataset.role === "timeline")!.children;
    const card = rows.findIndex(e => e.querySelector('[data-interaction-id="p"]'));
    assert.ok(card >= 0 && card < rows.findIndex(e => e.dataset.id === "after"));
  });

  it("keeps answered permissions before later messages after subsequent pushes and replay", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    const before = { type: "agent", id: "before", html: "Before" };
    const after = { type: "agent", id: "after", html: "After" };
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [before] });
    const card = { interactionId: "p", title: "Sandbox", options: [], chosenOptionId: "allow", autoPicked: false, outcome: "answered", afterItemId: "before" };
    const push = () => r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [card] });
    push();
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: after } });
    push();
    const check = () => {
      const timeline = r.root.find(e => e.dataset.role === "timeline")!;
      const rows = timeline.children;
      assert.ok(rows.findIndex(e => e.querySelector('[data-interaction-id="p"]')) < rows.findIndex(e => e.dataset.id === "after"));
    };
    check();
    r.receive({ t: "snapshot", chatId: "c", rev: 3, items: [before, after] });
    push();
    check();
  });
});

it("captures the request position and preserves it on the permission audit record", async () => {
  const h = loadHostPanel(getMock => ({
    prompt: async () => {
      getMock().emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Before" } });
      await flushTwice();
      await getMock().requestPermission({ sessionId: "s1", toolCall: { toolCallId: "t", title: "Sandbox" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      return { stopReason: "end_turn" };
    },
  }));
  try {
    const chatId = await startChat(h);
    const chat = h.registry.get(chatId)!.chat;
    await h.receive({ command: "chat/send", chatId, text: "go" });
    await flushTwice();
    const card = chat.pendingInteractions()[0];
    assert.ok(card?.kind === "permission");
    const anchor = chat.snapshot().items.at(-1)!.id;
    assert.equal(card.afterItemId, anchor);
    assert.equal(typeof card.interactionOrder, "number");
    h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "After" } });
    await flushTwice();
    assert.notEqual(chat.snapshot().items.at(-1)!.id, anchor);
    await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId, optionId: "allow" });
    await flushTwice();
    assert.equal(chat.answeredPermissions()[0].afterItemId, anchor);
    assert.equal(chat.answeredPermissions()[0].interactionOrder, card.interactionOrder);
  } finally {
    await Promise.all(h.registry.all().map(e => e.chat.dispose()));
  }
});

it("reanchors a pending request when a definitely failed prompt removes its echo", async () => {
  let turn = 0;
  const h = loadHostPanel(getMock => ({ prompt: async () => {
    if (++turn === 1) {
      getMock().emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "History" } });
      return { stopReason: "end_turn" };
    }
    void getMock().requestPermission({ sessionId: "s1", toolCall: { toolCallId: "t", title: "Sandbox" }, options: [] });
    await flushTwice();
    // A definite pre-execution failure withdraws the echo (CR-05); an
    // uncertain one would keep it and no reanchor would be needed.
    throw new RequestError(-32602, "agent refused the prompt");
  } }));
  try {
    const chatId = await startChat(h);
    const chat = h.registry.get(chatId)!.chat;
    await h.receive({ command: "chat/send", chatId, text: "first" });
    await flushTwice();
    const previous = chat.snapshot().items.at(-1)!.id;
    await h.receive({ command: "chat/send", chatId, text: "second" });
    await flushTwice();
    assert.ok(chat.snapshot().items.some(item => item.id === previous));
    assert.equal(chat.pendingInteractions()[0]?.afterItemId, previous);
  } finally { await Promise.all(h.registry.all().map(e => e.chat.dispose())); }
});

it("repositions early interactions when their anchor is appended", () => {
  const r = renderer(false);
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
  r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [{ type: "agent", id: "before", html: "Before" }] });
  const card = (id: string, order: number) => ({ interactionId: id, interactionOrder: order, title: id, options: [], chosenOptionId: "allow", autoPicked: false, outcome: "answered", afterItemId: "anchor" });
  r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [card("second", 2), card("first", 1)] });
  r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "agent", id: "anchor", html: "Anchor" } } });
  r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "agent", id: "later", html: "Later" } } });
  const rows = r.root.find(e => e.dataset.role === "timeline")!.children;
  const index = (id: string) => rows.findIndex(e => e.querySelector(`[data-interaction-id="${id}"]`));
  assert.ok(rows.findIndex(e => e.dataset.id === "anchor") < index("first"));
  assert.ok(index("first") < index("second"));
  assert.ok(index("second") < rows.findIndex(e => e.dataset.id === "later"));
});
