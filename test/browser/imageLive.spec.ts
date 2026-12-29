// 15-02 (IMG-01 live path): the real host controller (compiled
// panelHostHarness: real panel + registry + aggregate + reducer) wired to the
// REAL compiled webview in Chromium — image blocks in both
// agent_message_chunk and user_message_chunk render as inline
// img.image-frame that actually decodes (naturalWidth > 0). The blocks are
// delivered through toolsFor().deliver (the connection seam); the mock-agent
// fixture corpus (test/mocks/agent.ts) is owned by 15-04.
import { expect, test } from "./support/fixtures.js";
import { startBrowserChat } from "./support/backgroundHostHarness.js";
import { PNG_70_B64 } from "./support/clipboardFixtures.js";

const imageChunk = (kind: "agent_message_chunk" | "user_message_chunk", messageId: string) => ({
  sessionUpdate: kind,
  messageId,
  content: { type: "image" as const, data: PNG_70_B64, mimeType: "image/png" },
});

test("live message path: image blocks in both chunk kinds render inline and decode", async ({ backgroundHost: host }) => {
    const chatId = await startBrowserChat(host);
    // A session must exist before agent updates route (chat/send spawns it
    // through the real composer → panel → aggregate path).
    const input = host.chat.page.locator("[data-role='composer-input']");
    await input.fill("show me an image");
    await input.press("Enter");
    await host.settle();
    // Deliver through the real per-chat agent connection (reducer → post → webview).
    host.h.toolsFor(chatId).deliver({ sessionId: "s1", update: imageChunk("agent_message_chunk", "a1") });
    host.h.toolsFor(chatId).deliver({ sessionId: "s1", update: imageChunk("user_message_chunk", "u1") });
    await host.settle();
    await host.pump();

    const imgs = host.chat.page.locator("[data-role='timeline'] .row.image img.image-frame");
    await expect(imgs).toHaveCount(2);
    await expect
      .poll(
        () => imgs.evaluateAll((els) => els.map((el) => (el as HTMLImageElement).naturalWidth)),
        { message: "both live-path images decode in the real webview" },
      )
      .toEqual([1, 1]);
    expect(host.chat.pageErrors(), host.chat.pageErrors().join("\n")).toEqual([]);
});
