import assert from "node:assert/strict";
import { loadHostPanel, startChat, flushTwice } from "./support/panelHostHarness.js";
import { renderer, textOf } from "./support/fakeDom.js";

describe("question timeline chronology", () => {
  for (const afterItemId of ["before"]) {
    it(`keeps pending and cancelled questions before newer messages (anchor ${afterItemId})`, () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "Agent", sessionOptions: { source: "none" } });
      const items = afterItemId === null ? [] : [{ type: "agent", id: "before", html: "Earlier" }];
      r.receive({ t: "snapshot", chatId: "c", rev: 1, items });
      const card = { kind: "elicitation", interactionId: "q", mode: "form", message: "Release runner?", fields: [], afterItemId };
      const push = (settled: boolean) => r.receive({ t: "interactions", chatId: "c", interactions: settled ? [] : [card], settled: [], settledElicitations: settled ? [{ ...card, outcome: "cancelled" }] : [] });
      push(false);
      const timeline = r.root.find(e => e.dataset.role === "timeline")!;
      const question = () => r.root.find(e => e.dataset.interactionId === "q")!;
      assert.ok(timeline.contains(question()), "pending question scrolls in the conversation");
      r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "agent", id: "later", html: "Later" } } });
      push(true);
      push(true);
      const check = () => {
        const rows = timeline.children;
        const q = rows.findIndex(e => e.contains(question()));
        assert.ok(q >= 0 && q < rows.findIndex(e => e.dataset.id === "later"), "cancelled question remains before later conversation");
        assert.ok(textOf(question()).includes("Cancelled"));
        assert.equal(timeline.querySelectorAll('[data-interaction-id="q"]').length, 1);
      };
      check();
      r.receive({ t: "snapshot", chatId: "c", rev: 3, items: [...items, { type: "agent", id: "later", html: "Later" }] });
      push(true);
      check();
    });
  }
});

describe("question timeline anchoring", () => {
  it("places a question whose anchor is not mounted after the last row, not at the top", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({
      t: "snapshot", chatId: "c", rev: 1, items: [
        { type: "agent", id: "a", html: "A" },
        { type: "agent", id: "b", html: "B" },
        { type: "agent", id: "c", html: "C" },
      ],
    });
    const card = { kind: "elicitation", interactionId: "q", mode: "form", message: "Question?", fields: [], afterItemId: "missing" };
    r.receive({ t: "interactions", chatId: "c", interactions: [card], settled: [], settledElicitations: [] });
    const timeline = r.root.find(e => e.dataset.role === "timeline")!;
    assert.deepEqual(
      timeline.children.map(e => e.dataset.id ?? e.children[0]?.dataset.interactionId),
      ["a", "b", "c", "q"],
    );
  });

  it("honours interactionOrder among questions sharing an unmounted anchor", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({
      t: "snapshot", chatId: "c", rev: 1, items: [
        { type: "agent", id: "a", html: "A" },
        { type: "agent", id: "b", html: "B" },
        { type: "agent", id: "c", html: "C" },
      ],
    });
    const settledElicitations = [
      { kind: "elicitation", interactionId: "q2", mode: "url", message: "Second", url: "https://example.com", afterItemId: "missing", interactionOrder: 2, outcome: "cancelled" },
      { kind: "elicitation", interactionId: "q1", mode: "url", message: "First", url: "https://example.com", afterItemId: "missing", interactionOrder: 1, outcome: "cancelled" },
    ];
    r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [], settledElicitations });
    const timeline = r.root.find(e => e.dataset.role === "timeline")!;
    assert.deepEqual(
      timeline.children.map(e => e.dataset.id ?? e.children[0]?.dataset.interactionId),
      ["a", "b", "c", "q1", "q2"],
    );
  });

  it("repositions a question after its anchor when the anchor mounts later", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({
      t: "snapshot", chatId: "c", rev: 1, items: [
        { type: "agent", id: "a", html: "A" },
        { type: "agent", id: "b", html: "B" },
        { type: "agent", id: "c", html: "C" },
      ],
    });
    const card = { kind: "elicitation", interactionId: "q", mode: "form", message: "Question?", fields: [], afterItemId: "later" };
    r.receive({ t: "interactions", chatId: "c", interactions: [card], settled: [], settledElicitations: [] });
    const timeline = r.root.find(e => e.dataset.role === "timeline")!;
    const order = () => timeline.children.map(e => e.dataset.id ?? e.children[0]?.dataset.interactionId);
    assert.deepEqual(order(), ["a", "b", "c", "q"]);
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "agent", id: "later", html: "Later" } } });
    assert.deepEqual(order(), ["a", "b", "c", "later", "q"]);
  });

  it("keeps a hidden-tool question at the end and after the tool once the tool is shown", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" },
      displayDefaults: { reasoningMode: "auto", toolMode: "hide" },
    });
    r.receive({
      t: "snapshot", chatId: "c", rev: 1, items: [
        { type: "agent", id: "a", html: "A" },
        { type: "tool", id: "t1", toolCallId: "tc-t1", title: "Tool t1", kind: "bash", status: "done", html: "<p>out</p>" },
        { type: "agent", id: "c", html: "C" },
      ],
    });
    const card = { kind: "elicitation", interactionId: "q", mode: "form", message: "Question?", fields: [], afterItemId: "t1" };
    r.receive({ t: "interactions", chatId: "c", interactions: [card], settled: [], settledElicitations: [] });
    const timeline = r.root.find(e => e.dataset.role === "timeline")!;
    const order = () => timeline.children.filter(e => e.dataset.role !== "turn-receipt").map(e => e.dataset.id ?? e.children[0]?.dataset.interactionId);
    assert.deepEqual(order(), ["a", "c", "q"]);
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: null, displayDefaults: { reasoningMode: "auto", toolMode: "show" } });
    assert.deepEqual(order(), ["a", "c", "t1", "q"]);
  });
});

