// 06.1 Plan 02 (BRIEF step 2): the status-bar module — shared editable
// pickers for session controls, optimistic apply via pendingPicks, rollback
// through option-error, and context statistics (currency-aware, unavailable-aware).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Element as FakeElement, textOf } from "./support/fakeDom.js";
import { renderer } from "./support/fakeDom.js";
import { barEntries, barLine, barMarkers } from "./support/messageBarDom.js";
import { buildStatusBar, buildPanelLite, type StatusBarState } from "../src/webview/statusBar.js";
import { childCostLine } from "../src/presentation/backgroundText.js";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import { clearFavoriteFailure, favoriteFailure, optionFailure, raiseFieldFailure } from "../src/messages/optionFailures.js";

const VIEW_OPTIONS: import("../src/webview/statusBar.js").SessionOptionsLite = {
  source: "configOptions" as const,
  options: [
    { id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
    { id: "model", name: "Model", category: "model", currentValue: "x",
      values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
  ],
};

// Model followed by another picker: UI-SPEC §10.3 places the favorite carrier
// directly after the Model control, not at the tail of the cluster.
const VIEW_WITH_THOUGHT: import("../src/webview/statusBar.js").SessionOptionsLite = {
  source: "configOptions" as const,
  options: [
    ...VIEW_OPTIONS.options,
    { id: "thought", name: "Thought", category: "thought", currentValue: "t1",
      values: [{ value: "t1", label: "Short" }, { value: "t2", label: "Long" }] },
  ],
};

// The pure builder uses the ambient `document` — the shared fake DOM's Element
// is the renderer surface; scoped install/restore keeps the process clean.
const g = globalThis as { document?: unknown };
function withDoc<T>(fn: () => T): T {
  const saved = g.document;
  // R2-4: the refreshed bar's icon opener needs the SVG factory too.
  g.document = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  };
  try {
    return fn();
  } finally {
    g.document = saved;
  }
}

function build(state: Partial<StatusBarState>, calls: { select: [string, string][]; open: number } =
  { select: [], open: 0 }, markers: Record<string, FakeElement> = {}): FakeElement {
  return withDoc(() => buildStatusBar(
    {
      sessionOptions: VIEW_OPTIONS,
      usage: null,
      pendingPicks: {},
      favorites: {},
      ...state,
    },
    {
      onSelect: (configId, value) => calls.select.push([configId, value]),
      onToggleFavorite: () => {},
      onOpenBackground: () => {}, onOpenOptions: () => { calls.open += 1; },
      markerFor: (field) => (markers[field] as unknown as HTMLElement | undefined) ?? null,
    },
  )) as unknown as FakeElement;
}

const controlElOf = (bar: FakeElement, configId: string): FakeElement => {
  const control = bar.querySelectorAll(".session-control").find((c) => c.dataset.configId === configId);
  assert.ok(control, `missing control for ${configId}`);
  return control!;
};
const inputOf = (bar: FakeElement, configId: string): FakeElement =>
  controlElOf(bar, configId).querySelector(".model-picker-input")!;
const optionRowOf = (bar: FakeElement, configId: string, label: string): FakeElement => {
  const row = controlElOf(bar, configId).querySelectorAll(".model-picker-option")
    .find((r) => r.querySelector(".model-picker-option-label")?.textContent === label);
  assert.ok(row, `missing option ${label} for ${configId}`);
  return row!;
};
const chooseOption = (bar: FakeElement, configId: string, label: string): void => {
  optionRowOf(bar, configId, label).click();
};

const findId = (el: FakeElement, id: string): FakeElement => {
  const hit = el.find((e) => e.id === id || e.dataset.role === id);
  assert.ok(hit, `missing #${id}`);
  return hit!;
};
const footerOf = (bar: FakeElement): FakeElement => findId(bar, "ctx-footer");
const meterOf = (bar: FakeElement): FakeElement => bar.find((e) => e.className.includes("ctx-meter"))!;

/** The host's center, publishing straight into the renderer. */
function hostFor(r: ReturnType<typeof renderer>) {
  return createMessageCenter({
    now: () => 1000,
    dismissals: { has: () => false, add: () => undefined },
    publish: (frame) => { r.receive(frame); },
  });
}

describe("status bar (module-level)", () => {
  describe("session controls", () => {
    it("renders one labeled shared picker per buildPanelLite picker for every category", () => {
      const bar = build({});
      const controlEls = bar.querySelectorAll(".session-control");
      assert.deepEqual(controlEls.map((c) => c.dataset.configId), ["mode", "model"]);
      assert.ok(controlEls.every((c) => c.classList.contains("model-picker")), "every control is the shared picker");
      const mode = controlEls[0]!;
      const modeInput = mode.querySelector(".model-picker-input")!;
      assert.equal(modeInput.getAttribute("aria-label"), "Mode");
      assert.equal(modeInput.getAttribute("role"), "combobox");
      assert.equal(modeInput.value, "Ask", "seeded with the committed label");
      assert.deepEqual(
        mode.querySelectorAll(".model-picker-option-label").map((l) => l.textContent),
        ["Ask", "Build"],
      );
      const modelInput = controlEls[1]!.querySelector(".model-picker-input")!;
      assert.equal(modelInput.value, "Small", "seeded with the committed label");
      assert.equal(modelInput.getAttribute("role"), "combobox");
    });

    it("non-Model pickers render no star controls or Favorites group", () => {
      const bar = build({ favorites: { mode: ["b"] } });
      const mode = controlElOf(bar, "mode");
      assert.equal(mode.querySelectorAll(".model-picker-star").length, 0, "host favorites never reach a non-Model picker");
      const headers = mode.querySelectorAll(".model-picker-group").map((g) => g.textContent);
      assert.equal(headers.includes("Favorites"), false, "no Favorites group without the capability");
    });

    it("non-Model grouped values render group headers in the status bar", () => {
      const bar = build({
        sessionOptions: {
          source: "configOptions",
          options: [{
            id: "mode", name: "Mode", category: "mode", currentValue: "a",
            values: [
              { value: "a", label: "Ask" },
              { value: "c", label: "Code", group: "Power" },
            ],
          }],
        },
      });
      const mode = controlElOf(bar, "mode");
      assert.deepEqual(
        mode.querySelectorAll(".model-picker-group").map((g) => g.textContent),
        ["Power"],
        "grouped non-Model values keep their group headers",
      );
      assert.deepEqual(
        mode.querySelectorAll(".model-picker-option-label").map((l) => l.textContent),
        ["Ask", "Code"],
      );
    });

    it("renders the combobox under the minimal createElement-only document (no activeElement)", () => {
      const bar = build({ favorites: { model: ["x"] } });
      const model = controlElOf(bar, "model");
      assert.ok(model, "bar builds without document.activeElement");
      const star = model.find((e) => e.classList.contains("model-picker-star"))!;
      assert.equal(star.getAttribute("aria-pressed"), "true", "host favorites reach the star");
    });

    it("pendingPicks override the picker value (optimistic apply)", () => {
      const bar = build({ pendingPicks: { mode: "b" } });
      assert.equal(inputOf(bar, "mode").value, "Build");
    });

    it("a value outside the advertised options never becomes the selection (WR-03)", () => {
      const stray = {
        ...VIEW_OPTIONS,
        options: [{ ...VIEW_OPTIONS.options[0]!, currentValue: "z" }],
      };
      const bar = build({ sessionOptions: stray });
      assert.equal(inputOf(bar, "mode").value, "z", "shows the agent's own value, never another advertised row's label");
      const barPick = build({ pendingPicks: { mode: "gone" } });
      assert.equal(inputOf(barPick, "mode").value, "Ask", "stale pending pick likewise cannot be selected");
    });

    it("fake-DOM select parity: an assigned value matching no option reads as empty (WR-03)", () => {
      const sel = new FakeElement("select");
      const opt = new FakeElement("option");
      opt.value = "a";
      sel.appendChild(opt);
      assert.equal(sel.value, "a", "unassigned default is the first option");
      sel.value = "nonexistent";
      assert.equal(sel.value, "", "real DOM leaves the select empty for a missing option value");
      sel.value = "a";
      assert.equal(sel.value, "a");
    });

    it("choosing an option invokes onSelect(configId, value)", () => {
      const calls = { select: [] as [string, string][], open: 0 };
      const bar = build({}, calls);
      chooseOption(bar, "mode", "Build");
      assert.deepEqual(calls.select, [["mode", "b"]]);
    });

    it("pending view (sessionOptions null) renders a compact pending placeholder, no controls", () => {
      const bar = build({ sessionOptions: null });
      assert.equal(bar.querySelectorAll(".session-control").length, 0);
      assert.equal(bar.querySelectorAll("select").length, 0);
      const note = bar.querySelector(".pending-note")!;
      assert.ok(note, "pending placeholder present");
      assert.equal(note.textContent, "Session options — pending");
    });

    it("refreshed: the pending note is a skeleton pill whose sentence stays as sr-only content", () => {
      const bar = build({ sessionOptions: null, presentation: "refreshed" });
      assert.equal(bar.dataset.presentation, "refreshed");
      const note = bar.querySelector(".pending-note")!;
      assert.ok(note.classList.contains("acp-skeleton"), "the pill carries the skeleton");
      assert.equal(textOf(note), "Session options — pending", "text locators keep their sentence");
      assert.ok(note.find((el) => el.classList.contains("sr-only")), "the sentence is visually hidden");
    });

    it("no blocks → Options control disabled with an accessible explanation; id preserved", () => {
      const bar = build({ sessionOptions: { source: "none" } });
      const opener = findId(bar, "options-opener");
      assert.equal(opener.tag, "button");
      assert.equal(opener.disabled, true);
      assert.equal(opener.getAttribute("aria-disabled"), "true");
      assert.equal(opener.title, "This agent has no session options");
    });

    it("enabled opener click invokes onOpenOptions", () => {
      const calls = { select: [] as [string, string][], open: 0 };
      const bar = build({}, calls);
      findId(bar, "options-opener").click();
      assert.equal(calls.open, 1);
    });

    it("long picker names/labels (non-Model shared picker): aria-label + title carry the full name; option label verbatim", () => {
      const long = "M".repeat(140);
      const bar = withDoc(() => buildStatusBar(
        {
          sessionOptions: {
            source: "configOptions" as const,
            options: [{
              id: "temp", name: long, category: "thought_level", currentValue: "x",
              values: [{ value: "x", label: `${long} edition` }],
            }],
          },
          usage: null,
          pendingPicks: {},
          favorites: {},
        },
        { onSelect: () => {}, onToggleFavorite: () => {}, onOpenBackground: () => {}, onOpenOptions: () => {} },
      )) as unknown as FakeElement;
      const input = bar.querySelector(".model-picker-input")!;
      assert.equal(input.getAttribute("aria-label"), long, "full name on aria-label");
      assert.equal(input.title, long, "full name on title");
      const row = bar.querySelector(".model-picker-option-label")!;
      assert.equal(row.textContent, `${long} edition`, "label never truncated in the DOM");
    });

    it("long picker names/labels (Model combobox): aria-label + title full, rendered row label verbatim", () => {
      const long = "M".repeat(140);
      const bar = build({
        sessionOptions: {
          source: "configOptions",
          options: [{
            id: "model", name: long, category: "model", currentValue: "x",
            values: [{ value: "x", label: `${long} edition` }],
          }],
        },
      });
      const input = bar.find((e) => e.classList.contains("model-picker-input"))!;
      assert.equal(input.getAttribute("aria-label"), long, "full name on aria-label");
      assert.equal(input.title, long, "full name on title");
      const row = bar.find((e) => e.classList.contains("model-picker-option"))!;
      assert.ok(row, "the option row renders");
      assert.equal(row.querySelector(".model-picker-option-label")!.textContent, `${long} edition`,
        "label never truncated in the DOM (asserted on the label span, not the row)");
    });

    it("a field marker for an option name lands right after its picker; the error text is a bar entry", () => {
      const marker = new FakeElement("span");
      const bar = build({}, undefined, { "option:Mode": marker });
      const controls = bar.find((e) => e.classList.contains("status-controls"))!;
      const mode = controls.children.find((c) => c.dataset.configId === "mode")!;
      assert.equal(controls.children.indexOf(marker), controls.children.indexOf(mode) + 1, "after the Mode picker");
      assert.equal(bar.querySelector(".opt-error"), undefined, "the status bar no longer carries the error text");
    });

    it("buildPanelLite: modes source maps to one Mode picker; none maps to no blocks, not pending", () => {
      assert.deepEqual(buildPanelLite({ source: "modes", currentId: "m2", available: [
        { id: "m1", name: "Plan" }, { id: "m2", name: "Code" },
      ] }).blocks[0].pickers[0].currentValue, "m2");
      assert.deepEqual(buildPanelLite({ source: "none" }), { blocks: [], pending: false });
      assert.deepEqual(buildPanelLite(null), { blocks: [], pending: true });
    });
  });

  describe("context statistics", () => {
    it("renders `Context 42k/200k (21%) · $0.13`; cost omitted when absent", () => {
      const bar = build({ usage: { used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } } });
      assert.equal(footerOf(bar).textContent, "Context 42k/200k (21%) · $0.13");
      const noCost = build({ usage: { used: 42000, size: 200000 } });
      assert.equal(footerOf(noCost).textContent, "Context 42k/200k (21%)");
      const m = build({ usage: { used: 84137, size: 1000000 } });
      assert.equal(footerOf(m).textContent, "Context 84k/1m (8%)");
    });

    it("partial usage: percentage and meter need both numbers; used alone is a token count; nothing held is unavailable", () => {
      const both = build({ usage: { used: 25000, size: 100000, cost: { amount: 0.2, currency: "USD" } } });
      assert.equal(footerOf(both).textContent, "Context 25k/100k (25%) · $0.2");
      assert.equal(footerOf(both).title, "Context 25k/100k (25%) · $0.2");
      assert.notEqual(meterOf(both).style.display, "none", "both numbers → meter visible");
      assert.equal(meterOf(both).children[0]!.style.width, "25%");

      const usedOnly = build({ usage: { used: 42000, cost: { amount: 0.2, currency: "USD" } } });
      assert.equal(footerOf(usedOnly).textContent, "42k tokens · $0.2", "no invented percentage");
      assert.equal(footerOf(usedOnly).title, "42k tokens used · $0.2");
      assert.equal(footerOf(usedOnly).className, "ctx-footer", "no threshold state without a window size");
      assert.equal(meterOf(usedOnly).style.display, "none", "no capacity → no meter");

      const sizeOnly = build({ usage: { size: 100000, cost: { amount: 0.2, currency: "USD" } } });
      assert.equal(footerOf(sizeOnly).textContent, "$0.2", "size alone shows no token text");

      const costOnly = build({ usage: { cost: { amount: 0.2, currency: "USD" } } });
      assert.equal(footerOf(costOnly).textContent, "$0.2", "the cost line is independent of the context numbers");
      assert.equal(footerOf(costOnly).title, "$0.2");
      assert.equal(meterOf(costOnly).style.display, "none");

      const nothing = build({ usage: {}, presentation: "refreshed" });
      assert.equal(footerOf(nothing).textContent, "Context unavailable", "nothing held → no context text");
      assert.equal(footerOf(nothing).className, "ctx-footer sr-only");
      assert.equal(footerOf(nothing).dataset.state, "unavailable");
      assert.equal(meterOf(nothing).style.display, "none");
      assert.equal(childCostLine({}), "Cost: unknown");
      assert.equal(childCostLine({ cost: { amount: 0.2, currency: "USD" } }), "Cost: $0.2");
    });

    it("`Context unavailable` before the first report", () => {
      const bar = build({ usage: null });
      const footer = footerOf(bar);
      assert.equal(footer.textContent, "Context unavailable");
      assert.equal(footer.className, "ctx-footer");
    });

    it("refreshed: the footer declares unavailable/available; the native bar stays untouched", () => {
      assert.equal(footerOf(build({ usage: null })).dataset.state, undefined, "no state attribute natively");
      assert.equal(footerOf(build({ usage: null, presentation: "refreshed" })).dataset.state, "unavailable");
      assert.equal(footerOf(build({ usage: { used: 1, size: 10 }, presentation: "refreshed" })).dataset.state, "available");
    });

    it("capacity unavailable/zero → used-token count, no invented percentage", () => {
      const bar = build({ usage: { used: 42000, size: 0 } });
      assert.equal(footerOf(bar).textContent, "42k tokens");
      // A zero capacity hides the percentage, never a reported cost.
      const withCost = build({ usage: { used: 42000, size: 0, cost: { amount: 0.13, currency: "USD" } } });
      assert.equal(footerOf(withCost).textContent, "42k tokens · $0.13");
      assert.equal(footerOf(withCost).title, "42k tokens used · $0.13");
    });

    it("thresholds: >=85 hot, >=65 warn with paired title text; detail rides the title", () => {
      const at = (used: number): FakeElement => footerOf(build({
        usage: { used, size: 200000, cost: { amount: 0.13, currency: "USD" } },
      }));
      let f = at(128000); // 64%
      assert.equal(f.className, "ctx-footer");
      assert.ok(!f.title.includes("nearly full") && !f.title.includes("filling up"));
      assert.ok(f.title.includes("128k/200k"), "detail carries used/capacity");
      f = at(130000); // 65%
      assert.equal(f.className, "ctx-footer warn");
      assert.ok(f.title.startsWith("Context window is filling up"), "text paired with the color");
      f = at(170000); // 85%
      assert.equal(f.className, "ctx-footer hot");
      assert.ok(f.title.startsWith("Context window is nearly full"));
      f = at(172000); // 86% — still hot
      assert.equal(f.className, "ctx-footer hot");
    });

    it("currency: map symbols for USD/EUR/GBP, code fallback, String(amount) verbatim", () => {
      const text = (amount: number, currency: string): string =>
        footerOf(build({ usage: { used: 1, size: 100, cost: { amount, currency } } })).textContent;
      assert.equal(text(0.13, "USD"), "Context 1/100 (1%) · $0.13");
      assert.equal(text(1.5, "EUR"), "Context 1/100 (1%) · €1.5");
      assert.equal(text(2, "GBP"), "Context 1/100 (1%) · £2");
      assert.equal(text(500, "XYZ"), "Context 1/100 (1%) · XYZ 500", "unknown code renders the code itself");
      assert.equal(text(0.1, "USD"), "Context 1/100 (1%) · $0.1", "amount never locale-reformatted");
      assert.equal(text(1234567.891, "USD"), "Context 1/100 (1%) · $1234567.891", "large amounts verbatim");
      assert.equal(text(98765432.1, "JPY"), "Context 1/100 (1%) · JPY 98765432.1", "large unknown-currency amount: code + verbatim amount");
      assert.equal(text(0, "EUR"), "Context 1/100 (1%) · €0", "zero renders verbatim");
    });

    it("long values: cost strings verbatim with full detail on title; meter never substitutes for text", () => {
      const bar = build({ usage: { used: 199000, size: 200000, cost: { amount: 1234567.891, currency: "USD" } } });
      const footer = footerOf(bar);
      assert.equal(footer.textContent, "Context 199k/200k (100%) · $1234567.891", "long cost never truncated in the text");
      assert.ok(footer.title.includes("$1234567.891"), "full amount reachable on the title");
      assert.ok(footer.className.includes("hot"), "threshold text paired with the color");
      assert.ok(meterOf(bar).getAttribute("aria-hidden") === "true", "meter is decorative");
    });

    it("meter supplements the text and is hidden when capacity is unavailable", () => {
      const bar = build({ usage: { used: 42000, size: 200000 } });
      const meter = meterOf(bar);
      assert.notEqual(meter.style.display, "none", "meter visible when capacity is known");
      const fill = meter.children[0]!;
      assert.equal(fill.style.width, "21%");
      const hot = meterOf(build({ usage: { used: 190000, size: 200000 } }));
      assert.ok(hot.className.includes("hot"), "meter carries the threshold class");
      assert.equal(meterOf(build({ usage: null })).style.display, "none", "no capacity → no meter");
      assert.equal(meterOf(build({ usage: { used: 5, size: 0 } })).style.display, "none");
    });
  });

  it("safe rendering: the module never assigns innerHTML (T-06.1-03)", () => {
    const source = readFileSync(join(__dirname, "..", "src", "webview", "statusBar.js"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/innerHTML\s*=/.test(source), "statusBar.ts must render via textContent/attributes only");
  });
});

describe("status bar (renderer-level)", () => {
  const primeChat = (r: ReturnType<typeof renderer>, sessionOptions: unknown = VIEW_OPTIONS, usage: unknown = null): void =>
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
      sessionOptions, usage } as never);

  const controlOf = (r: ReturnType<typeof renderer>, configId: string): FakeElement => {
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    const control = bar.querySelectorAll(".session-control").find((c) => c.dataset.configId === configId);
    assert.ok(control, `missing control for ${configId}`);
    return control!;
  };

  const inputOf = (r: ReturnType<typeof renderer>, configId: string): FakeElement =>
    controlOf(r, configId).querySelector(".model-picker-input")!;

  const chooseOption = (r: ReturnType<typeof renderer>, configId: string, label: string): void => {
    const row = controlOf(r, configId).querySelectorAll(".model-picker-option")
      .find((option) => option.querySelector(".model-picker-option-label")?.textContent === label);
    assert.ok(row, `missing option ${label} for ${configId}`);
    row!.click();
  };

  it("the bar lives in [data-role='bottom'] below the composer; pickers and stats render there", () => {
    const r = renderer(false);
    primeChat(r);
    const bottom = r.root.find((e) => e.dataset.role === "bottom")!;
    const barAt = bottom.children.findIndex((c) => c.dataset.role === "status-bar");
    const composerAt = bottom.children.findIndex((c) => c.className === "composer");
    assert.ok(composerAt !== -1 && barAt === composerAt + 1, "status bar directly below the composer");
    const bar = bottom.children[barAt]!;
    assert.ok(bar.find((e) => e.dataset.role === "ctx-footer"), "stats cluster inside the bar");
    assert.equal(inputOf(r, "mode").value, "Ask");
  });

  it("choosing an option posts chat/option-select and applies optimistically", () => {
    const r = renderer(false);
    primeChat(r);
    chooseOption(r, "mode", "Build");
    assert.deepEqual({ ...r.sent.at(-1) }, { command: "chat/option-select", chatId: "c", configId: "mode", value: "b" });
    assert.equal(inputOf(r, "mode").value, "Build", "optimistic label sticks until the host answers");
  });

  it("option-error rolls the picker back; the sentence is a host bar entry", () => {
    const r = renderer(false);
    primeChat(r);
    const host = hostFor(r);
    chooseOption(r, "mode", "Build");
    raiseFieldFailure(host, optionFailure("c", "mode", "Mode", "rejected by agent"));
    r.receive({ t: "option-error", chatId: "c", optionName: "Mode", reason: "rejected by agent" } as never);
    assert.equal(inputOf(r, "mode").value, "Ask", "reverted to the host-authoritative value");
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    assert.equal(bar.querySelector(".opt-error"), undefined, "the error text left the status bar");
    assert.equal(barLine(r.root)?.text, "Couldn't set Mode: rejected by agent. Reverted.", "visible error entry in the message bar");
    const marker = barMarkers(r.root)[0]!;
    assert.ok(bar.contains(marker), "the picker carries a field marker");
    const modeControl = inputOf(r, "mode");
    assert.equal(bar.find((e) => e === marker)?.parent?.children.indexOf(marker),
      modeControl.parent!.children.indexOf(modeControl) + 1, "the marker sits right after the Mode picker");
  });

  it("session-meta refreshes both the pickers and the context stats in place", () => {
    const r = renderer(false);
    primeChat(r);
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent",
      usage: { used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } },
      sessionOptions: {
        source: "configOptions",
        options: [
          { id: "mode", name: "Mode", category: "mode", currentValue: "b",
            values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
        ],
      } } as never);
    assert.equal(inputOf(r, "mode").value, "Build", "authoritative push confirms the pick");
    assert.equal(r.root.find((e) => e.dataset.role === "ctx-footer")!.textContent, "Context 42k/200k (21%) · $0.13");
  });

  it("a usage-only session-meta push updates the bar in place — focus and pickers survive (WR-02)", () => {
    const r = renderer(false);
    primeChat(r, VIEW_OPTIONS, { used: 1000, size: 200000 });
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    const input = inputOf(r, "mode");
    input.focus();
    assert.equal(r.document.activeElement, input);
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent",
      usage: { used: 170000, size: 200000, cost: { amount: 0.4, currency: "USD" } } } as never);
    // Same bar element, same picker input — no replaceWith rebuild mid-turn.
    assert.equal(r.root.find((e) => e.dataset.role === "status-bar"), bar, "bar element survives in place");
    assert.equal(r.document.activeElement, input, "focus stays on the picker input");
    assert.equal(inputOf(r, "mode"), input);
    assert.equal(r.root.find((e) => e.dataset.role === "ctx-footer")!.textContent, "Context 170k/200k (85%) · $0.4");
    assert.ok(r.root.find((e) => e.dataset.role === "ctx-footer")!.className.includes("hot"), "threshold state applied in place");
  });

  it("an options push that drops a pending pick's value discards the stale pick (WR-03)", () => {
    const r = renderer(false);
    primeChat(r);
    chooseOption(r, "mode", "Build");
    assert.equal(inputOf(r, "mode").value, "Build");
    // Authoritative push no longer offers "b" and reports "a".
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent",
      usage: null,
      sessionOptions: {
        source: "configOptions",
        options: [
          { id: "mode", name: "Mode", category: "mode", currentValue: "a",
            values: [{ value: "a", label: "Ask" }] },
        ],
      } } as never);
    assert.equal(inputOf(r, "mode").value, "Ask", "stale pick dropped; authoritative value shown");
  });

  it("a values-only push keeps the bar combobox node, the typed query, the open list and focus", () => {
    const r = renderer(false);
    primeChat(r);
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    const control = controlOf(r, "model");
    const input = control.querySelector(".model-picker-input")!;
    input.focus();
    input.value = "sma";
    input.dispatch("input");
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null,
      sessionOptions: {
        source: "configOptions",
        options: [
          VIEW_OPTIONS.options[0]!,
          { id: "model", name: "Model", category: "model", currentValue: "x",
            values: [{ value: "x", label: "Small v2" }, { value: "y", label: "Large" }] },
        ],
      } } as never);
    assert.equal(r.root.find((e) => e.dataset.role === "status-bar"), bar, "bar never replaced");
    assert.equal(controlOf(r, "model"), control, "same control node");
    assert.equal(input.value, "sma", "typed query survives");
    assert.equal(input.getAttribute("aria-expanded"), "true", "open list survives");
    assert.equal(r.document.activeElement, input, "focus does not move");
  });

  it("a genuinely removed model control hands focus to the next control, else the opener", () => {
    const r = renderer(false);
    primeChat(r);
    const input = controlOf(r, "model").querySelector(".model-picker-input")!;
    input.focus();
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null,
      sessionOptions: { source: "configOptions", options: [VIEW_OPTIONS.options[0]!] } } as never);
    assert.equal(r.document.activeElement, inputOf(r, "mode"), "next control's input");
    const mode = inputOf(r, "mode");
    mode.focus();
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null,
      sessionOptions: { source: "none" } } as never);
    assert.equal(r.document.activeElement?.dataset.role, "options-opener", "opener fallback");
  });

  it("a category-only flip keeps the shared picker and toggles favorites in place", () => {
    const r = renderer(false);
    primeChat(r);
    const control = controlOf(r, "model");
    const input = control.querySelector(".model-picker-input")!;
    assert.ok(control.classList.contains("model-picker"), "Model starts as the shared picker");
    assert.ok(control.querySelector(".model-picker-star"), "Model carries favorite stars");

    // model → thought_level: same id and value count, favorites capability off.
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null,
      sessionOptions: {
        source: "configOptions",
        options: [
          VIEW_OPTIONS.options[0]!,
          { id: "model", name: "Model", category: "thought_level", currentValue: "x",
            values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
        ],
      } } as never);
    assert.equal(controlOf(r, "model"), control, "same picker node");
    assert.equal(controlOf(r, "model").querySelector(".model-picker-input"), input, "same input node");
    assert.equal(input.getAttribute("aria-label"), "Model", "accessible name preserved");
    assert.equal(control.querySelectorAll(".model-picker-star").length, 0, "stars removed with the capability");

    // thought_level → model flips favorites back on.
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null,
      sessionOptions: {
        source: "configOptions",
        options: [
          VIEW_OPTIONS.options[0]!,
          { id: "model", name: "Model", category: "model", currentValue: "x",
            values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
        ],
      } } as never);
    assert.ok(controlOf(r, "model").querySelector(".model-picker-star"), "stars return");
    assert.equal(input.value, "Small", "seeded with the committed label");
  });
});

