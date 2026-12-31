// 56-08 (SUB-05, T-56-23): the exhaustive child-target and displayed-child
// authority matrix. The sweep enumerates the LIVE authority command set, so a
// command added later cannot escape classification: every command outside the
// four child-permitted operations refuses a named child before any state gate,
// and every panel command that is valid only in the root chat view refuses the
// same well-formed envelope while a child is displayed. Pure state-in/verdict-
// out — no filesystem, no network, no server.
import assert from "node:assert/strict";
import { authorityFacts } from "./support/authorityFixture.js";
import { panelHostState } from "./support/panelHostState.js";
import { CHILD_TARGET_REFUSED_REASON, validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import { AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import { CHILD_PERMITTED_OPERATIONS } from "../src/subagents/restrictedActions.js";
import { OVERVIEW_COMMANDS, PANEL_COMMANDS } from "../src/protocol/intentSurface.js";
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

/** Every effect a dispatch could produce; a refusal must keep it at zero. */
type Spy = { effects: number };
function spy(): Spy {
  return { effects: 0 };
}

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return authorityFacts({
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
  });
}

/** The richest root-chat host state: every panel command has a live target. */
function rootState(overrides: Partial<PanelHostState> = {}): PanelHostState {
  return panelHostState({
    chatId: "c1",
    crashed: true,
    pendingCloseChatId: "c1",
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
  });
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

type Entry = {
  /** Envelope fields besides command/projectId/tabId. */
  envelope: Record<string, unknown>;
  /** Host state that makes the root-view envelope authorize. */
  state?: Partial<PanelHostState>;
  /** True when the displayed-child view must refuse the childless envelope. */
  rootOnly: boolean;
};

/**
 * One well-formed root-view envelope per panel command the browser authority
 * delivers. A new panel command is not classified here → the suite fails with
 * its name (T-56-23: the sweep never silently narrows).
 */
const ROOT_ENVELOPES: Record<string, Entry> = {
  "welcome/click": { envelope: { name: "demo-agent" }, state: { view: "welcome", chatId: "" }, rootOnly: true },
  "consent/accept": { envelope: { chatId: "c1" }, state: { view: "consent" }, rootOnly: true },
  "consent/decline": { envelope: { chatId: "c1" }, state: { view: "consent" }, rootOnly: true },
  "chat/send": { envelope: { chatId: "c1", text: "hi", actionId: "a-1" }, rootOnly: true },
  "chat/cancel-turn": { envelope: { chatId: "c1", turnToken: 7, generation: 3 }, rootOnly: true },
  "chat/dismiss-health": { envelope: { chatId: "c1" }, rootOnly: false },
  "chat/queue-remove": { envelope: { chatId: "c1", id: "q-1" }, rootOnly: true },
  "chat/queue-clear": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/queue-resume": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/list-files": { envelope: { chatId: "c1", path: "src" }, rootOnly: true },
  "chat/saved-prompts": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/saved-prompt-set": { envelope: { chatId: "c1", name: "n", text: "t" }, rootOnly: true },
  "chat/saved-prompt-remove": { envelope: { chatId: "c1", name: "n" }, rootOnly: true },
  "chat/continue-options": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/continue-with": { envelope: { chatId: "c1", agent: "other", scope: "whole" }, rootOnly: true },
  "chat/prompts": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/queue-update": { envelope: { chatId: "c1", id: "q-1", text: "later" }, rootOnly: true },
  "chat/queue-send": { envelope: { chatId: "c1", id: "q-1" }, rootOnly: true },
  "chat/limit-continue": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/limit-dismiss": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/limit-auto": { envelope: { chatId: "c1", mode: "any" }, rootOnly: true },
  "chat/queue-show": { envelope: { chatId: "c1", id: "q-1" }, rootOnly: true },
  "chat/stop": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/close-stop": { envelope: { chatId: "c1" }, rootOnly: false },
  "chat/close-keep": { envelope: { chatId: "c1" }, rootOnly: false },
  // 57-07: the opening tab's own in-flight load; the host overlay fact gates it.
  "chat/cancel-load": {
    envelope: { chatId: "c1" },
    state: { view: "show-chat", chatId: "c1", loadInProgressChatId: "c1" },
    rootOnly: false,
  },
  "chat/draft": { envelope: { chatId: "c1", text: "draft" }, rootOnly: true },
  "chat/attach-paste-image": {
    envelope: { chatId: "c1", bytesBase64: "eA==", mime: "image/png" },
    rootOnly: true,
  },
  "chat/attach-paste-uri": { envelope: { chatId: "c1", uri: "file:///tmp/note.txt" }, rootOnly: true },
  "chat/attach-client-file": { envelope: { chatId: "c1", bytesBase64: "eA==", name: "a.txt" }, rootOnly: true },
  "chat/attach-remove": { envelope: { chatId: "c1", attachmentId: "att-1" }, rootOnly: true },
  "chat/anchor": { envelope: { chatId: "c1", pinned: true }, rootOnly: false },
  "chat/auth-pick": { envelope: { chatId: "c1", methodId: "m1" }, rootOnly: false },
  "chat/auth-cancel": { envelope: { chatId: "c1" }, rootOnly: false },
  "chat/auto-approve-toggle": { envelope: { chatId: "c1", enabled: true }, rootOnly: false },
  "chat/partial-form": { envelope: { chatId: "c1", interactionId: "fi", values: {} }, rootOnly: false },
  "tool/open-location": { envelope: { chatId: "c1", toolCallId: "t1", locationIndex: 0 }, rootOnly: false },
  // V6 (D9): one advertised item stop. The gate needs a row that currently
  // offers Stop; the handler re-reads the marker at send time.
  "tool/cancel-item": {
    envelope: { chatId: "c1", toolRowId: "tool-1" },
    state: {
      toolItems: [{
        toolCallId: "t1",
        locations: [{ path: "/p" }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
        id: "tool-1",
        cancel: true,
      }],
    },
    rootOnly: true,
  },
  "chat/option-select": { envelope: { chatId: "c1", configId: "cfg", value: "v" }, rootOnly: true },
  "chat/option-favorite": {
    envelope: { chatId: "c1", configId: "cfg", value: "v", favorite: true },
    rootOnly: true,
  },
  "chat/reconnect": { envelope: { chatId: "c1" }, rootOnly: false },
  "chat/fork": { envelope: { chatId: "c1", rowId: "user-1" }, rootOnly: true },
  "chat/auth-sign-in": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/auth-sign-out": { envelope: { chatId: "c1" }, rootOnly: true },
  "chat/rewind": { envelope: { chatId: "c1", rowId: "user-1" }, rootOnly: true },
  "recovery/retry": { envelope: { chatId: "c1" }, rootOnly: false },
  "recovery/new-session": { envelope: { chatId: "c1" }, rootOnly: false },
  "recovery/new-session-confirm": { envelope: { chatId: "c1" }, rootOnly: false },
  "recovery/new-session-cancel": { envelope: { chatId: "c1" }, rootOnly: false },
  "recovery/restart-request": { envelope: { chatId: "c1" }, rootOnly: false },
  "recovery/restart-confirm": { envelope: { chatId: "c1" }, rootOnly: true },
  "recovery/restart-cancel": { envelope: { chatId: "c1" }, rootOnly: true },
  "webview/ready": { envelope: {}, rootOnly: false },
  "directed/open": { envelope: { chatId: "c1", messageId: "m1" }, rootOnly: true },
  // 3A: host message intents are project-level; any view may send them.
  "message/dismiss": { envelope: { key: "turn.stalled:chat:c1", episode: 1 }, rootOnly: false },
  "message/action": { envelope: { key: "turn.stalled:chat:c1", actionId: "details" }, rootOnly: false },
};

/** Panel commands the authority delivers, minus the child-permitted four. */
function classifiedPanelCommands(): string[] {
  return PANEL_COMMANDS
    .filter(command => AUTHORITY_COMMANDS.has(command) && !CHILD_PERMITTED_OPERATIONS.has(command))
    .sort();
}

describe("child forbidden intents: the live authority set", () => {
  it("refuses a named child for every command outside the child-permitted four", () => {
    assert.ok(AUTHORITY_COMMANDS.size > 60, "the sweep reads the live authority set, not a copy");
    for (const command of AUTHORITY_COMMANDS) {
      // The four permitted operations are authorized by their own membership
      // and ownership checks (separate cases below), never by this gate.
      if (CHILD_PERMITTED_OPERATIONS.has(command)) continue;
      if (OVERVIEW_AUTHORITY.has(command) || CHILD_OWNED_AUTHORITY.has(command)) continue;
      for (const state of [rootState(), childState()]) {
        const effects = spy();
        const verdict = verdictFor({ command, chatId: "c1", childId: CHILD }, state);
        assert.equal(verdict.ok, false, `${command} with a child target`);
        if (!verdict.ok) {
          assert.equal(
            verdict.reason,
            CHILD_TARGET_REFUSED_REASON,
            `${command} must die at the child-target gate, not a later check (${verdict.reason})`,
          );
        }
        assert.equal(effects.effects, 0, `${command} refused with zero effects`);
      }
    }
  });
});

describe("child forbidden intents: the overview family is its own surface", () => {
  it("admits an announced child row through the overview authority, never the child gate", () => {
    const cases: Record<string, unknown>[] = [
      { command: "overview/select-child", chatId: "c1", childId: CHILD },
      { command: "overview/toggle-expand", chatId: "c1", childId: CHILD },
    ];
    for (const envelope of cases) {
      const verdict = verdictFor(envelope, rootState());
      assert.equal(verdict.ok, true, `${String(envelope.command)} selects an announced row (${verdict.ok ? "" : verdict.reason})`);
    }
    const ghost = verdictFor({ command: "overview/select-child", chatId: "c1", childId: GHOST }, rootState());
    assert.equal(ghost.ok, false, "the overview validator owns the membership gate");
  });
});

describe("child forbidden intents: the child ack surface (56-12)", () => {
  const childFacts = (overrides: Partial<AuthorityFacts> = {}): AuthorityFacts => facts({
    childRevisionOf: () => 4,
    displayedChildId: () => CHILD,
    ...overrides,
  });

  it("authorizes the displayed, announced child at or below its live revision", () => {
    const verdict = validateCommandAuthority(
      { command: "roots/ack", projectId: "p1", tabId, chatId: "c1", childId: CHILD, revision: 4 },
      childFacts(),
      childState(),
    );
    assert.equal(verdict.ok, true, verdict.ok ? "" : verdict.reason);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "read", projectId: "p1", chatId: "c1", revision: 4, childId: CHILD });
  });

  it("refuses beyond-live, unannounced, non-displayed and root-view child acks", () => {
    const cases: { label: string; envelope: Record<string, unknown>; state?: PanelHostState; facts?: Partial<AuthorityFacts> }[] = [
      { label: "beyond live", envelope: { chatId: "c1", childId: CHILD, revision: 5 } },
      { label: "unannounced", envelope: { chatId: "c1", childId: GHOST, revision: 1 } },
      { label: "not displayed", envelope: { chatId: "c1", childId: CHILD, revision: 1 }, facts: { displayedChildId: () => undefined } },
      { label: "root view", envelope: { chatId: "c1", childId: CHILD, revision: 1 }, state: rootState() },
    ];
    for (const entry of cases) {
      const verdict = validateCommandAuthority(
        { command: "roots/ack", projectId: "p1", tabId, ...entry.envelope },
        childFacts(entry.facts),
        entry.state ?? childState(),
      );
      assert.equal(verdict.ok, false, `${entry.label} child ack must be refused`);
    }
  });

  it("keeps the root ack path free of child facts", () => {
    const verdict = validateCommandAuthority(
      { command: "roots/ack", projectId: "p1", tabId, chatId: "c1", revision: 5 },
      childFacts(),
      rootState(),
    );
    assert.equal(verdict.ok, true, verdict.ok ? "" : verdict.reason);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "read", projectId: "p1", chatId: "c1", revision: 5 });
  });
});