for (const withHistory of [false]) {
  it(`captures and preserves the host question anchor (history ${withHistory})`, async () => {
    let afterItemId: string | null = null;
    const h = loadHostPanel(getMock => ({
      prompt: async () => {
        const chat = h.registry.all()[0].chat;
        getMock().emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Before question" } });
        await flushTwice();
        afterItemId = chat.snapshot().items.at(-1)?.id ?? null;
        await getMock().elicitationCreate({ mode: "form", sessionId: "s1", message: "Release runner?", requestedSchema: { type: "object", properties: {} } } as never);
        return { stopReason: "end_turn" };
      },
    }));
    try {
      const chatId = await startChat(h);
      const chat = h.registry.get(chatId)!.chat;
      if (withHistory) chat.appendNotice("Earlier");
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await flushTwice();
      const card = chat.pendingInteractions()[0];
      assert.ok(card?.kind === "elicitation");
      assert.equal(card.afterItemId, afterItemId);
      const pushed = h.posts.filter(p => p.t === "interactions").at(-1) as { interactions: { afterItemId?: string | null }[] };
      assert.equal(pushed.interactions[0].afterItemId, afterItemId);
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "After question" } });
      await flushTwice();
      assert.notEqual(chat.snapshot().items.at(-1)?.id, afterItemId, "later chunks start a new row after the question");
      chat.appendNotice("Later");
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "cancel" });
      await flushTwice();
      assert.equal(chat.answeredElicitations()[0].afterItemId, afterItemId);
    } finally {
      await Promise.all(h.registry.all().map(e => e.chat.dispose()));
    }
  });
}

describe("question snapshot reconstruction", () => {
  for (const outcome of ["cancelled"]) {
    it(`places a first-seen ${outcome} audit card between surrounding messages`, () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
      r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [{ type: "agent", id: "before", html: "Before" }, { type: "agent", id: "after", html: "After" }] });
      const settledElicitations = ["q1", "q2"].map(interactionId => ({ kind: "elicitation", interactionId, mode: "url", message: "Question", url: "https://example.com", afterItemId: "before", outcome }));
      const push = () => r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [], settledElicitations });
      push();
      push();
      const timeline = r.root.find(e => e.dataset.role === "timeline")!;
      assert.deepEqual(timeline.children.map(e => e.dataset.id ?? e.children[0]?.dataset.interactionId), ["before", "q1", "q2", "after"]);
      r.receive({ t: "view", view: "show-chat", chatId: "other", cwd: "/ws", sessionOptions: { source: "none" } });
      push();
      assert.equal(r.root.find(e => e.dataset.interactionId === "q1"), undefined, "other chats ignore stale question pushes");
    });
  }

  it("keeps the card of an answered question while its content stays", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [{ type: "agent", id: "a", html: "A" }] });
    const question = { kind: "elicitation", interactionId: "q", mode: "url", message: "Go", url: "https://example.com", elicitationId: "e", afterItemId: "a", outcome: "accept" };
    const push = (extra: object) => r.receive({ t: "interactions", chatId: "c", interactions: [], settled: [], settledElicitations: [{ ...question, ...extra }] });
    const card = () => r.root.find(e => e.dataset.interactionId === "q")!;
    push({});
    const first = card();
    push({});
    assert.equal(card(), first);
    push({ finished: true });
    assert.notEqual(card(), first);
    assert.match(textOf(card()), /Interaction finished/);
  });
});
