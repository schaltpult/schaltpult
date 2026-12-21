// 48-12 (TAB-02): the viewport report is an authorized browser command whose
// bounds come from the shared intent validator, and the per-connection store
// can name its chat explicitly (the switch-away report names the OUTGOING chat
// after the selection already moved).

import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createViewContext } from "../src/application/viewContext.js";

const tabId = "tab-1";

function makeFacts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && (chatId === "c1" || chatId === "c2"),
    generationOf: () => 1,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c2",
    live: true,
    crashed: false,
    openChatIds: ["c1", "c2"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    ...overrides,
  };
}

describe("chat/anchor authority (48-12, TAB-02)", () => {
  it("accepts a bounded anchor for an open chat with a chat target", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/anchor", projectId: "p1", tabId, chatId: "c1", anchorItemId: "item-3", pinned: false },
      makeFacts(),
      state(),
    );
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    assert.equal(verdict.command.command, "chat/anchor");
    if (verdict.command.command !== "chat/anchor") return;
    assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
    assert.deepEqual(verdict.command.intent, { command: "chat/anchor", chatId: "c1", anchorItemId: "item-3", pinned: false });
  });

  it("accepts an absent anchor id with the pinned flag only", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/anchor", projectId: "p1", tabId, chatId: "c1", pinned: true },
      makeFacts(),
      state(),
    );
    assert.equal(verdict.ok, true);
  });

  it("refuses an unknown chat, an oversized anchor, a non-boolean pin and a missing project", () => {
    const cases: Array<{ envelope: Record<string, unknown>; label: string; openChatIds: string[] }> = [
      { envelope: { command: "chat/anchor", projectId: "p1", tabId, chatId: "c9", pinned: false }, label: "unknown chat", openChatIds: ["c1"] },
      { envelope: { command: "chat/anchor", projectId: "p1", tabId, chatId: "c1", pinned: false }, label: "chat not open in this state", openChatIds: [] },
      { envelope: { command: "chat/anchor", projectId: "p1", tabId, chatId: "c1", anchorItemId: "a".repeat(257), pinned: false }, label: "257-char anchor", openChatIds: ["c1"] },
      { envelope: { command: "chat/anchor", projectId: "p1", tabId, chatId: "c1", pinned: "yes" }, label: "non-boolean pinned", openChatIds: ["c1"] },
      { envelope: { command: "chat/anchor", tabId, chatId: "c1", pinned: false }, label: "missing project", openChatIds: ["c1"] },
    ];
    for (const { envelope, label, openChatIds } of cases) {
      const verdict = validateCommandAuthority(envelope, makeFacts(), state({ openChatIds }));
      assert.equal(verdict.ok, false, label);
    }
  });
});

describe("viewContext per-chat viewport (48-12, TAB-02)", () => {
  it("stores a viewport for a named chat while another chat is selected", () => {
    const context = createViewContext();
    context.select({ kind: "chat", chatId: "c2" });
    context.setViewportOf("c1", { kind: "present", anchorItemId: "item-3", pinned: false });
    assert.deepEqual(context.viewportOf("c1"), { kind: "present", anchorItemId: "item-3", pinned: false });
    assert.deepEqual(context.viewport(), { kind: "absent" }, "the selection's viewport is untouched");
    assert.deepEqual(context.viewportOf("c2"), { kind: "absent" });
  });

  it("clears a named chat's viewport on an absent value", () => {
    const context = createViewContext();
    context.setViewportOf("c1", { kind: "present", anchorItemId: "item-3", pinned: true });
    context.setViewportOf("c1", { kind: "absent" });
    assert.deepEqual(context.viewportOf("c1"), { kind: "absent" });
  });
});
