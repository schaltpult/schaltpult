import assert from "node:assert/strict";
import { loadHostPanel, startChatted, activateChat, flushTwice, waitForValue } from "./support/panelHostHarness.js";
import { renderer } from "./support/fakeDom.js";

describe("native partial form replay", () => {
  it("replays each view's edits through the host without sharing them, and forgets settled forms", async () => {
    const a = loadHostPanel();
    const b = loadHostPanel(undefined, () => a.registry, { service: a.service });
    try {
      const chatId = await startChatted(a);
      await activateChat(b, chatId);
      const answer = a.toolsFor(chatId).mock.elicitationCreate({ mode: "form", sessionId: "s1", message: "Question", requestedSchema: { type: "object", properties: { note: { type: "string" } } } } as never);
      const card = await waitForValue(() => a.registry.get(chatId)!.chat.pendingInteractions().find(i => i.kind === "elicitation"));
      const attach = (h: typeof a) => {
        const dom = renderer(false);
        h.onPost(message => dom.receive(message));
        return dom;
      };
      let da = attach(a), db = attach(b);
      await a.receive({ command: "webview/ready" });
      await b.receive({ command: "webview/ready" });
      const field = (dom: typeof da) => {
        const input = dom.root.find(e => e.tag === "input" && e.dataset.fieldName === "note");
        assert.ok(input);
        return input;
      };
      for (const [h, dom, value] of [[a, da, "private A"], [b, db, "private B"]] as const) {
        const input = field(dom);
        input.value = value;
        input.dispatch("input");
        const message = dom.sent.filter(m => m.command === "chat/partial-form").at(-1);
        assert.ok(message);
        await h.receive(message);
      }
      da = attach(a); db = attach(b);
      await a.receive({ command: "webview/ready" });
      await b.receive({ command: "webview/ready" });
      assert.equal(field(da).value, "private A");
      assert.equal(field(db).value, "private B");
      await a.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "cancel" });
      assert.deepEqual(await answer, { action: "cancel" });
      await flushTwice();
      await a.receive({ command: "webview/ready" });
      await b.receive({ command: "webview/ready" });
      for (const h of [a, b]) {
        const last = h.posts.filter(p => p.t === "interactions" && p.chatId === chatId).at(-1);
        assert.deepEqual(last?.partialForms, {});
      }
    } finally { b.dispose(); a.dispose(); }
  });
});
