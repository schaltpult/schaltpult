// 20-02 (INSP-03, AC-07): restricted-action authorization at the host entry
// point — the full reject/accept matrix for child-targeted intents. A reject
// from validatePanelIntent is the proof of inertness: the validator is the
// single validated entry point, so a rejected intent can never reach an
// aggregate, send a protocol frame, or mutate a root draft/queue.

import assert from "node:assert/strict";
import { validatePanelIntent, type PanelHostState } from "../../src/wire/intentValidator.js";
import {
  CHILD_PERMITTED_OPERATIONS,
  childTargetOf,
  isChildPermittedOperation,
} from "../../src/subagents/restrictedActions.js";

const state = (over: Partial<PanelHostState> = {}): PanelHostState => ({
  view: "show-chat",
  chatId: "root-1",
  live: true,
  crashed: false,
  openChatIds: ["root-1"],
  pendingCloseChatId: undefined,
  pendingForm: undefined,
  pendingRemoveAgent: undefined,
  authFlow: undefined,
  pendingInteractions: [
    { kind: "permission", interactionId: "pi-1", options: ["allow", "deny"] },
    { kind: "elicitation", interactionId: "ei-1", options: [], mode: "form" },
  ],
  // 21-03: announced-child membership fact (child/cancel-work gate).
  childIdsByChat: { "root-1": ["c1"] },
  ...over,
});

describe("subagents/restrictedActions allowlist (INSP-03, AC-07)", () => {
  it("child-permitted operations are exactly cancel + request responses — single source of truth", () => {
    assert.deepEqual([...CHILD_PERMITTED_OPERATIONS].sort(), [
      "chat/elicitation-answer",
      "chat/permission-answer",
      "child/cancel-work",
      "child/select",
    ]);
    assert.equal(isChildPermittedOperation("chat/send"), false);
    assert.equal(isChildPermittedOperation("child/cancel-work"), true);
  });

  it("childTargetOf recognizes only a bounded non-empty string childId", () => {
    assert.deepEqual(childTargetOf({ childId: "c1" }), { childId: "c1" });
    assert.equal(childTargetOf({}), undefined);
    assert.equal(childTargetOf({ childId: "" }), undefined);
    assert.equal(childTargetOf({ childId: 7 }), undefined);
    assert.equal(childTargetOf({ childId: "x".repeat(129) }), undefined);
    assert.equal(childTargetOf("nope" as unknown), undefined);
  });
});

