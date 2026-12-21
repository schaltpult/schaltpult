// Extracted from ./sessionOptions.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 05-04 Task 1 (D-01..D-04, UI-08): the session-options state machine —
// never-both capture, serialized optimistic-apply RPC queue, complete-state
// replacement, rollback on error, and the chat/option-select contract gate.

import assert from "node:assert/strict";
import { createRpcQueue } from "../src/chat/sessionOptions.js";
import { type HostHarness } from "./support/panelHostHarness.js";

describe("session options", () => {
  describe("never-both gate (pure)", () => {

    it("FIFO rpc queue: rapid picks serialize in order, none dropped, failures don't stall the chain", async () => {
      const enqueue = createRpcQueue();
      const order: string[] = [];
      const slow = enqueue(async () => { await new Promise((r) => setTimeout(r, 20)); order.push("slow"); return 1; });
      const afterFail = enqueue(async () => { order.push("after-fail"); throw new Error("x"); });
      const last = enqueue(async () => { order.push("last"); return 3; });
      await Promise.allSettled([slow, afterFail, last]);
      assert.deepEqual(order, ["slow", "after-fail", "last"]);
    });
  });
});

// --- 05-04/06.1: status-bar selects (D-01/D-02) + options panel (D-01) renderer ---

import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { PANEL_STYLES } from "../src/webview/styles.js";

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
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "nobs", sessionOptions, autoApprove });
}

function findId(r: ReturnType<typeof renderer>, id: string): FakeElement {
  const el = r.root.find((e) => (e.id === id || e.dataset.role === id));
  assert.ok(el, `missing #${id}`);
  return el!;
}

describe("status bar", () => {
  it("renders one native select per active picker plus the Session options opener inside [data-role='bottom']'s status bar", () => {
    const r = renderer(false);
    primeChat(r);
    const bar = findId(r, "status-bar");
    assert.equal(bar.parent, findId(r, "bottom"), "the bar lives inside [data-role='bottom']");
    // 39-03: both control kinds carry .session-control; Model is the combobox.
    const controls = bar.querySelectorAll(".session-control");
    assert.deepEqual(controls.map((el) => el.dataset.configId), ["mode", "model"]);
    const mode = bar.querySelectorAll("select").find((s) => s.dataset.configId === "mode")!;
    assert.equal(mode.getAttribute("aria-label"), "Mode");
    assert.equal(mode.value, "a");
    const model = controls.find((el) => el.dataset.configId === "model")!;
    assert.ok(model.classList.contains("model-picker"), "Model mounts the shared combobox");
    const modelInput = model.querySelectorAll(".model-picker-input");
    assert.equal(modelInput.length, 1, "one combobox input");
    assert.equal(modelInput[0]!.value, "Small", "seeded with the current label");
    const opener = findId(r, "options-opener");
    assert.equal(opener.tag, "button");
    assert.equal(opener.textContent, "Session options");
    assert.equal(opener.getAttribute("aria-label"), "Open session options");
  });

  it("selects are native controls in the tab order; changing one posts chat/option-select (D-01/D-02)", () => {
    const r = renderer(false);
    primeChat(r);
    const bar = findId(r, "status-bar");
    const controls = bar.querySelectorAll(".session-control");
    assert.ok(controls.length >= 2, "one control per picker, no custom keybindings needed");
    const sel = bar.querySelectorAll("select").find((s) => s.dataset.configId === "mode")!;
    sel.value = "b";
    sel.dispatch("change");
    assert.deepEqual({ ...r.sent.at(-1) }, { command: "chat/option-select", chatId: "c", configId: "mode", value: "b" });
  });

  it("PANEL_STYLES: bar text uses --vscode-ui-font-size2 and selects are themed via --vscode-dropdown-* tokens", () => {
    assert.ok(/\[data-role='status-bar'\] \{[^}]*var\(--vscode-ui-font-size2/.test(PANEL_STYLES), "compact bar text");
    assert.ok(/\[data-role='status-bar'\] \.status-controls select \{[^}]*var\(--vscode-dropdown-background/.test(PANEL_STYLES),
      "selects use theme variables, no browser-default chrome");
  });
});

describe("options panel", () => {

  it("pick applies optimistically: value swaps + 'applying…', controls stay enabled, intent emitted", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    const panel = findId(r, "options-panel");
    const modeSel = panel.querySelectorAll("select").find((el) => el.dataset.configId === "mode")!;
    modeSel.value = "b";
    modeSel.dispatch("change");
    assert.ok(r.sent.some((m) => m.command === "chat/option-select" && m.configId === "mode" && m.value === "b"),
      "chat/option-select intent posted");
    const fresh = findId(r, "options-panel");
    const pending = fresh.querySelector(".pending-label")!;
    assert.equal(pending.textContent, "applying…");
    assert.equal(fresh.querySelectorAll("select").every((b) => !b.disabled), true, "controls stay enabled (D-03)");
    assert.equal(fresh.querySelectorAll("select").find((el) => el.dataset.configId === "mode")!.value, "b",
      "value swapped immediately");
  });
});
