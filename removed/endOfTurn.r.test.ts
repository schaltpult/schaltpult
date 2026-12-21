// Extracted from ./endOfTurn.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

  it("max_turn_requests → warning-toned notice", async () => {
    const notices = await chatWithStopReason("max_turn_requests");
    assert.deepEqual(notices, [{ text: "Turn ended: tool-call limit reached.", tone: "warning" }]);
  });
});
