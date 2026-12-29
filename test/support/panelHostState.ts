import type { PanelHostState } from "../../src/wire/intentValidator.js";

/** Complete PanelHostState base: chat view on c1 with no pending facts. Tests
 *  pass only the fields their scenario exercises. */
export function panelHostState(over: Partial<PanelHostState> = {}): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c1",
    live: true,
    crashed: false,
    openChatIds: ["c1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    settledPermissions: undefined,
    toolItems: [],
    sessionOptions: null,
    loadInProgressChatId: undefined,
    recovery: undefined,
    pendingNewSessionChatId: undefined,
    restartOfferedChatId: undefined,
    pendingRestartChatId: undefined,
    launcher: undefined,
    childIdsByChat: undefined,
    ...over,
  };
}
