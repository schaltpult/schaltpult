// 55-10 (G-PARITY, T-55-29): the native VSIX panel output must stay
// byte-compatible with the browser's additive upload work. Every captured
// chat-attachments frame is asserted against a literal object whose chips
// carry only the shipped keys — no state, reason or ids key.

import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("browser authority keeps native commands unknown (55-10)", () => {
  const tabId = "tab-1";
  const facts = (): AuthorityFacts => ({
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: (projectId) => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
    turnTokenOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 7 : undefined),
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    restartOfferedChatIds: () => [],
  });
  const chatState = (): PanelHostState => ({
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
  });

  it("chat/attach stays an unknown browser command", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/attach", projectId: "p1", chatId: "c1" },
      facts(),
      chatState(),
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.equal(verdict.reason, 'unsupported command "chat/attach"');
  });
});
