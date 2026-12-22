// T-2: both Keep paths (the chat intent and the overview action) withdraw the
// shared stop decision; a late close-stop must then be stale and close nothing.
import assert from "node:assert/strict";
import { captureChatStop, createStopGuard } from "../src/application/stopGuard.js";
import { createPanelClose, type PanelCloseCtx } from "../src/vscode/panelClose.js";

describe("panel close cancel decision (T-2)", () => {
  it("close request -> overview Keep clears the stop guard and a late close-stop does not close", async () => {
    const chatId = "chat-1";
    const chat = {
      state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle", turnToken: 0 } }),
      turnIdentity: () => ({ status: "absent" as const }),
      connectionIdentity: () => ({ generation: 0 }),
      pendingInteractions: () => [],
      queuedProjection: () => ({ items: [], count: 0 }),
    };
    const entry = { chatId, agentName: "agent", cwd: "/work", chat } as never;
    const stopGuard = createStopGuard();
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
    const ctx = {
      deps: { registry: { get: (id: string) => (id === chatId ? entry : undefined) } },
      stopGuard,
      coordinator,
      recoveryState: { pendingNewSessionChatId: undefined },
      display: { setAttachments: () => {}, anchorOf: () => undefined, draftOf: () => "" },
      messageCenter: { clearScope: () => 0 },
      opRouter: { forget: () => false },
      statusSink: { raise: () => undefined, clear: () => false },
      STATUS_ID: "panel",
      viewState: { track: () => undefined },
      panelInitiatedClose: new Set<string>(),
      flow: { epoch: 0 },
      composerHeight: 120,
      stopCaptureOf: (id: string) =>
        captureChatStop(id, chat as never, { kind: "present", text: "unsent" }),
      ui: () => ({ view, chatId }),
      focusedChatId: () => chatId,
      applyFlow: () => false,
      post: () => undefined,
      displayTitle: () => "title",
      commandsOf: () => null,
      optionsOf: () => null,
      favoritesOf: () => ({}),
      clearAttachmentMessages: () => undefined,
      logError: () => 1,
      refreshWelcome: () => undefined,
      focusChat: () => undefined,
      showWelcome: () => undefined,
    } as unknown as PanelCloseCtx;
    const close = createPanelClose(ctx);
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