describe("status bar B08 (own-key projections for user/agent strings)", () => {
  it("an inherited-looking category string falls back to Other, never dropped", () => {
    const blocks = buildPanelLite({
      source: "configOptions",
      options: [{
        id: "x", name: "X", category: "toString", currentValue: "a",
        values: [{ value: "a", label: "A" }],
      }],
    });
    assert.deepEqual(blocks.blocks.map((b) => b.category), ["Other"], "prototype-named category → Other");
    assert.equal(blocks.pending, false);
  });

  it("a prototype-named currency code renders the code fallback, not an inherited function", () => {
    const text = footerOf(build({
      usage: { used: 1, size: 100, cost: { amount: 5, currency: "constructor" } },
    })).textContent;
    assert.equal(text, "Context 1/100 (1%) · constructor 5");
  });

  it("pendingPicks lookup for a prototype-named configId falls back to currentValue", () => {
    const bar = build({ pendingPicks: { constructor: "zzz" } });
    assert.equal(inputOf(bar, "mode").value, "Ask", "inherited pending pick never applied");
  });
});

// 50-04 (MODEL-05/D-06, UI-SPEC §10.3): the favorite-failure carrier. Messages
// refactor 2C: the failure is a message-bar entry and the Model control carries
// the bar's field marker where the carrier span used to sit.
describe("50-04: status-bar favorite failure carrier", () => {
  const controlsOf = (bar: FakeElement): FakeElement => {
    const controls = bar.find((e) => e.classList.contains("status-controls"));
    assert.ok(controls, "status-controls cluster");
    return controls!;
  };

  it("places the marker as the Model control's immediate next sibling, before the later picker and the opener", () => {
    const marker = new FakeElement("span");
    const bar = build({ sessionOptions: VIEW_WITH_THOUGHT }, undefined, { "option:model": marker });
    const controls = controlsOf(bar);
    const modelAt = controls.children.findIndex((c) =>
      c.classList.contains("model-picker") && c.dataset.configId === "model");
    const markerAt = controls.children.indexOf(marker);
    const openerAt = controls.children.findIndex((c) => c.dataset.role === "options-opener");
    const thoughtAt = controls.children.findIndex((c) => c.dataset.configId === "thought");
    assert.ok(modelAt !== -1 && openerAt !== -1 && thoughtAt !== -1, "Model, Thought and opener present");
    assert.equal(markerAt, modelAt + 1, "the marker is the Model control's immediate next sibling");
    assert.ok(markerAt < thoughtAt && thoughtAt < openerAt, "the later picker stays below the marker");
    assert.equal(controls.querySelectorAll("[data-role='favorite-error']").length, 0, "no inline carrier span");
  });

  it("places the rollback marker and the favorite marker independently in one bar", () => {
    const optionMarker = new FakeElement("span");
    const favoriteMarker = new FakeElement("span");
    const bar = build({}, undefined, { "option:Mode": optionMarker, "option:model": favoriteMarker });
    const controls = controlsOf(bar);
    const modeAt = controls.children.findIndex((c) => c.dataset.configId === "mode");
    const modelAt = controls.children.findIndex((c) => c.dataset.configId === "model");
    assert.equal(controls.children.indexOf(optionMarker), modeAt + 1, "rollback marker after Mode");
    assert.equal(controls.children.indexOf(favoriteMarker), controls.children.indexOf(controls.children[modelAt]!) + 1,
      "favorite marker after Model");
  });

  it("no message renders no marker", () => {
    const bar = build({});
    assert.equal(controlsOf(bar).children.some((c) => c.classList.contains("mbar-marker")), false);
    assert.equal(bar.querySelector("[data-role='favorite-error']"), undefined);
  });

  it("styles: the dead carrier and panel error rules are gone and forced colors keeps one block", () => {
    // 5A: the favorite-error carrier and the options panel's own .opt-error line
    // no longer exist; their rules were removed with them.
    for (const selector of ["[data-role='favorite-error']", "[data-role='options-panel'] .opt-error"]) {
      assert.ok(!PANEL_STYLES.includes(selector), `${selector} rule still in PANEL_STYLES`);
    }
    assert.ok(PANEL_STYLES.includes("@media (forced-colors: active)"), "forced-colors block");
    // The chat layers carry their own forced-colors blocks; the picker/message-bar mapping stays one block.
    assert.equal(PANEL_STYLES.split("@media (forced-colors: active)").filter(part => part.includes(".mbar-list, .mbar-tabs")).length, 1, "one block");
    assert.ok(PANEL_STYLES.includes(".model-picker-star[aria-pressed=\"true\"] { color: Highlight;"),
      "the block still covers the pressed star");
  });
});

