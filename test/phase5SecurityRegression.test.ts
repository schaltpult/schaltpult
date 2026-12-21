import assert from "node:assert/strict";
import { flushTwice, loadHostPanel, startChat } from "./support/panelHostHarness.js";

describe("Phase 5 security invariants", () => {
  const harnesses: ReturnType<typeof loadHostPanel>[] = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).flatMap(h => h.registry.all().map(e => e.chat.dispose())));
  });
  async function fixture(params: Record<string, unknown>, openExternal?: ((url: string) => Promise<boolean | void>) | { state: "unavailable" }) {
    const answers: unknown[] = [];
    const errors: unknown[] = [];
    const h = loadHostPanel(() => ({}), undefined, { openExternal });
    harnesses.push(h);
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "ready" });
    const pending = h.toolsFor(chatId).mock.elicitationCreate({ requestId: "request-scope", elicitationId: "elicitation", ...params } as never)
      .then(a => answers.push(a), e => errors.push(e));
    await flushTwice();
    const card = h.registry.get(chatId)!.chat.pendingInteractions!()[0];
    return { h, chatId, card, answers, errors, pending };
  }
  it("rejects a foreign session before registering", async () => {
    const f = await fixture({ mode: "form", message: "ask", sessionId: "foreign", requestedSchema: { properties: {} } });
    assert.equal(f.card, undefined);
    await f.pending;
    assert.equal(f.errors.length, 1);
    assert.equal((f.errors[0] as { code: number }).code, -32602);
  });
  it("validates missing form content against required fields", async () => {
    const f = await fixture({ mode: "form", message: "ask", sessionId: "s1", requestedSchema: { required: ["name"], properties: { name: { type: "string" } } } });
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "accept" });
    await f.pending;
    assert.deepEqual(f.answers, [{ action: "cancel" }]);
  });
  it("accepts a request-scoped empty form with rebuilt empty content", async () => {
    const f = await fixture({ mode: "form", message: "ask", requestedSchema: { properties: {} } });
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "accept" });
    await f.pending;
    assert.deepEqual(f.answers, [{ action: "accept", content: {} }]);
  });
  for (const content of [undefined, { rogue: "value" }]) it(`blocks generic URL acceptance (${String(content)})`, async () => {
    const f = await fixture({ mode: "url", message: "ask", url: "https://example.com" });
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "accept", content });
    assert.equal(f.answers.length, 0);
    assert.equal(f.h.registry.get(f.chatId)!.chat.pendingInteractions!().length, 1);
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "cancel" });
    await f.pending;
  });
  for (const [name, open] of [
    ["unavailable", { state: "unavailable" }],
    ["undefined", async () => undefined],
    ["false", async () => false],
    ["rejection", async () => { throw new Error("opener failed"); }],
  ] as const) it(`does not accept an opener ${name}`, async () => {
    const f = await fixture({ mode: "url", message: "ask", url: "https://example.com" }, open);
    await f.h.receive({ command: "chat/url-open", chatId: f.chatId, interactionId: f.card.interactionId });
    assert.equal(f.answers.length, 0);
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "cancel" });
    await f.pending;
  });
  it("rebuilds valid primitives and drops rogue keys", async () => {
    const f = await fixture({ mode: "form", message: "ask", sessionId: "s1", requestedSchema: { required: ["name"], properties: { name: { type: "string" }, count: { type: "number" }, enabled: { type: "boolean" } } } });
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "accept", content: { name: "hello", count: 3, enabled: false, rogue: "ignore" } });
    await f.pending;
    assert.deepEqual(f.answers, [{ action: "accept", content: { name: "hello", count: 3, enabled: false } }]);
  });
  for (const action of ["decline", "cancel"] as const) it(`allows URL ${action} without opening`, async () => {
    let opens = 0;
    const f = await fixture({ mode: "url", message: "ask", url: "https://example.com" }, async () => { opens++; return true; });
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action });
    await f.pending;
    assert.deepEqual(f.answers, [{ action }]);
    assert.equal(opens, 0);
  });
  for (const action of ["accept", "decline"] as const) it(`blocks unsupported mode ${action}; cancel remains available`, async () => {
    const f = await fixture({ mode: "_future", message: "ask" });
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action });
    assert.equal(f.answers.length, 0);
    assert.equal(f.h.registry.get(f.chatId)!.chat.pendingInteractions!().length, 1);
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "cancel" });
    await f.pending;
    assert.deepEqual(f.answers, [{ action: "cancel" }]);
  });
  it("never opens a non-http URL", async () => {
    let opens = 0;
    const f = await fixture({ mode: "url", message: "ask", url: "file:///host/file" }, async () => { opens++; return true; });
    await f.h.receive({ command: "chat/url-open", chatId: f.chatId, interactionId: f.card.interactionId });
    assert.equal(opens, 0);
    assert.equal(f.answers.length, 0);
    await f.h.receive({ command: "chat/elicitation-answer", chatId: f.chatId, interactionId: f.card.interactionId, action: "cancel" });
    await f.pending;
  });
  it("accepts a URL only after successful captured-URL opening", async () => {
    const urls: string[] = [];
    const f = await fixture({ mode: "url", message: "ask", url: "https://example.com/captured" }, async (url: string) => { urls.push(url); return true; });
    await f.h.receive({ command: "chat/url-open", chatId: f.chatId, interactionId: f.card.interactionId });
    await f.pending;
    assert.deepEqual(f.answers, [{ action: "accept" }]);
    assert.deepEqual(urls, ["https://example.com/captured"]);
  });

});
