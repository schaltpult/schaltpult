// Extracted from ./capturedBodyValidator.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 54-01 Task 3: strict `captured/body` envelope authority. Bounded ids only;
// any extra key, text or path smuggling is refused before any dispatch.

import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "tab-a";
const facts: AuthorityFacts = {
  lease: () => "active",
  tabId: () => tabId,
  boundProjectId: () => undefined,
  projectExists: (id) => id === "p1",
  chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
  generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
  turnTokenOf: () => 7,
  requestOwnerOf: () => "unknown",
  authRetryable: () => false,
  authFlowState: () => undefined,
  restartOfferedChatIds: () => [],
};
const state: PanelHostState = {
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
};

function verdict(input: Record<string, unknown>) {
  return validateCommandAuthority(input, facts, state);
}

describe("captured/copy-result authority validator (54-07)", () => {
  function ack(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      command: "captured/copy-result",
      projectId: "p1",
      tabId,
      chatId: "c1",
      toolCallId: "tc-1",
      field: "input",
      outcome: "copied",
      ...extra,
    };
  }

  it("refuses a missing or over-long tool call id", () => {
    for (const toolCallId of ["", "   ", "x".repeat(257), 7, null]) {
      const out = verdict(ack({ toolCallId }));
      assert.equal(out.ok, false, `toolCallId ${String(toolCallId)}`);
      if (!out.ok) assert.match(out.reason, /tool call id/i);
    }
  });
});