describe("child-targeted intent rejection matrix (INSP-03, AC-07)", () => {
  // Every child-restricted operation: a forged intent naming a child must die
  // at the validator with zero downstream effect.
  const restricted: Array<[string, Record<string, unknown>]> = [
    ["chat/send", { chatId: "root-1", text: "forged root prompt" }],
    ["chat/queue-remove", { chatId: "root-1", id: "queued-1" }],
    ["chat/queue-clear", { chatId: "root-1" }],
    ["chat/queue-show", { chatId: "root-1", id: "queued-1" }],
    ["chat/option-select", { chatId: "root-1", configId: "mode", value: "plan" }],
    ["chat/close-stop", { chatId: "root-1" }],
    ["chat/close-keep", { chatId: "root-1" }],
    ["chat/draft", { chatId: "root-1", text: "root draft mutation" }],
    ["chat/attach", { chatId: "root-1" }],
    ["chat/attach-remove", { chatId: "root-1", attachmentId: "a1" }],
    ["chat/anchor", { chatId: "root-1", pinned: true }],
    ["chat/auto-approve-toggle", { chatId: "root-1", enabled: true }],
    ["chat/cancel-turn", { chatId: "root-1" }],
    ["chat/stop", { chatId: "root-1" }],
    ["chat/reconnect", { chatId: "root-1" }],
    ["recovery/retry", { chatId: "root-1" }],
    ["recovery/new-session", { chatId: "root-1" }],
    ["recovery/restart-request", { chatId: "root-1" }],
    ["chat/auth-pick", { chatId: "root-1", methodId: "m1" }],
    ["chat/auth-cancel", { chatId: "root-1" }],
    ["chat/popup-state", { chatId: "root-1", open: true }],
  ];

  for (const [command, payload] of restricted) {
    it(`rejects a child-targeted ${command} before any aggregate sees it`, () => {
      const verdict = validatePanelIntent({ command, childId: "c1", ...payload }, state());
      assert.equal(verdict.accepted, false);
      assert.match(verdict.reason, /restricted/);
    });
  }

  it("a forged chat/send shaped like a root intent but carrying a child reference never becomes a root prompt", () => {
    const verdict = validatePanelIntent(
      { command: "chat/send", chatId: "root-1", text: "should never send", childId: "c1" },
      state(),
    );
    assert.equal(verdict.accepted, false);
  });

  it("child-permitted operations pass the allowlist: cancel + request responses", () => {
    // WR-04: the answered cards are child-owned by c1, so the child-targeted
    // answers match the card's frozen owner.
    const childCards = state({
      pendingInteractions: [
        { kind: "permission", interactionId: "pi-1", childId: "c1", options: ["allow", "deny"] },
        { kind: "elicitation", interactionId: "ei-1", childId: "c1", options: [], mode: "form" },
      ],
    });
    const cancel = validatePanelIntent(
      { command: "child/cancel-work", chatId: "root-1", childId: "c1" },
      state(),
    );
    assert.equal(cancel.accepted, true);
    if (cancel.accepted) {
      assert.equal(cancel.intent.command, "child/cancel-work");
      assert.equal(cancel.intent.chatId, "root-1");
      assert.equal(cancel.intent.childId, "c1");
    }
    const answer = validatePanelIntent(
      { command: "chat/permission-answer", chatId: "root-1", childId: "c1", interactionId: "pi-1", optionId: "allow" },
      childCards,
    );
    assert.equal(answer.accepted, true);
    const elicit = validatePanelIntent(
      { command: "chat/elicitation-answer", chatId: "root-1", childId: "c1", interactionId: "ei-1", action: "cancel" },
      childCards,
    );
    assert.equal(elicit.accepted, true);
  });

  it("WR-04: answer intents match the card's frozen owner — cross-owner answers die at the validator", () => {
    const mixed = state({
      pendingInteractions: [
        { kind: "permission", interactionId: "root-p", options: ["allow", "deny"] },
        { kind: "permission", interactionId: "child-c1", childId: "c1", options: ["allow", "deny"] },
        { kind: "permission", interactionId: "child-c2", childId: "c2", options: ["allow", "deny"] },
        { kind: "elicitation", interactionId: "child-e-c1", childId: "c1", options: [], mode: "form" },
      ],
    });
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      // A childId-declaring answer on a ROOT-owned card.
      [{ command: "chat/permission-answer", chatId: "root-1", childId: "c1", interactionId: "root-p", optionId: "allow" }, /does not own/],
      // A sibling's childId on another child's card.
      [{ command: "chat/permission-answer", chatId: "root-1", childId: "c2", interactionId: "child-c1", optionId: "allow" }, /does not own/],
      // A childless answer on a child-owned card (fail closed).
      [{ command: "chat/permission-answer", chatId: "root-1", interactionId: "child-c1", optionId: "allow" }, /does not own/],
      // Elicitation answers: same matrix.
      [{ command: "chat/elicitation-answer", chatId: "root-1", childId: "c2", interactionId: "child-e-c1", action: "cancel" }, /does not own/],
      [{ command: "chat/elicitation-answer", chatId: "root-1", interactionId: "child-e-c1", action: "cancel" }, /does not own/],
    ];
    for (const [payload, reason] of cases) {
      const verdict = validatePanelIntent(payload, mixed);
      assert.equal(verdict.accepted, false, JSON.stringify(payload));
      assert.match(verdict.reason, reason);
    }
    // The matching rows still pass.
    assert.equal(validatePanelIntent(
      { command: "chat/permission-answer", chatId: "root-1", childId: "c1", interactionId: "child-c1", optionId: "allow" },
      mixed,
    ).accepted, true);
    assert.equal(validatePanelIntent(
      { command: "chat/permission-answer", chatId: "root-1", interactionId: "root-p", optionId: "allow" },
      mixed,
    ).accepted, true);
    assert.equal(validatePanelIntent(
      { command: "chat/elicitation-answer", chatId: "root-1", childId: "c1", interactionId: "child-e-c1", action: "cancel" },
      mixed,
    ).accepted, true);
  });

  it("connection-wide auth/recovery intents with children present name and operate on the owning root only", () => {
    // With a child present in the session tree, auth/recovery still key on
    // the ROOT chatId: accepted only when they name the owning root, and a
    // child reference on them is rejected outright (never a child-posed id).
    const authState = state({
      authFlow: { chatId: "root-1", state: "waiting-pick", methodIds: ["m1"] },
      crashed: true,
    });
    const onRoot = validatePanelIntent({ command: "chat/auth-pick", chatId: "root-1", methodId: "m1" }, authState);
    assert.equal(onRoot.accepted, true, "auth intent naming the owning root is accepted");
    const foreignRoot = validatePanelIntent({ command: "chat/auth-pick", chatId: "other-root", methodId: "m1" }, authState);
    assert.equal(foreignRoot.accepted, false);
    const childPosed = validatePanelIntent(
      { command: "chat/auth-pick", chatId: "root-1", childId: "c1", methodId: "m1" },
      authState,
    );
    assert.equal(childPosed.accepted, false, "a child-posed id is rejected at the restricted allowlist");
    const recovery = validatePanelIntent({ command: "chat/reconnect", chatId: "root-1" }, authState);
    assert.equal(recovery.accepted, true);
    const recoveryChild = validatePanelIntent({ command: "chat/reconnect", chatId: "root-1", childId: "c1" }, authState);
    assert.equal(recoveryChild.accepted, false);
  });

  it("chat/queue-show is accepted only in the owning chat with a bounded non-empty id (no strict extra keys)", () => {
    const ok = validatePanelIntent({ command: "chat/queue-show", chatId: "root-1", id: "q-1" }, state());
    assert.equal(ok.accepted, true);
    if (ok.accepted) assert.deepEqual(ok.intent, { command: "chat/queue-show", chatId: "root-1", id: "q-1" });
    for (const id of ["", "x".repeat(129), 42, undefined]) {
      const verdict = validatePanelIntent({ command: "chat/queue-show", chatId: "root-1", id }, state());
      assert.equal(verdict.accepted, false, `id ${String(id)}`);
    }
    const foreign = validatePanelIntent({ command: "chat/queue-show", chatId: "other", id: "q-1" }, state());
    assert.equal(foreign.accepted, false, "foreign owning chat rejected");
    const extra = validatePanelIntent({ command: "chat/queue-show", chatId: "root-1", id: "q-1", forged: true }, state());
    assert.equal(extra.accepted, false);
    if (!extra.accepted) assert.match(extra.reason, /unexpected field: forged/);
  });

  it("root-keyed commands without a child reference keep their current semantics (no regression)", () => {
    const send = validatePanelIntent({ command: "chat/send", chatId: "root-1", text: "hello" }, state());
    assert.equal(send.accepted, true);
    const draft = validatePanelIntent({ command: "chat/draft", chatId: "root-1", text: "d" }, state());
    assert.equal(draft.accepted, true);
  });
});

