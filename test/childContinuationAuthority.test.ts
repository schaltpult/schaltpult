// 56-11 (SUB-05, AM-14, T-56-33): the pure byte-authority matrix over the live
// command set. Every byte command is root-only: a child target or the child
// view is refused before any effect, and the captured family accepts exactly
// one child claim — this connection's own displayed child. State-in /
// verdict-out: no filesystem, no network, no server.

import assert from "node:assert/strict";
import { CHILD_TARGET_REFUSED_REASON, validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "0123456789abcdef";
const CHILD = "k-researcher";
const GHOST = "k-ghost";
const BYTES = "eA==";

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
    authFlowState: () => undefined,
    openChatIds: () => ["c1"],
    childIdsByChat: () => ({ c1: [CHILD] }),
    timelineRevisionOf: () => 5,
    surfacedChatId: () => "c1",
    ...overrides,
  };
}

function rootState(overrides: Partial<PanelHostState> = {}): PanelHostState {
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
    toolItems: [],
    sessionOptions: null,
    recovery: undefined,
    pendingNewSessionChatId: undefined,
    restartOfferedChatId: undefined,
    pendingRestartChatId: undefined,
    childIdsByChat: { c1: [CHILD] },
    ...overrides,
  };
}

function childState(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return rootState({ view: "show-child", live: false, ...overrides });
}

/** The byte family: each is root-only and refused the moment it names a child
 * or arrives in the displayed-child view. */
const BYTE_COMMANDS: Array<{ command: string; envelope: Record<string, unknown> }> = [
  { command: "chat/attach-client-file", envelope: { bytesBase64: BYTES, name: "a.txt", mimeType: "text/plain" } },
  { command: "chat/attach-paste-image", envelope: { bytesBase64: BYTES, mime: "image/png" } },
  { command: "chat/attach-paste-uri", envelope: { uri: "file:///tmp/note.txt" } },
  { command: "chat/attach-remove", envelope: { attachmentId: "att-1" } },
  { command: "chat/send", envelope: { text: "with bytes", actionId: "a-1", attachmentIds: ["att-1"] } },
];

function verdict(
  command: string,
  fields: Record<string, unknown>,
  state: PanelHostState,
  overrides: Partial<AuthorityFacts> = {},
) {
  return validateCommandAuthority({ command, projectId: "p1", tabId, chatId: "c1", ...fields }, facts(overrides), state);
}

describe("child continuation byte authority matrix (56-11, AM-14)", () => {
  it("authorizes every byte command exactly as today from the root with no child claim", () => {
    for (const { command, envelope } of BYTE_COMMANDS) {
      const result = verdict(command, envelope, rootState());
      assert.equal(result.ok, true, `${command} from the root (${result.ok ? "" : result.reason})`);
    }
  });

  it("refuses every byte command that names a child at the child-target gate, in either view", () => {
    for (const { command, envelope } of BYTE_COMMANDS) {
      for (const state of [rootState(), childState()]) {
        const result = verdict(command, { ...envelope, childId: CHILD }, state);
        assert.equal(result.ok, false, `${command} with a child target`);
        if (!result.ok) assert.equal(result.reason, CHILD_TARGET_REFUSED_REASON, command);
      }
    }
  });

  it("refuses every childless byte command sent from the displayed-child view", () => {
    for (const { command, envelope } of BYTE_COMMANDS) {
      const result = verdict(command, envelope, childState());
      assert.equal(result.ok, false, `${command} from the child view`);
    }
  });

  it("accepts the displayed child's own captured claim and refuses every other claim", () => {
    const body = { toolCallId: "t1", diffIndex: 0 };
    const displayed = verdict("captured/body", { ...body, childId: CHILD }, childState(), { displayedChildId: () => CHILD });
    assert.equal(displayed.ok, true, "the displayed child's own claim is authorized");

    const absent = verdict("captured/body", body, childState(), { displayedChildId: () => CHILD });
    assert.equal(absent.ok, true, "an absent claim is the displayed scope");

    const ghost = verdict("captured/body", { ...body, childId: GHOST }, childState(), { displayedChildId: () => CHILD });
    assert.equal(ghost.ok, false, "another child's claim is refused");
    if (!ghost.ok) assert.notEqual(ghost.reason, CHILD_TARGET_REFUSED_REASON, "the owner check, not the child gate");

    const rootClaim = verdict("captured/body", { ...body, childId: CHILD }, rootState(), { displayedChildId: () => undefined });
    assert.equal(rootClaim.ok, false, "a child claim while the root is displayed is refused");
    const rootAbsent = verdict("captured/body", body, rootState(), { displayedChildId: () => undefined });
    assert.equal(rootAbsent.ok, true, "the root's own scope needs no claim");
  });

  it("applies the same child claim to resolve, copy and copy-result", () => {
    const handle = { toolCallId: "t1", diffIndex: 0, token: "handle-1" };
    for (const command of ["captured/resolve", "captured/copy"]) {
      assert.equal(verdict(command, { ...handle, childId: CHILD }, childState(), { displayedChildId: () => CHILD }).ok, true, command);
      assert.equal(verdict(command, { ...handle, childId: GHOST }, childState(), { displayedChildId: () => CHILD }).ok, false, command);
    }
    const result = { toolCallId: "t1", field: "input", outcome: "copied" };
    assert.equal(verdict("captured/copy-result", { ...result, childId: CHILD }, childState(), { displayedChildId: () => CHILD }).ok, true);
    assert.equal(verdict("captured/copy-result", { ...result, childId: GHOST }, childState(), { displayedChildId: () => CHILD }).ok, false);
  });

  it("refuses an unbounded or non-string child claim without any effect", () => {
    for (const childId of ["", "x".repeat(129), 42, null]) {
      const result = verdict("captured/body", { toolCallId: "t1", diffIndex: 0, childId }, childState(), { displayedChildId: () => CHILD });
      assert.equal(result.ok, false, `childId ${JSON.stringify(childId)}`);
    }
  });
});