describe("4B: favorite failure message in the status bar (renderer)", () => {
  const prime = (r: ReturnType<typeof renderer>, options: typeof VIEW_OPTIONS = VIEW_OPTIONS): void =>
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
      sessionOptions: options, usage: null } as never);
  const barOf = (r: ReturnType<typeof renderer>): FakeElement =>
    r.root.find((e) => e.dataset.role === "status-bar")!;
  const markerOf = (r: ReturnType<typeof renderer>): FakeElement | undefined => barMarkers(r.root)[0];

  it("appears, updates and disappears in place: the open Model list keeps its query, open state and node", () => {
    const r = renderer(false);
    prime(r, VIEW_WITH_THOUGHT);
    const bar = barOf(r);
    const controls = bar.find((e) => e.classList.contains("status-controls"))!;
    const model = controls.querySelectorAll(".session-control").find((c) => c.dataset.configId === "model")!;
    const input = model.querySelector(".model-picker-input")!;
    input.focus();
    input.value = "sma";
    input.dispatch("input");
    assert.equal(input.getAttribute("aria-expanded"), "true", "list open before the failure");

    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("c", "model", "disk full"));
    assert.equal(barLine(r.root)?.text, "Favorite not saved: disk full");
    const marker = markerOf(r)!;
    assert.ok(marker, "the picker carries a marker");
    assert.equal(
      controls.children.indexOf(marker),
      controls.children.indexOf(model) + 1,
      "the inserted marker sits directly after the Model control",
    );
    assert.equal(barOf(r), bar, "bar element never replaced");
    assert.equal(controls.parentElement, bar, "same status-controls element");
    assert.equal(controls.querySelectorAll(".session-control")[1], model, "same mounted picker node");
    assert.equal(model.querySelector(".model-picker-input"), input, "same input node");
    assert.equal(input.value, "sma", "typed query survives the failure");
    assert.equal(input.getAttribute("aria-expanded"), "true", "open list survives the failure");
    assert.equal(r.document.activeElement, input, "focus is never moved");

    // A second failure replaces the same entry and keeps the same marker instead of duplicating it.
    raiseFieldFailure(host, favoriteFailure("c", "model", "read-only"));
    assert.equal(barMarkers(r.root).length, 1, "no duplicate");
    assert.equal(markerOf(r), marker, "the same marker element");
    assert.equal(barLine(r.root)?.text, "Favorite not saved: read-only", "replaced in place");
    assert.equal(model.querySelector(".model-picker-input"), input, "picker untouched by the patch");

    clearFavoriteFailure(host, "c"); // the host's echo settles the failure
    r.receive({ t: "model-favorites", chatId: "c", favorites: { model: ["x"] } } as never);
    assert.equal(markerOf(r), undefined, "the echo clears and removes the marker");
    assert.equal(barLine(r.root), undefined, "and the entry leaves the line");
    assert.equal(model.querySelector(".model-picker-input"), input, "same input after clearing");
    assert.equal(input.value, "sma", "query survives the clearing echo");
    assert.equal(input.getAttribute("aria-expanded"), "true", "open list survives the clearing echo");
    assert.equal(r.document.activeElement, input, "focus never moved");
  });

  it("session-meta and a foreign-chat echo leave the failure in place; the same chat's echo clears it", () => {
    const r = renderer(false);
    prime(r);
    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("c", "model", "disk full"));
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent",
      usage: { used: 42000, size: 200000 }, sessionOptions: VIEW_OPTIONS } as never);
    assert.equal(barLine(r.root)?.text, "Favorite not saved: disk full", "session-meta never clears it");
    assert.equal(barMarkers(r.root).length, 1, "the marker stays through session-meta");
    r.receive({ t: "model-favorites", chatId: "other", favorites: { model: ["y"] } } as never);
    assert.equal(barLine(r.root)?.text, "Favorite not saved: disk full", "a foreign chat's echo never clears it");
    clearFavoriteFailure(host, "c"); // the host clears on this chat's echo
    r.receive({ t: "model-favorites", chatId: "c", favorites: { model: ["y"] } } as never);
    assert.equal(barLine(r.root), undefined, "the same chat's echo clears it");
    assert.deepEqual(barEntries(r.root), [], "and the list is empty");
  });
});
