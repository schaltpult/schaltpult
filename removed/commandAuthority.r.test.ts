// Extracted from ./commandAuthority.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 40-10-02: strict command authority over the typed view envelope. Unknown
// keys/commands, foreign projects/chats, disconnected leases, stale
// generations and unsupported child intents produce zero dispatch — no RPC,
// no spawn, no mutation. Typed request ids stay distinct (no coercion).

import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { randomBytes } from "node:crypto";

const tabId = randomBytes(8).toString("hex");

type Facts = AuthorityFacts & { calls: Record<string, number> };

function makeFacts(overrides: Partial<AuthorityFacts> = {}): Facts {
  const calls: Record<string, number> = { projectExists: 0, chatExists: 0, generationOf: 0, turnTokenOf: 0, requestOwnerOf: 0, authRetryable: 0, authFlowState: 0, restartOfferedChatIds: 0 };
  const facts: Facts = {
    calls,
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists(projectId: string) { calls.projectExists++; return projectId === "p1"; },
    chatExists(projectId: string, chatId: string) { calls.chatExists++; return projectId === "p1" && chatId === "c1"; },
    generationOf(projectId: string, chatId: string) { calls.generationOf++; return projectId === "p1" && chatId === "c1" ? 3 : undefined; },
    turnTokenOf(projectId: string, chatId: string) { calls.turnTokenOf++; return projectId === "p1" && chatId === "c1" ? 7 : undefined; },
    requestOwnerOf(projectId: string, chatId: string, requestId: string | number) { calls.requestOwnerOf++; return projectId === "p1" && chatId === "c1" && (requestId === "req-1" || requestId === "req-2") ? "live" : "unknown"; },
    authRetryable(projectId: string, chatId: string) { calls.authRetryable++; return projectId === "p1" && chatId === "c1"; },
    authFlowState(projectId: string, chatId: string) { calls.authFlowState++; return projectId === "p1" && chatId === "c1" ? "waiting-pick" : undefined; },
    restartOfferedChatIds(projectId: string) { calls.restartOfferedChatIds++; return projectId === "p1" ? ["c1"] : []; },
    ...overrides,
  };
  return facts;
}

function chatState(): PanelHostState {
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
    pendingInteractions: [
      { kind: "permission", interactionId: "i1", options: ["allow"] },
      { kind: "elicitation", interactionId: "i2", options: [], mode: "form" },
    ],
  };
}

// 46-03 (AUTH-01/AUTH-03): the five sign-in commands ride the one typed chain.
// Retry/dismiss/open carry no panel intent; refusals happen before dispatch.
describe("command authority: sign-in commands (46-03)", () => {
  function authState(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return {
      ...chatState(),
      authFlow: { chatId: "c1", state: "waiting-pick", methodIds: ["m1", "m2"] },
      ...overrides,
    };
  }

  it("accepts dismiss and open while a live flow exists", () => {
    for (const command of ["chat/auth-dismiss", "chat/auth-open"]) {
      const verdict = validateCommandAuthority(
        { command, projectId: "p1", tabId, chatId: "c1" },
        makeFacts(),
        authState(),
      );
      assert.equal(verdict.ok, true, command);
      if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
    }
  });
});
