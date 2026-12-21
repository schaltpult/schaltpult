// Extracted from ./childForbiddenIntents.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-08 (SUB-05, T-56-23): the exhaustive child-target and displayed-child
// authority matrix. The sweep enumerates the LIVE authority command set, so a
// command added later cannot escape classification: every command outside the
// four child-permitted operations refuses a named child before any state gate,
// and every panel command that is valid only in the root chat view refuses the
// same well-formed envelope while a child is displayed. Pure state-in/verdict-
// out — no filesystem, no network, no server.
import assert from "node:assert/strict";
import { CHILD_TARGET_REFUSED_REASON, validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import { AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import { CHILD_PERMITTED_OPERATIONS } from "../src/subagents/restrictedActions.js";
import { OVERVIEW_COMMANDS } from "../src/protocol/intentSurface.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "0123456789abcdef";
const CHILD = "k-researcher";
const GHOST = "k-ghost";

/** The overview surface is a separate declared intent family: its commands
 * legitimately name a child row and validateOverviewIntent owns membership. */
const OVERVIEW_AUTHORITY = new Set<string>([...OVERVIEW_COMMANDS]);
/** 56-06: authority-only answer surfaces whose child owner is validated by
 * childAnswerOwner (and re-read at dispatch), never by the panel allowlist. */
const CHILD_OWNED_AUTHORITY = new Set<string>([
  "chat/url-open-result",
  "chat/partial-form",
  // 56-11: the captured family carries the displayed child id; its owner is
  // validated by commandAuthority's capturedChildClaim (equal to this
  // connection's displayed child) and the dispatch re-reads the scope.
  "captured/body",
  "captured/resolve",
  "captured/copy",
  "captured/copy-result",
  // 56-12 (SUB-16, T-56-35): the child ack names the displayed child and is
  // owned by the roots/ack gate (announced, bounded by the child's live
  // revision, equal to the connection's displayed child).
  "roots/ack",
  // 56-13 (SUB-15, T-56-38): the child viewport names an announced child of a
  // known chat; its own gate owns membership, bounds and the anchor shape.
  "child/viewport",
]);

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: projectId => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: () => 3,
    turnTokenOf: () => 7,
    requestOwnerOf: () => "live",
    authRetryable: () => true,
    authFlowState: () => "waiting-pick",
    openChatIds: () => ["c1"],
    restartOfferedChatIds: () => ["c1"],
    childIdsByChat: () => ({ c1: [CHILD] }),
    timelineRevisionOf: () => 5,
    surfacedChatId: () => "c1",
    ...overrides,
  };
}

/** The richest root-chat host state: every panel command has a live target. */
function rootState(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c1",
    live: true,
    crashed: true,
    openChatIds: ["c1"],
    pendingCloseChatId: "c1",
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: { chatId: "c1", state: "waiting-pick", methodIds: ["m1"] },
    pendingInteractions: [
      { kind: "permission", interactionId: "pi", options: ["po"], locationCount: 1 },
      { kind: "permission", interactionId: "pc", childId: CHILD, options: ["po"], locationCount: 1 },
      { kind: "elicitation", interactionId: "fi", mode: "form", options: [] },
      { kind: "elicitation", interactionId: "fc", childId: CHILD, mode: "form", options: [] },
      { kind: "elicitation", interactionId: "ui", mode: "url", options: [] },
    ],
    toolItems: [
      {
        toolCallId: "t1",
        locations: [{ path: "/p" }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
      },
    ],
    sessionOptions: {
      source: "configOptions",
      options: [{ id: "cfg", name: "Model", category: "model", currentValue: "v", values: [{ value: "v", label: "V" }] }],
    },
    recovery: { chatId: "c1", retryable: true, offersNewSession: true },
    pendingNewSessionChatId: "c1",
    restartOfferedChatId: "c1",
    pendingRestartChatId: "c1",
    childIdsByChat: { c1: [CHILD] },
    ...overrides,
  };
}

function childState(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return rootState({ view: "show-child", live: false, ...overrides });
}

function verdictFor(
  envelope: Record<string, unknown>,
  state: PanelHostState,
  overrides: { facts?: Partial<AuthorityFacts> } = {},
) {
  return validateCommandAuthority({ projectId: "p1", tabId, ...envelope }, facts(overrides.facts), state);
}

describe("child forbidden intents: the live authority set", () => {

  it("refuses the same named child from the displayed-child view", () => {
    for (const command of AUTHORITY_COMMANDS) {
      if (CHILD_PERMITTED_OPERATIONS.has(command)) continue;
      if (OVERVIEW_AUTHORITY.has(command) || CHILD_OWNED_AUTHORITY.has(command)) continue;
      const verdict = verdictFor({ command, chatId: "c1", childId: CHILD }, childState());
      assert.equal(verdict.ok, false, `${command} from the child view`);
      if (!verdict.ok) assert.equal(verdict.reason, CHILD_TARGET_REFUSED_REASON, command);
    }
  });
});

describe("child forbidden intents: the child viewport surface (56-13)", () => {
  it("authorizes an announced child viewport from the root view and refuses ghost, extra and out-of-bound reports", () => {
    const accepted = validateCommandAuthority(
      { command: "child/viewport", projectId: "p1", tabId, chatId: "c1", childId: CHILD, anchorItemId: "a1", pinned: false },
      facts(),
      rootState(),
    );
    assert.equal(accepted.ok, true, accepted.ok ? "" : accepted.reason);

    const cases: Record<string, unknown>[] = [
      { chatId: "c1", childId: GHOST, pinned: false },
      { chatId: "c1", childId: CHILD, pinned: false, values: { note: "x" } },
      { chatId: "c1", childId: CHILD, pinned: "yes" },
      { chatId: "c1", childId: CHILD, anchorItemId: "a".repeat(257), pinned: false },
    ];
    for (const envelope of cases) {
      const verdict = validateCommandAuthority({ command: "child/viewport", projectId: "p1", tabId, ...envelope }, facts(), rootState());
      assert.equal(verdict.ok, false, JSON.stringify(envelope));
    }
  });
});
