// 56-07 (SUB-08/SUB-09, T-56-19/21): the pure child-cancel authority matrix and
// its effect copy. `child/cancel-work` is authorized only for an announced child
// of the owning chat in the displayed child view; every refusal produces zero
// effects.
import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import { messageText } from "../src/messages/catalog.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "0123456789abcdef";
const CHILD = "k-researcher";
const OTHER_CHILD = "k-reader";

/** Every effect a dispatch could produce; a refusal must keep it at zero. */
type Spy = { cancels: number; cancel(childId: string): void };

function spy(): Spy {
  return {
    cancels: 0,
    cancel() { this.cancels += 1; },
  };
}

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: projectId => projectId === "p1" || projectId === "p2",
    chatExists: (projectId, chatId) => projectId === "p1" && (chatId === "c1" || chatId === "c2"),
    generationOf: () => 3,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    openChatIds: projectId => (projectId === "p1" ? ["c1", "c2"] : []),
    childIdsByChat: (projectId): Record<string, readonly string[]> =>
      (projectId === "p1" ? { c1: [CHILD, OTHER_CHILD], c2: ["k-other"] } : {}),
    ...overrides,
  };
}

function childState(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return {
    view: "show-child",
    chatId: "c1",
    live: false,
    crashed: false,
    openChatIds: ["c1", "c2"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    childIdsByChat: { c1: [CHILD, OTHER_CHILD], c2: ["k-other"] },
    ...overrides,
  };
}

function verdictFor(envelope: Record<string, unknown>, overrides: {
  facts?: Partial<AuthorityFacts>;
  state?: Partial<PanelHostState>;
} = {}) {
  return validateCommandAuthority(
    { projectId: "p1", tabId, ...envelope },
    facts(overrides.facts),
    { ...childState(), ...overrides.state },
  );
}

describe("child cancel authority: the one authorized activation", () => {
  it("accepts the announced child of the owning chat in the displayed child view", () => {
    const target = spy();
    const verdict = verdictFor({ command: "child/cancel-work", chatId: "c1", childId: CHILD });
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.equal(verdict.command.command, "child/cancel-work");
      assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
      assert.equal(verdict.command.intent.command, "child/cancel-work");
      assert.equal(verdict.command.intent.chatId, "c1");
      assert.equal(verdict.command.intent.childId, CHILD);
      target.cancel(verdict.command.intent.childId);
    }
    assert.equal(target.cancels, 1);
  });
});

describe("child cancel authority: every refusal leaves the effect spy at zero", () => {
  const cases: {
    label: string;
    envelope: Record<string, unknown>;
    facts?: Partial<AuthorityFacts>;
    state?: Partial<PanelHostState>;
  }[] = [
    { label: "unknown child", envelope: { command: "child/cancel-work", chatId: "c1", childId: "k-ghost" } },
    { label: "child of another chat", envelope: { command: "child/cancel-work", chatId: "c1", childId: "k-other" } },
    { label: "missing childId", envelope: { command: "child/cancel-work", chatId: "c1" } },
    {
      label: "unknown chat",
      envelope: { command: "child/cancel-work", chatId: "c9", childId: CHILD },
      state: { chatId: "c9" },
    },
    {
      label: "foreign project",
      envelope: { command: "child/cancel-work", projectId: "p2", chatId: "c1", childId: CHILD },
    },
    {
      label: "over-long child id",
      envelope: { command: "child/cancel-work", chatId: "c1", childId: `k${"x".repeat(128)}` },
    },
    { label: "idle-group id", envelope: { command: "child/cancel-work", chatId: "c1", childId: "ig:root" } },
    {
      label: "root-view state",
      envelope: { command: "child/cancel-work", chatId: "c1", childId: CHILD },
      state: { view: "show-chat", live: true },
    },
  ];

  for (const testCase of cases) {
    it(`refuses ${testCase.label}`, () => {
      const target = spy();
      const verdict = verdictFor(testCase.envelope, { facts: testCase.facts, state: testCase.state });
      if (verdict.ok && "intent" in verdict.command) target.cancel((verdict.command.intent as { childId?: string }).childId ?? "");
      assert.equal(verdict.ok, false, testCase.label);
      assert.equal(target.cancels, 0, `${testCase.label}: zero cancels`);
    });
  }
});

// The activation-to-effect mapping itself (`childCancelEffect`) is pinned once in test/chatCommands.test.ts.
describe("child cancel effect: one activation, one user-visible effect", () => {
  it("quotes the one send-failure sentence verbatim", () => {
    assert.equal(
      messageText("child.cancel-send-failed"),
      "Could not request cancellation. No outcome was reported; you can try again while work is still active.",
    );
  });
});
