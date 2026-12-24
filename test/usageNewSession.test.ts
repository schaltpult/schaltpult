// Repro: does a usage_update emitted during a NEW session's first prompt
// reach latestUsage/onSessionInfo? (demo-agent sends it right after the last
// agent_message_chunk, before the prompt response settles.)
import { strict as assert } from "node:assert";
import { describe, it } from "mocha";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

import { loadHostPanel, startChat, waitFor } from "./support/panelHostHarness.js";

describe("usage_update during a new session's live turn (panel-level)", () => {
  it("posts session-meta with the usage while the turn runs", async () => {
    const h = loadHostPanel((getMock) => ({
      prompt: async () => {
        const mock = getMock();
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Banana." },
        } as never);
        await new Promise<void>((resolve) => setImmediate(resolve));
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "usage_update",
          used: 84137,
          size: 1000000,
        } as never);
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { stopReason: "end_turn" as const };
      },
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    const meta = await waitFor(
      () =>
        [...h.posts]
          .reverse()
          .find((p) => p.t === "session-meta" && (p as { usage?: unknown }).usage !== undefined && (p as { usage?: unknown }).usage !== null) as
        | { usage?: unknown }
        | undefined,
    );
    assert.deepEqual(meta.usage, { used: 84137, size: 1000000 });
    assert.deepEqual(h.registry.get(chatId)!.chat.latestUsage(), { used: 84137, size: 1000000 });
  });
});
