// 05-06 Task 1 (CROSS-03): the Escape precedence ladder — slash popup →
// options panel → elicitation form → permission card consume it; only
// otherwise does the turn cancel fire. Both belts: renderer consumption
// (preventDefault/stopPropagation) and the host schaltpult.popupOpen context key.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { loadHostPanel, startChat, requestClose } from "./support/panelHostHarness.js";

const MODE = {
  id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: "a",
  values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
};
const MODEL = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }],
};

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: { source: "configOptions", options: [MODE, MODEL] },
    availableCommands: [{ name: "build", description: "Build it", inputHint: "target" }],
    ...extra,
  });
}

function composer(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-input");
  assert.ok(el, "composer input");
  return el!;
}

function noCancel(r: ReturnType<typeof renderer>): void {
  assert.equal(
    r.sent.some((m) => m.command === "chat/cancel-turn"),
    false,
    "no cancel-turn intent may be posted while a popup/card holds focus",
  );
}

describe("escape routing", () => {
  it("slash popup open: Escape closes the popup, is consumed, and never cancels the turn", () => {
    const r = renderer(false);
    chat(r, { availableCommands: [{ name: "build", description: "Build it" }] });
    const el = composer(r);
    el.value = "/b";
    el.dispatch("input");
    const prevented = el.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(el.stoppedPropagation, true, "stopPropagation called");
    assert.equal(r.root.find((e) => e.dataset.role === "slash-popup"), undefined, "popup closed");
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false));
    noCancel(r);
  });

  it("options panel open: Escape closes the panel, restores opener focus, and never cancels", () => {
    const r = renderer(false);
    chat(r);
    const opener = r.root.find((e) => e.dataset.role === "options-opener")!;
    opener.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel");
    assert.ok(panel, "panel opened");
    const prevented = panel.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(panel.stoppedPropagation, true, "stopPropagation called");
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined, "panel closed");
    assert.equal(r.document.activeElement!.dataset.role, "options-opener", "focus returns to the opener control");
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false));
    noCancel(r);
  });

  it("CR-03: options panel open with composer focus and a running turn — Escape closes the panel, never cancels the turn", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const opener = r.root.find((e) => e.dataset.role === "options-opener")!;
    opener.click();
    assert.ok(r.root.find((e) => e.dataset.role === "options-panel"), "panel opened");
    const el = composer(r);
    const prevented = el.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(el.stoppedPropagation, true, "stopPropagation called");
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined, "panel closed");
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false));
    noCancel(r);
  });

  it("06.1 regression: Escape from the composer with the options panel open restores focus to [data-role='options-opener'] and emits popup-state", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true });
    const opener = r.root.find((e) => e.dataset.role === "options-opener")!;
    opener.click();
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === true),
      "opening from the bar emits popup-state open:true");
    const el = composer(r);
    const prevented = el.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined, "panel closed");
    assert.equal(r.document.activeElement!.dataset.role, "options-opener", "focus returns to the opener control");
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false));
    noCancel(r);
  });

  it("elicitation form focused: Escape is consumed by the card, form stays pending, no cancel", () => {
    const r = renderer(false);
    chat(r);
    r.receive({
      t: "interactions", chatId: "c", settled: [],
      interactions: [{
        kind: "elicitation", interactionId: "e1", message: "Branch name?",
        fields: [{ name: "branch", label: "Branch", control: "text", required: true }],
      }],
    });
    const card = r.root.find((e) => e.dataset.interactionId === "e1");
    assert.ok(card, "elicitation card rendered");
    const prevented = card!.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(card!.stoppedPropagation, true, "stopPropagation called");
    assert.equal(r.root.find((e) => e.dataset.interactionId === "e1"), card, "card stays pending");
    noCancel(r);
  });

  it("permission card focused: Escape is consumed by the card, card stays pending, no cancel", () => {
    const r = renderer(false);
    chat(r);
    r.receive({
      t: "interactions", chatId: "c", autoApprove: false, settled: [],
      interactions: [{
        kind: "permission", interactionId: "p1", title: "Run tool", toolKind: "execute",
        rawInput: "{\"command\":\"ls\"}", locations: [],
        options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
      }],
    });
    const cards = r.root.find((e) => e.dataset.role === "permission-cards");
    assert.ok(cards && cards.children.length > 0, "permission card rendered");
    const card = cards!.children[0];
    const prevented = card.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(card.stoppedPropagation, true, "stopPropagation called");
    assert.equal(r.root.find((e) => e.dataset.role === "permission-cards")!.children[0], card, "card stays pending");
    noCancel(r);
  });

  it("no popup or card, turn running: Escape posts chat/cancel-turn (existing behavior intact)", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const el = composer(r);
    const prevented = el.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "renderer consumes the key");
    assert.ok(r.sent.some((m) => m.command === "chat/cancel-turn" && m.chatId === "c"), "cancel intent posted");
  });

  it("no popup or card, turn idle: Escape posts nothing", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true });
    composer(r).dispatch("keydown", { key: "Escape" });
    noCancel(r);
  });

  it("belt 2: the host flips schaltpult.popupOpen on validated popup-state signals and clears it when the view leaves the chat", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    await h.receive({ command: "chat/popup-state", chatId, open: true });
    assert.equal(h.popupKeys.at(-1), true, "context key set while a popup is open");
    await h.receive({ command: "chat/popup-state", chatId, open: false });
    assert.equal(h.popupKeys.at(-1), false, "context key cleared when the popup closes");
    await h.receive({ command: "chat/popup-state", chatId, open: true });
    await requestClose(h, chatId);
    assert.equal(h.popupKeys.at(-1), false, "leaving the chat view clears a stale popup key");
  });

  it("the chatFocused key follows the attached webview and never outlives its document", async () => {
    const h = loadHostPanel();
    await h.receive({ command: "webview/focus", focused: true });
    await h.receive({ command: "webview/focus", focused: true });
    assert.deepEqual(h.focusKeys, [true], "set once while focused");
    await h.receive({ command: "webview/focus", focused: false });
    assert.equal(h.focusKeys.at(-1), false, "blur (palette, editor, terminal) clears it");
    await h.receive({ command: "webview/focus", focused: true });
    h.setViewVisible(false);
    assert.equal(h.focusKeys.at(-1), false, "a hidden view sends no blur");
    h.setViewVisible(true);
    await h.receive({ command: "webview/focus", focused: true });
    await h.panel.location.openInEditor();
    assert.equal(h.focusKeys.at(-1), false, "a move waits for the new document's report");
    h.sidebar.sendLate({ command: "webview/focus", focused: true });
    assert.equal(h.focusKeys.at(-1), false, "the retired sidebar document cannot set it");
    await h.receive({ command: "webview/focus", focused: true });
    assert.equal(h.focusKeys.at(-1), true, "the tab's own report does");
    h.dispose();
  });
});
