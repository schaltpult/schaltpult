// ui/display-mode — the renderer's report of a banner-toggle cycle. The choice
// is global: accepted from both chat surfaces, no chatId to own, a strict
// { kind, mode } payload.

import assert from "node:assert/strict";
import { describe, it } from "mocha";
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
  toolItems: [],
  sessionOptions: null,
  loadInProgressChatId: undefined,
  ...over,
});

const intent = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ command: "ui/display-mode", kind: "reasoning", mode: "collapsed", ...over });

describe("ui/display-mode intent", () => {
  it("is accepted from show-chat", () => {
    const verdict = validatePanelIntent(intent({ kind: "tool", mode: "show" }), state());
    assert.deepEqual(verdict, { accepted: true, intent: { command: "ui/display-mode", kind: "tool", mode: "show" } });
  });

  it("is accepted from show-child", () => {
    const verdict = validatePanelIntent(intent(), state({ view: "show-child" }));
    assert.deepEqual(verdict, { accepted: true, intent: { command: "ui/display-mode", kind: "reasoning", mode: "collapsed" } });
  });

  it("accepts a cycle to auto as an ordinary mode", () => {
    assert.equal(validatePanelIntent(intent({ mode: "auto" }), state()).accepted, true);
  });

  for (const view of ["welcome", "consent", "add-form", "transitioning"] as const) {
    it(`is rejected on ${view}`, () => {
      const verdict = validatePanelIntent(intent(), state({ view }));
      assert.equal(verdict.accepted, false);
      assert.equal(!verdict.accepted && verdict.reason, "ui/display-mode outside the chat view");
    });
  }

  it("is rejected for a bad kind, a bad mode, a missing field or a non-object", () => {
    for (const payload of [
      intent({ kind: "Reasoning" }),
      intent({ kind: "reasoniging" }),
      intent({ mode: "Show" }),
      intent({ mode: 42 }),
      { command: "ui/display-mode", kind: "reasoning" },
      { command: "ui/display-mode", mode: "hide" },
      { command: "ui/display-mode" },
    ]) {
      const verdict = validatePanelIntent(payload, state());
      assert.equal(verdict.accepted, false, JSON.stringify(payload));
      assert.equal(!verdict.accepted && verdict.reason, "invalid display mode", JSON.stringify(payload));
    }
  });

  it("an unknown key is refused naming the key", () => {
    for (const key of ["chatId", "extra"]) {
      const verdict = validatePanelIntent(intent({ [key]: "x" }), state());
      assert.equal(verdict.accepted, false);
      assert.equal(!verdict.accepted && verdict.reason, `unexpected field: ${key}`);
    }
  });

  it("the accepted intent is exactly { command, kind, mode }", () => {
    const verdict = validatePanelIntent(intent({ kind: "tool", mode: "hide" }), state());
    assert.ok(verdict.accepted);
    assert.deepEqual(JSON.parse(JSON.stringify(verdict.intent)), { command: "ui/display-mode", kind: "tool", mode: "hide" });
    assert.deepEqual(Object.keys(verdict.intent).sort(), ["command", "kind", "mode"]);
  });
});
