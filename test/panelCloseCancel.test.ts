// T-2: both Keep paths (the chat intent and the overview action) withdraw the
// shared stop decision; a late close-stop must then be stale and close nothing.
import assert from "node:assert/strict";
import { captureChatStop } from "../src/application/stopGuard.js";
import { panelCloseFixture } from "./support/panelCloseFixture.js";
import { fakeChat } from "./support/fakeChat.js";

describe("panel close cancel decision (T-2)", () => {
  it("close request -> overview Keep clears the stop guard and a late close-stop does not close", async () => {
    const chatId = "chat-1";
    const chat = fakeChat({
      state: () => ({
        background: [],
        lifecycle: { phase: "ready" },
        turn: { phase: "idle" },
        binding: { state: "established", sessionId: "s", intent: { kind: "first-send" } },
        sendNowOffered: false,
        sendNowDefault: false,
        turnIdentity: { status: "absent" },
      }),
      turnIdentity: () => ({ status: "absent" as const }),
      connectionIdentity: () => ({ chatId, generation: 0 }),
      pendingInteractions: () => [],
      queuedProjection: () => ({ count: 0, items: [] }),
    });
    let pendingClose: string | undefined;
    let closed = 0;
    const view = "show-chat";
    const coordinator = {
      pendingCloseChatId: () => pendingClose,
      requestClose: () => {
        pendingClose = chatId;
        return "confirm" as const;
      },
      settleCloseConfirmation: (id: string) => {
        if (pendingClose === id) pendingClose = undefined;
      },
      beginStopping: () => true,
      navigationGeneration: () => 0,
      neighborAfter: () => undefined,
      retire: () => { closed += 1; },
      selectAfterClose: () => undefined,
    };
    const base = panelCloseFixture({
      chatId,
      chat,
      coordinator,
      focusedChatId: chatId,
      uiChatId: chatId,
      uiView: view,
      display: { draftOf: () => "" },
      stopCaptureOf: (id) => captureChatStop(id, chat, { kind: "present", text: "unsent" }),
    });
    const close = base.close;
    const stopGuard = base.stopGuard;
    await close.closeChat(chatId);
    assert.notEqual(stopGuard.pending(chatId), undefined, "the close request armed the guard");
    // The overview card's Keep path (the same function the chat card's close-keep calls).
    close.cancelCloseDecision(chatId);
    assert.equal(stopGuard.pending(chatId), undefined, "Keep withdraws the pending stop decision");
    await close.confirmStopAndClose(chatId);
    assert.equal(closed, 0, "a late close-stop stays stale and closes nothing");
    assert.equal(pendingClose, undefined);
    assert.equal(view, "show-chat");
  });
});