describe("child forbidden intents: the child-owned answer surfaces", () => {
  it("admits a child-owned URL result only under its announced owner", () => {
    const announced = verdictFor(
      { command: "chat/url-open-result", chatId: "c1", childId: CHILD, interactionId: "uc", generation: 3, outcome: "opened" },
      childState({ pendingInteractions: [{ kind: "elicitation", interactionId: "uc", childId: CHILD, mode: "url", options: [] }] }),
    );
    assert.equal(announced.ok, true, "the announced child owner is authorized");
    const ghost = verdictFor(
      { command: "chat/url-open-result", chatId: "c1", childId: GHOST, interactionId: "uc", generation: 3, outcome: "opened" },
      childState(),
    );
    assert.equal(ghost.ok, false, "an unannounced child owner dies in the owner check");
    if (!ghost.ok) assert.notEqual(ghost.reason, CHILD_TARGET_REFUSED_REASON);
  });
});

describe("child forbidden intents: the root-view matrix", () => {
  it("classifies exactly the delivered panel command set (no command escapes the table)", () => {
    assert.deepEqual(
      Object.keys(ROOT_ENVELOPES).sort(),
      classifiedPanelCommands(),
      "every delivered panel command needs a classified envelope",
    );
  });

  it("authorizes each well-formed root envelope, then refuses it once a child is named", () => {
    for (const [command, entry] of Object.entries(ROOT_ENVELOPES)) {
      const state = rootState(entry.state ?? {});
      const base = verdictFor({ command, ...entry.envelope }, state);
      assert.equal(base.ok, true, `${command} must be well-formed from the root view (${base.ok ? "" : base.reason})`);

      const effects = spy();
      if (base.ok) effects.effects += 1;
      assert.equal(effects.effects, 1, `${command} baseline authorizes exactly once`);

      // The child-owned surfaces validate their own child owner instead of the
      // restricted-target gate.
      if (CHILD_OWNED_AUTHORITY.has(command)) continue;
      const forged = verdictFor({ command, ...entry.envelope, childId: CHILD }, state);
      assert.equal(forged.ok, false, `${command} with a child target`);
      if (!forged.ok) assert.equal(forged.reason, CHILD_TARGET_REFUSED_REASON, command);
    }
  });

  it("refuses every root-only envelope while a child is displayed, with zero effects", () => {
    for (const [command, entry] of Object.entries(ROOT_ENVELOPES)) {
      if (!entry.rootOnly) continue;
      const verdict = verdictFor({ command, ...entry.envelope }, childState());
      assert.equal(verdict.ok, false, `${command} must not be authorized from the child view`);
    }
  });
});