describe("forged root-shaped intents during child display (21-03, AC-07/T-21-02)", () => {
  // show-child is a DISTINCT PanelViewName carrying the owning ROOT chatId —
  // the send-family view gates require plain show-chat, so every root-shaped
  // mutation intent dies here, before any protocol frame or root-state write.
  const childView = state({ view: "show-child" });

  const forged: Array<[string, Record<string, unknown>]> = [
    ["chat/send", { chatId: "root-1", text: "forged root prompt" }],
    ["chat/draft", { chatId: "root-1", text: "forged draft" }],
    ["chat/queue-remove", { chatId: "root-1", id: "q1" }],
    ["chat/queue-clear", { chatId: "root-1" }],
    ["chat/queue-show", { chatId: "root-1", id: "q1" }],
    ["chat/attach", { chatId: "root-1" }],
    ["chat/attach-remove", { chatId: "root-1", attachmentId: "a1" }],
    ["chat/attach-paste-uri", { chatId: "root-1", uri: "file:///etc/passwd" }],
    ["chat/cancel-turn", { chatId: "root-1" }],
    ["chat/popup-state", { chatId: "root-1", open: true }],
    ["ui/composer-height", { px: 200 }],
  ];

  for (const [command, payload] of forged) {
    it(`rejects a root-shaped ${command} while the show-child view is displayed`, () => {
      const verdict = validatePanelIntent({ command, ...payload }, childView);
      assert.equal(verdict.accepted, false);
      assert.match(verdict.reason, /outside the chat view/);
    });
  }

  it("connection-wide auth/recovery still key on the owning ROOT from the child flow (INSP-03)", () => {
    const authState = state({
      view: "show-child",
      authFlow: { chatId: "root-1", state: "waiting-pick", methodIds: ["m1"] },
      crashed: true,
      recovery: { chatId: "root-1", retryable: true, offersNewSession: false },
      pendingNewSessionChatId: "root-1",
    });
    assert.equal(validatePanelIntent({ command: "chat/auth-pick", chatId: "root-1", methodId: "m1" }, authState).accepted, true);
    assert.equal(validatePanelIntent({ command: "chat/reconnect", chatId: "root-1" }, authState).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/retry", chatId: "root-1" }, authState).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "root-1" }, authState).accepted,
      true,
    );
    // A foreign chatId still dies at the ownership check.
    assert.equal(validatePanelIntent({ command: "chat/reconnect", chatId: "other" }, authState).accepted, false);
  });

  it("child/cancel-work validates from the child view too (carries the owning root chatId)", () => {
    const verdict = validatePanelIntent(
      { command: "child/cancel-work", chatId: "root-1", childId: "c1" },
      childView,
    );
    assert.equal(verdict.accepted, true);
  });

  it("21-03 panel dispatch gate: a validated child/cancel-work requires announced-child membership (T-21-05)", () => {
    // The panel dispatch case routes entry.chat.cancelChildWork only after
    // this validation — the row pins the membership gate the dispatch rides.
    const withChildren = state({
      view: "show-child",
      childIdsByChat: { "root-1": ["c1"] },
    });
    assert.equal(
      validatePanelIntent({ command: "child/cancel-work", chatId: "root-1", childId: "c1" }, withChildren).accepted,
      true,
    );
  });

  it("21-03 panel dispatch gate: a forged/foreign childId is inert (never dispatched)", () => {
    const withChildren = state({
      view: "show-child",
      childIdsByChat: { "root-1": ["c1"] },
    });
    // Forged childId — announced nowhere.
    const forged = validatePanelIntent(
      { command: "child/cancel-work", chatId: "root-1", childId: "ghost" },
      withChildren,
    );
    assert.equal(forged.accepted, false);
    assert.match(forged.reason, /unknown child/);
    // Announced on ANOTHER root — the cross-root targeting dies too.
    const otherRoot = state({
      view: "show-child",
      chatId: "root-1",
      childIdsByChat: { "root-2": ["c1"] },
    });
    const foreign = validatePanelIntent(
      { command: "child/cancel-work", chatId: "root-1", childId: "c1" },
      otherRoot,
    );
    assert.equal(foreign.accepted, false);
  });
});
