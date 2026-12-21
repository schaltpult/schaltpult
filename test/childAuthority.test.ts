// 56-02 (SUB-02/SUB-05, T-56-03): the child-select authority matrix. Every
// forged selection is refused before any presentation.
import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "0123456789abcdef";

/** A presentation spy: the handler is the only increment site. */
type Spy = { presentations: number; present(chatId: string, childId: string): void };

function spy(): Spy {
  return {
    presentations: 0,
    present() { this.presentations += 1; },
  };
}

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: projectId => projectId === "p1" || projectId === "p2",
    chatExists: (projectId, chatId) => (projectId === "p1" || projectId === "p2") && chatId === "c1",
    generationOf: () => 3,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    openChatIds: projectId => projectId === "p1" || projectId === "p2" ? ["c1"] : [],
    childIdsByChat: projectId => projectId === "p1" ? { c1: ["k-researcher", "k-reader"] } : { c1: ["k-foreign"] },
    ...overrides,
  };
}

function childState(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return {
    view: "show-child",
    chatId: "c1",
    live: false,
    crashed: false,
    openChatIds: ["c1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    childIdsByChat: { c1: ["k-researcher", "k-reader"] },
    ...overrides,
  };
}

describe("child authority: accepted local selections", () => {
  it("accepts an announced child on the bound project from the overview", () => {
    const target = spy();
    const verdict = validateCommandAuthority(
      { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "k-reader" },
      facts(),
      childState({ view: "show-chat" }),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
      target.present("c1", "k-reader");
    }
    assert.equal(target.presentations, 1);
  });

  it("accepts child/select for an announced ancestor and for the root", () => {
    const ancestor = validateCommandAuthority(
      { command: "child/select", projectId: "p1", chatId: "c1", childId: "k-researcher" },
      facts(),
      childState(),
    );
    assert.equal(ancestor.ok, true);
    const root = validateCommandAuthority({ command: "child/select", projectId: "p1", chatId: "c1" }, facts(), childState());
    assert.equal(root.ok, true);
  });
});

describe("child authority: every refusal leaves the presentation spy at zero", () => {
  const cases: { label: string; envelope: Record<string, unknown>; state?: Partial<PanelHostState>; facts?: Partial<AuthorityFacts> }[] = [
    { label: "unknown child", envelope: { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "k-ghost" } },
    { label: "child of another chat", envelope: { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "k-foreign" } },
    { label: "idle-group id is not selectable", envelope: { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "ig:root" } },
    { label: "foreign bound project", envelope: { command: "overview/select-child", projectId: "p2", chatId: "c1", childId: "k-reader" } },
    { label: "missing lease", envelope: { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "k-reader" }, facts: { lease: () => "disconnected" } },
    { label: "unknown key", envelope: { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "k-reader", extra: true } },
    { label: "over-long child id", envelope: { command: "overview/select-child", projectId: "p1", chatId: "c1", childId: "k".repeat(129) } },
    { label: "child/select after leaving the child surface", envelope: { command: "child/select", projectId: "p1", chatId: "c1", childId: "k-reader" }, state: { view: "welcome", chatId: "" } },
  ];

  for (const testCase of cases) {
    it(`refuses ${testCase.label}`, () => {
      const target = spy();
      const verdict = validateCommandAuthority(
        { projectId: "p1", tabId, ...testCase.envelope },
        facts(testCase.facts),
        testCase.state !== undefined ? { ...childState({ view: "show-chat" }), ...testCase.state } : childState({ view: "show-chat" }),
      );
      if (verdict.ok && "intent" in verdict.command) target.present(
        (verdict.command.target as { chatId?: string }).chatId ?? "",
        (verdict.command.intent as { childId?: string }).childId ?? "",
      );
      assert.equal(verdict.ok, false, testCase.label);
      assert.equal(target.presentations, 0, `${testCase.label}: zero presentations`);
    });
  }
});
