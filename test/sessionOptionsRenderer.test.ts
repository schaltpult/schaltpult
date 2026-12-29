// 05-04/06.1 (D-01/D-02): the options panel renderer through the shared
// fake DOM harness.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const VIEW_OPTIONS = {
  source: "configOptions",
  options: [
    { id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
    { id: "model", name: "Model", category: "model", currentValue: "x",
      values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
  ],
};

function primeChat(r: ReturnType<typeof renderer>, sessionOptions: unknown = VIEW_OPTIONS, autoApprove = false): void {
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent", sessionOptions, autoApprove });
}

function findId(r: ReturnType<typeof renderer>, id: string): FakeElement {
  const el = r.root.find((e) => (e.id === id || e.dataset.role === id));
  assert.ok(el, `missing #${id}`);
  return el!;
}

function pickerOf(scope: FakeElement, configId: string): FakeElement {
  const root = scope.find((e) => e.classList.contains("model-picker") && e.dataset.configId === configId);
  assert.ok(root, `missing picker for ${configId}`);
  return root!;
}

function pickerInputOf(scope: FakeElement, configId: string): FakeElement {
  const input = pickerOf(scope, configId).querySelector(".model-picker-input");
  assert.ok(input, `missing picker input for ${configId}`);
  return input!;
}
describe("options panel", () => {
  it("opens as a dismissible dialog (aria-modal=false) with category headers and grouped values; Escape closes and restores focus", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    const panel = findId(r, "options-panel");
    assert.equal(panel.getAttribute("role"), "dialog");
    assert.equal(panel.getAttribute("aria-modal"), "false");
    assert.equal(panel.getAttribute("aria-label"), "Session options");
    assert.deepEqual(panel.querySelectorAll(".panel-cat").map((c) => c.textContent), ["Mode", "Model"]);
    assert.equal(panel.querySelectorAll("select").length, 0, "no native select remains");
    const modeInput = pickerInputOf(panel, "mode");
    assert.equal(modeInput.getAttribute("aria-label"), "Mode");
    assert.equal(modeInput.getAttribute("role"), "combobox");
    assert.deepEqual(
      pickerOf(panel, "mode").querySelectorAll(".model-picker-option-label").map((l) => l.textContent),
      ["Ask", "Build"],
    );
    const modelInput = pickerInputOf(panel, "model");
    assert.equal(modelInput.getAttribute("aria-label"), "Model", "Model row mounts the combobox");
    const close = panel.querySelector("[aria-label=\"Close session options\"]")!;
    assert.ok(close, "Close button");
    // Escape closes and restores focus to the opener control.
    panel.focus();
    panel.dispatch("keydown", { key: "Escape" });
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined, "panel closed");
    assert.equal(r.document.activeElement!.dataset.role, "options-opener", "focus restored to the opener");
    void close;
  });

  it("panel open/close posts the chat/popup-state signal (05-06 CROSS-03 seam)", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === true && m.chatId === "c"));
    findId(r, "options-panel").querySelector("[aria-label=\"Close session options\"]")!.click();
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false && m.chatId === "c"));
  });

  it("panel replaces the timeline surface; host pushes keep landing underneath", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    const timeline = findId(r, "timeline");
    assert.equal(timeline.style.display, "none", "timeline surface replaced while the panel is open");
    r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { type: "user", id: "u1", text: "hi" } } });
    assert.ok(timeline.querySelector('[data-id="u1"]'), "the timeline still receives pushes underneath");
  });

  it("panel sets what happens after a usage limit", () => {
    const r = renderer(false);
    primeChat(r, VIEW_OPTIONS, true);
    findId(r, "options-opener").click();
    const boxes = () => findId(r, "options-panel").querySelector(".auto-continue")!.querySelectorAll("input") as (FakeElement & { checked: boolean })[];
    const chosen = () => boxes().filter((box) => box.checked).map((box) => box.value);
    assert.deepEqual(chosen(), ["off"]);
    r.receive({ t: "queued-prompts", chatId: "c", count: 0, items: [], autoContinue: "short" });
    assert.deepEqual(chosen(), ["short"]);
    boxes()[2]!.dispatch("change");
    assert.ok(r.sent.some((m) => m.command === "chat/limit-auto" && m.mode === "any"));
  });

  it("panel auto-approve toggle reflects and drives the host boolean (D-06)", () => {
    const r = renderer(false);
    primeChat(r, VIEW_OPTIONS, true);
    findId(r, "options-opener").click();
    const box = findId(r, "options-panel").querySelector("input[type=\"checkbox\"]")! as FakeElement & { checked: boolean };
    assert.equal(box.checked, true, "reflects the host boolean from the show-chat tail");
    box.checked = false;
    box.dispatch("change");
    assert.ok(r.sent.some((m) => m.command === "chat/auto-approve-toggle" && m.enabled === false));
  });
});
