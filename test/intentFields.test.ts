// Shared wire field parsers (S08-F1), bounded verdict helpers (S13-F6),
// captured-turn rules (S13-F4) and the shared partial-form intent rule (S06-F6).
// Pure state-in/verdict-out — no hosts, no transport.

import assert from "node:assert/strict";
import { boundedBase64, boundedString } from "../src/protocol/intentVerdict.js";
import { parseAutoApproveFields, parseDismissHealthFields, parseViewportFields } from "../src/wire/intentFields.js";
import { capturedTurnOf } from "../src/wire/intentRules/shared.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";

const state = (over: Partial<PanelHostState> = {}): PanelHostState => ({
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
  ...over,
});

describe("shared wire field parsers (S08-F1)", () => {
  it("parses a paired dismissal identity with caller wording", () => {
    const messages = { generation: "bad gen", turnToken: "bad token", pair: "need both" };
    assert.deepEqual(parseDismissHealthFields({ generation: 3, turnToken: 7 }, messages), {
      ok: true,
      fields: { generation: 3, turnToken: 7 },
    });
    assert.deepEqual(parseDismissHealthFields({}, messages), { ok: true, fields: {} });
    assert.deepEqual(parseDismissHealthFields({ generation: 0, turnToken: 7 }, messages), { ok: false, reason: "bad gen" });
    assert.deepEqual(parseDismissHealthFields({ generation: 3, turnToken: 1.5 }, messages), { ok: false, reason: "bad token" });
    assert.deepEqual(parseDismissHealthFields({ generation: 3 }, messages), { ok: false, reason: "need both" });
  });

  it("parses the auto-approve boolean with caller wording", () => {
    const messages = { enabled: "needs a bool" };
    assert.deepEqual(parseAutoApproveFields({ enabled: true }, messages), { ok: true, fields: { enabled: true } });
    assert.deepEqual(parseAutoApproveFields({ enabled: "yes" }, messages), { ok: false, reason: "needs a bool" });
  });

  it("parses the viewport fields with caller wording and the shared anchor cap", () => {
    const messages = { anchorItemId: "bad anchor", pinned: "bad pin" };
    assert.deepEqual(parseViewportFields({ anchorItemId: "item-1", pinned: false }, messages), {
      ok: true,
      fields: { anchorItemId: "item-1", pinned: false },
    });
    assert.deepEqual(parseViewportFields({ pinned: true }, messages), { ok: true, fields: { pinned: true } });
    assert.deepEqual(parseViewportFields({ anchorItemId: "", pinned: true }, messages), {
      ok: true,
      fields: { anchorItemId: "", pinned: true },
    });
    assert.deepEqual(parseViewportFields({ anchorItemId: "a".repeat(257), pinned: true }, messages), {
      ok: false,
      reason: "bad anchor",
    });
    assert.deepEqual(parseViewportFields({ pinned: "yes" }, messages), { ok: false, reason: "bad pin" });
  });
});

describe("bounded verdict helpers (S13-F6)", () => {
  it("boundedString rejects non-strings, empty unless allowed, and over-cap strings", () => {
    assert.equal(boundedString({ x: "ok" }, "x", 2, "bad x"), "ok");
    assert.deepEqual(boundedString({ x: 7 }, "x", 2, "bad x"), { accepted: false, reason: "bad x" });
    assert.deepEqual(boundedString({ x: "" }, "x", 2, "bad x"), { accepted: false, reason: "bad x" });
    assert.equal(boundedString({ x: "" }, "x", 2, "bad x", { allowEmpty: true }), "");
    assert.deepEqual(boundedString({ x: "abc" }, "x", 2, "bad x"), { accepted: false, reason: "bad x" });
  });

  it("boundedBase64 keeps the missing/too-long/malformed check order", () => {
    const reasons = { missing: "missing", tooLong: "too long", malformed: "malformed" };
    assert.equal(boundedBase64({ b: "eA==" }, "b", 4, reasons), "eA==");
    assert.deepEqual(boundedBase64({}, "b", 4, reasons), { accepted: false, reason: "missing" });
    assert.deepEqual(boundedBase64({ b: "" }, "b", 4, reasons), { accepted: false, reason: "missing" });
    assert.deepEqual(boundedBase64({ b: "AAAAA" }, "b", 4, reasons), { accepted: false, reason: "too long" });
    assert.deepEqual(boundedBase64({ b: "!!!!" }, "b", 4, reasons), { accepted: false, reason: "malformed" });
    assert.deepEqual(boundedBase64({ b: "eA=" }, "b", 4, reasons), { accepted: false, reason: "malformed" });
  });
});

