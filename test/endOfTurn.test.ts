// 05-05 Task 1 (UI-04): distinct end-of-turn notices for non-end_turn
// stopReasons, driven through the real aggregate + panel via the host harness.

import assert from "node:assert/strict";
import { loadHostPanel, startChat, flushTwice } from "./support/panelHostHarness.js";
import type { PromptResponse } from "@agentclientprotocol/sdk/unstable";

function noticePosts(posts: Record<string, unknown>[]): { text: string; tone?: string }[] {
  return posts
    .filter((p) => p.t === "op" && ((p.op as { item?: { type?: string } }).item?.type) === "notice")
    .map((p) => { const i = (p.op as { item: { text: string; tone?: string } }).item; return { text: i.text, ...(i.tone !== undefined ? { tone: i.tone } : {}) }; });
}

async function chatWithStopReason(stopReason: string): Promise<{ text: string; tone?: string }[]> {
  const h = loadHostPanel(() => ({
    prompt: (): PromptResponse => ({ stopReason: stopReason as PromptResponse["stopReason"] }),
  }));
  const chatId = await startChat(h);
  await h.receive({ command: "chat/send", chatId, text: "hello" });
  await flushTwice();
  return noticePosts(h.posts);
}

describe("end of turn", () => {
  it("refusal → distinct destructive-toned notice", async () => {
    const notices = await chatWithStopReason("refusal");
    assert.deepEqual(notices, [{ text: "Turn ended: the agent declined this request.", tone: "error" }]);
  });

  it("max_tokens → warning-toned notice", async () => {
    const notices = await chatWithStopReason("max_tokens");
    assert.deepEqual(notices, [{ text: "Turn ended: token limit reached.", tone: "warning" }]);
  });

  it("end_turn → no notice row", async () => {
    const notices = await chatWithStopReason("end_turn");
    assert.deepEqual(notices, [], "no end-of-turn notice for a normal finish");
  });

  it("cancelled → the existing cancelled notice, unchanged", async () => {
    const notices = await chatWithStopReason("cancelled");
    assert.deepEqual(notices, [{ text: "turn cancelled" }]);
  });

  it("notices are part of the snapshot (survive replay)", async () => {
    const h = loadHostPanel(() => ({
      prompt: (): PromptResponse => ({ stopReason: "refusal" as PromptResponse["stopReason"] }),
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    await flushTwice();
    const snap = h.registry.get(chatId)!.chat.snapshot();
    const notice = snap.items.find((i) => i.type === "notice");
    assert.ok(notice, "notice is a snapshot row");
    assert.equal((notice as { text: string }).text, "Turn ended: the agent declined this request.");
  });
});
