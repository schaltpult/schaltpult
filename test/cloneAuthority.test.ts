// 48-18 (TAB-03): the clone authority. `tab/duplicate` is project-bound and
// mints; `tab/clone` is connection-level, claims no project, and is refused on
// any bound connection. Both are strict-key and fail closed with zero effect.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createViewContext, type ChatViewContext, type PartialForm } from "../src/application/viewContext.js";

const tabId = randomBytes(8).toString("hex");

function makeFacts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1" || projectId === "p2",
    chatExists: (projectId, chatId) => chatId === "c1",
    generationOf: () => 3,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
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
    pendingInteractions: [],
  };
}

describe("clone authority: tab/duplicate is project-bound", () => {
  it("accepts the bound project with an explicit duplicate target", () => {
    const verdict = validateCommandAuthority({ command: "tab/duplicate", projectId: "p1", tabId }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "duplicate", projectId: "p1" });
      assert.equal(verdict.command.command, "tab/duplicate");
    }
  });

  it("refuses unknown keys, a missing project and a second project", () => {
    const facts = makeFacts({ boundProjectId: () => "p1" });
    for (const envelope of [
      { command: "tab/duplicate", projectId: "p1", tabId, ticket: "x" },
      { command: "tab/duplicate", tabId },
      { command: "tab/duplicate", projectId: "p2", tabId },
      { command: "tab/duplicate", projectId: "p-unknown", tabId },
    ]) {
      const verdict = validateCommandAuthority(envelope, facts, chatState());
      assert.equal(verdict.ok, false, JSON.stringify(envelope));
    }
  });
});

describe("clone authority: tab/clone is connection-level", () => {
  it("accepts a ticket on an unbound connection with an explicit null project", () => {
    const verdict = validateCommandAuthority({ command: "tab/clone", tabId, ticket: "abcDEF_123-xyz" }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "clone", projectId: null, ticket: "abcDEF_123-xyz" });
      assert.equal(verdict.command.command, "tab/clone");
    }
  });

  it("refuses a project claim, unknown keys and every malformed ticket", () => {
    const facts = makeFacts();
    for (const envelope of [
      { command: "tab/clone", tabId, ticket: "abc", projectId: "p1" },
      { command: "tab/clone", tabId, ticket: "abc", chatId: "c1" },
      { command: "tab/clone", tabId, ticket: 42 },
      { command: "tab/clone", tabId, ticket: "" },
      { command: "tab/clone", tabId, ticket: "a".repeat(129) },
      { command: "tab/clone", tabId, ticket: "not a ticket" },
      { command: "tab/clone", tabId, ticket: "bad:ticket" },
      { command: "tab/clone", tabId },
    ]) {
      const verdict = validateCommandAuthority(envelope, facts, chatState());
      assert.equal(verdict.ok, false, JSON.stringify(envelope));
    }
  });

  it("refuses tab/clone once the connection is bound to a project", () => {
    const verdict = validateCommandAuthority(
      { command: "tab/clone", tabId, ticket: "abc" },
      makeFacts({ boundProjectId: () => "p1" }),
      chatState(),
    );
    assert.equal(verdict.ok, false);
  });
});

// Typed locally so the RED run compiles before the accessor exists; once
// implemented the optional call exercises the real method.
type PartialFormsReader = {
  partialFormsOf?(chatId: string): readonly Extract<PartialForm, { kind: "present" }>[];
};
function partialFormsOf(context: ChatViewContext, chatId: string): readonly Extract<PartialForm, { kind: "present" }>[] {
  return (context as PartialFormsReader).partialFormsOf?.(chatId) ?? [];
}

describe("view context: partialFormsOf copies only the named chat's forms", () => {
  it("returns copies of every present form of one chat and nothing of another", () => {
    const context = createViewContext();
    context.setPartialForm({ kind: "present", chatId: "c1", interactionId: "i1", values: { note: "one", tags: ["a"] } });
    context.setPartialForm({ kind: "present", chatId: "c1", interactionId: "i2", values: { count: 2 } });
    context.setPartialForm({ kind: "present", chatId: "c2", interactionId: "i3", values: { note: "other" } });
    const forms = partialFormsOf(context, "c1");
    assert.deepEqual(forms, [
      { kind: "present", chatId: "c1", interactionId: "i1", values: { note: "one", tags: ["a"] } },
      { kind: "present", chatId: "c1", interactionId: "i2", values: { count: 2 } },
    ]);
    assert.deepEqual(partialFormsOf(context, "c2"), [{ kind: "present", chatId: "c2", interactionId: "i3", values: { note: "other" } }]);
    assert.deepEqual(partialFormsOf(context, "missing"), []);
  });

  it("returns copies, so a caller mutation can never alias the stored values", () => {
    const context = createViewContext();
    context.setPartialForm({ kind: "present", chatId: "c1", interactionId: "i1", values: { tags: ["a"] } });
    const forms = partialFormsOf(context, "c1");
    (forms[0].values.tags as string[]).push("b");
    (forms[0].values as Record<string, unknown>).note = "added";
    assert.deepEqual(context.partialForm({ chatId: "c1", interactionId: "i1" }), {
      kind: "present",
      chatId: "c1",
      interactionId: "i1",
      values: { tags: ["a"] },
    });
  });
});