describe("captured turn identity rules (S13-F4)", () => {
  it("capturedTurnOf accepts partial pairs only when paired is false", () => {
    assert.deepEqual(capturedTurnOf({ generation: 2 }, { paired: false }), { ok: true, fields: { generation: 2 } });
    assert.deepEqual(capturedTurnOf({ generation: 2 }, { paired: true }), { ok: false, kind: "pair" });
    assert.deepEqual(capturedTurnOf({ generation: 2, turnToken: 3 }, { paired: true }), {
      ok: true,
      fields: { generation: 2, turnToken: 3 },
    });
    assert.deepEqual(capturedTurnOf({ generation: 0 }, { paired: false }), { ok: false, kind: "generation" });
    assert.deepEqual(capturedTurnOf({ turnToken: 1.5 }, { paired: false }), { ok: false, kind: "turnToken" });
  });

  it("chat/cancel-turn still admits an identity-less cancel and a lone captured field", () => {
    const bare = validatePanelIntent({ command: "chat/cancel-turn", chatId: "c1" }, state());
    assert.deepEqual(bare, { accepted: true, intent: { command: "chat/cancel-turn", chatId: "c1" } });
    const lone = validatePanelIntent({ command: "chat/cancel-turn", chatId: "c1", generation: 2 }, state());
    assert.equal(lone.accepted, true);
  });

  it("chat/cancel-turn hardens every present field to a positive integer", () => {
    for (const generation of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1"]) {
      const verdict = validatePanelIntent({ command: "chat/cancel-turn", chatId: "c1", generation }, state());
      assert.deepEqual(verdict, { accepted: false, reason: "invalid captured generation" }, `generation ${String(generation)}`);
    }
    for (const turnToken of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1"]) {
      const verdict = validatePanelIntent({ command: "chat/cancel-turn", chatId: "c1", turnToken }, state());
      assert.deepEqual(verdict, { accepted: false, reason: "invalid captured turn token" }, `turnToken ${String(turnToken)}`);
    }
  });

  it("chat/dismiss-health keeps its paired identity reason wording", () => {
    assert.deepEqual(
      validatePanelIntent({ command: "chat/dismiss-health", chatId: "c1", generation: 2 }, state()),
      { accepted: false, reason: "generation and turnToken must travel together" },
    );
    assert.deepEqual(
      validatePanelIntent({ command: "chat/dismiss-health", chatId: "c1", generation: 0, turnToken: 1 }, state()),
      { accepted: false, reason: "invalid captured generation" },
    );
    assert.deepEqual(
      validatePanelIntent({ command: "chat/dismiss-health", chatId: "c1", generation: 1, turnToken: 1 }, state()),
      { accepted: true, intent: { command: "chat/dismiss-health", chatId: "c1", generation: 1, turnToken: 1 } },
    );
  });
});

describe("chat/partial-form on the shared intent surface (S06-F6)", () => {
  const formState = (over: Partial<PanelHostState> = {}) => state({
    pendingInteractions: [{ kind: "elicitation", interactionId: "f1", mode: "form", options: [] }],
    ...over,
  });

  it("accepts a pending root form and returns the parsed copy", () => {
    const raw = { command: "chat/partial-form", chatId: "c1", interactionId: "f1", values: { note: "x", tags: ["a"] } };
    const verdict = validatePanelIntent(raw, formState());
    assert.equal(verdict.accepted, true);
    if (verdict.accepted) {
      assert.deepEqual(verdict.intent, {
        command: "chat/partial-form",
        chatId: "c1",
        interactionId: "f1",
        values: { note: "x", tags: ["a"] },
      });
    }
  });

  it("rejects an unknown card, a non-form card, malformed values and unknown keys", () => {
    assert.deepEqual(
      validatePanelIntent({ command: "chat/partial-form", chatId: "c1", interactionId: "gone", values: {} }, formState()),
      { accepted: false, reason: "no pending form request for this interaction" },
    );
    assert.equal(
      validatePanelIntent(
        { command: "chat/partial-form", chatId: "c1", interactionId: "u1", values: {} },
        formState({ pendingInteractions: [{ kind: "elicitation", interactionId: "u1", mode: "url", options: [] }] }),
      ).accepted,
      false,
    );
    assert.deepEqual(
      validatePanelIntent(
        { command: "chat/partial-form", chatId: "c1", interactionId: "f1", values: { nested: { a: 1 } } },
        formState(),
      ),
      { accepted: false, reason: 'partial form value for "nested" is not a bounded primitive' },
    );
    const extra = validatePanelIntent(
      { command: "chat/partial-form", chatId: "c1", interactionId: "f1", values: {}, forged: true },
      formState(),
    );
    assert.equal(extra.accepted, false);
    if (!extra.accepted) assert.match(extra.reason, /unexpected field: forged/);
  });

  it("matches the frozen child owner in the child view", () => {
    const childView = formState({
      view: "show-child",
      pendingInteractions: [{ kind: "elicitation", interactionId: "fc", childId: "kid", mode: "form", options: [] }],
    });
    const ok = validatePanelIntent(
      { command: "chat/partial-form", chatId: "c1", childId: "kid", interactionId: "fc", values: { note: "x" } },
      childView,
    );
    assert.equal(ok.accepted, true);
    if (ok.accepted) {
      assert.deepEqual(ok.intent, {
        command: "chat/partial-form",
        chatId: "c1",
        childId: "kid",
        interactionId: "fc",
        values: { note: "x" },
      });
    }
    assert.deepEqual(
      validatePanelIntent(
        { command: "chat/partial-form", chatId: "c1", childId: "other", interactionId: "fc", values: {} },
        childView,
      ),
      { accepted: false, reason: "child-targeted answer does not own this interaction" },
    );
    assert.equal(
      validatePanelIntent(
        { command: "chat/partial-form", chatId: "c1", interactionId: "fc", values: {} },
        childView,
      ).accepted,
      false,
    );
  });
});