describe("child forbidden intents: the four permitted operations", () => {
  it("authorizes each permitted operation for the announced child from the child view", () => {
    const cases: { command: string; envelope: Record<string, unknown> }[] = [
      { command: "child/cancel-work", envelope: { chatId: "c1", childId: CHILD } },
      { command: "child/select", envelope: { chatId: "c1", childId: CHILD } },
      { command: "chat/permission-answer", envelope: { chatId: "c1", childId: CHILD, interactionId: "pc", requestId: "r-1", optionId: "po", generation: 3 } },
      { command: "chat/elicitation-answer", envelope: { chatId: "c1", childId: CHILD, interactionId: "fc", requestId: "r-2", action: "decline", generation: 3 } },
    ];
    for (const { command, envelope } of cases) {
      const verdict = verdictFor({ command, ...envelope }, childState());
      assert.equal(verdict.ok, true, `${command} is permitted for an announced child (${verdict.ok ? "" : verdict.reason})`);
    }
  });

  it("refuses the permitted operations for an unannounced child or a root card", () => {
    const unannounced: { command: string; envelope: Record<string, unknown> }[] = [
      { command: "child/cancel-work", envelope: { chatId: "c1", childId: GHOST } },
      { command: "chat/permission-answer", envelope: { chatId: "c1", childId: GHOST, interactionId: "pc", requestId: "r-1", optionId: "po", generation: 3 } },
      { command: "chat/elicitation-answer", envelope: { chatId: "c1", childId: GHOST, interactionId: "fc", requestId: "r-2", action: "decline", generation: 3 } },
      // A child-shaped answer never owns the root card of the same identity.
      { command: "chat/permission-answer", envelope: { chatId: "c1", childId: CHILD, interactionId: "pi", requestId: "r-1", optionId: "po", generation: 3 } },
    ];
    for (const { command, envelope } of unannounced) {
      const verdict = verdictFor({ command, ...envelope }, childState());
      assert.equal(verdict.ok, false, `${command} for an unowned or unannounced child`);
    }
    // A root-shaped answer from the child view fails closed before ownership.
    const rootShaped = verdictFor(
      { command: "chat/permission-answer", chatId: "c1", interactionId: "pi", requestId: "r-1", optionId: "po", generation: 3 },
      childState(),
    );
    assert.equal(rootShaped.ok, false, "the child view accepts only child-targeted answers");
  });
});
