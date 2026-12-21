// 56-07 (SUB-08/SUB-09, T-56-19/21): the pure child-cancel authority matrix and
// the no-cascade structure guards. `child/cancel-work` is authorized only for an
// announced child of the owning chat in the displayed child view; every refusal
// produces zero effects, and the channel keeps exactly one `cancelChildWork`
// call site with no loop around it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import { messageText } from "../src/messages/catalog.js";
import { CHILD_INTERACTION_MUTATION_PATHS } from "../src/subagents/cancellation.js";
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
      label: "no active lease",
      envelope: { command: "child/cancel-work", chatId: "c1", childId: CHILD },
      facts: { lease: () => "disconnected" },
    },
    {
      label: "unknown key",
      envelope: { command: "child/cancel-work", chatId: "c1", childId: CHILD, extra: true },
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
    {
      label: "welcome view",
      envelope: { command: "child/cancel-work", chatId: "c1", childId: CHILD },
      state: { view: "welcome", chatId: "" },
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

describe("child cancel structure: one call site, no cascade", () => {
  const channelSource = readFileSync(join(process.cwd(), "src/server/channel.ts"), "utf8");
  // 8E3: the cancel dispatch moved verbatim into its handler module; the
  // one-call-site guard counts both files, the loop-free guard reads the
  // handler block.
  const handlerSource = readFileSync(join(process.cwd(), "src/server/handlers/subagentControl.ts"), "utf8");
  const cancellationSource = readFileSync(join(process.cwd(), "src/subagents/cancellation.ts"), "utf8");

  it("keeps exactly one cancelChildWork call expression in the channel and its handler", () => {
    assert.equal(
      ((channelSource + handlerSource).match(/\.cancelChildWork\(/g) ?? []).length,
      1,
      "a second call site would open a second send path",
    );
  });

  it("keeps the cancel dispatch block loop-free (no descendant or sibling iteration)", () => {
    // 8E3: the dispatch block lives in the subagent-control handler now; the
    // channel only holds the delegating case, which a loop check would not see.
    const start = handlerSource.indexOf('case "child/cancel-work": {');
    assert.notEqual(start, -1, "the child cancel dispatch exists");
    const end = handlerSource.indexOf("\n    }\n  }\n  return { handle };", start + 1);
    assert.notEqual(end, -1, "the block is the last case of the handler switch");
    const block = handlerSource.slice(start, end);
    assert.ok(block.includes("chat.cancelChildWork(childId)"), "the block holds the one cancel call");
    for (const loop of ["for (", "while (", "forEach(", "for await ("]) {
      assert.equal(block.includes(loop), false, `the cancel dispatch never loops (${loop})`);
    }
  });

  it("enumerates no ancestor-cancel mutation path", () => {
    assert.deepEqual(
      [...CHILD_INTERACTION_MUTATION_PATHS],
      ["own-lifecycle", "direct-cancel-settle", "cancelled-idle-settle", "tree-retirement"],
    );
    assert.equal(
      CHILD_INTERACTION_MUTATION_PATHS.some(path => /ancestor|descendant|sibling/.test(path)),
      false,
      "an ancestor cancel has no mutation path",
    );
  });

  it("documents the one-send and no-ancestor-path rules at the source", () => {
    assert.ok(cancellationSource.includes("One authorization function"));
    assert.ok(cancellationSource.includes("An ancestor cancel is NOT a"));
  });
});
