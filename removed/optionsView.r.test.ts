// Extracted from ./optionsView.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-25 Task 2 (U04 + R03/A06 options/status portion): the extracted
// optionsView component and in-place status-bar control updates — native
// labeled selects with canonical grouping, keyed config-identity patching,
// focused-control identity through unrelated pushes, and component-local
// focus fallback on genuine removal — through the shared fakeDom harness
// running the compiled production renderer.

import assert from "node:assert";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const VIEW_OPTIONS = {
  source: "configOptions",
  options: [
    {
      id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [
        { value: "a", label: "Ask" },
        { value: "b", label: "Build" },
        { value: "c", label: "Code", group: "Power" },
      ],
    },
    {
      id: "temp", name: "Temperature", category: "thought_level", currentValue: "low",
      values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }],
    },
  ],
};

// 39-03: a Model-category picker renders the shared combobox; the filter
// fixture keeps enough rows (and two groups) to exercise narrowing.
const MODEL_VALUES = Array.from({ length: 12 }, (_, i) => ({
  value: `m${i}`,
  label: i === 3 ? "Claude Sonnet 4.5" : `Model ${i}`,
  group: i < 6 ? "Anthropic" : "Other",
}));

const MODEL_PICKER = {
  id: "model", name: "Model", category: "model", currentValue: "m0", values: MODEL_VALUES,
};

const MODEL_VIEW_OPTIONS = {
  source: "configOptions",
  options: [VIEW_OPTIONS.options[0], VIEW_OPTIONS.options[1], MODEL_PICKER],
};

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "nobs",
    sessionOptions: VIEW_OPTIONS, ...extra,
  });
}

function pushOptions(r: ReturnType<typeof renderer>, options: unknown, usage: unknown = null): void {
  r.receive({ t: "session-meta", chatId: "c", bannerTitle: "nobs", usage, sessionOptions: options } as never);
}

function panelRow(r: ReturnType<typeof renderer>, configId: string): FakeElement {
  const panel = r.root.find((e) => e.dataset.role === "options-panel");
  assert.ok(panel, "options panel open");
  const row = panel!.find((e) => e.dataset.configId === configId && e.classList.contains("picker"));
  assert.ok(row, `panel row for ${configId}`);
  return row!;
}

function panelModelInput(r: ReturnType<typeof renderer>): FakeElement {
  const input = panelRow(r, "model").querySelector(".model-picker-input");
  assert.ok(input, "panel model combobox input");
  return input!;
}

describe("U04: optionsView native panel controls (06.2-25)", () => {
  it("38-01: shows the static Escape hint without changing the dialog's accessible name", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    const hint = panel.querySelector(".options-hint");
    assert.ok(hint, ".options-hint rendered");
    assert.equal(hint!.textContent, "Esc closes options");
    assert.equal(hint!.tag, "div", "plain text, not a button");
    assert.equal(panel.getAttribute("aria-label"), "Session options");
  });
});

describe("39-03: model-category combobox in the options panel", () => {

  it("(h) a focused, Escape-closed panel combobox follows a pushed currentValue (WR-01)", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const input = panelModelInput(r);
    input.focus();
    input.dispatch("focus");
    input.dispatch("keydown", { key: "Escape" });
    assert.equal(input.getAttribute("aria-expanded"), "false", "list closed");
    assert.equal(r.document.activeElement, input, "input still focused");
    pushOptions(r, {
      source: "configOptions",
      options: [VIEW_OPTIONS.options[0], VIEW_OPTIONS.options[1], { ...MODEL_PICKER, currentValue: "m5" }],
    });
    assert.equal(panelModelInput(r), input, "same input node");
    assert.equal(input.value, "Model 5", "closed focused input resyncs to the pushed label");
  });
});
