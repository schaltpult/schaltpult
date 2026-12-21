// 06.2-25 Task 2 (U04 + R03/A06 options/status portion): the extracted
// optionsView component and in-place status-bar control updates — shared
// editable pickers with canonical grouping, keyed config-identity patching,
// focused-control identity through unrelated pushes, and component-local
// focus fallback on genuine removal — through the shared fakeDom harness
// running the compiled production renderer.

import assert from "node:assert";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { barLine, barMarkers } from "./support/messageBarDom.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import {
  clearFavoriteFailure,
  favoriteFailure,
  optionFailure,
  raiseFieldFailure,
} from "../src/messages/optionFailures.js";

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
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: VIEW_OPTIONS, ...extra,
  });
}

function pickerOf(scope: FakeElement, configId: string): FakeElement {
  const root = scope.find((e) => e.classList.contains("model-picker") && e.dataset.configId === configId);
  assert.ok(root, `picker for ${configId}`);
  return root!;
}

function barPicker(r: ReturnType<typeof renderer>, configId: string): FakeElement {
  const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
  return pickerOf(bar, configId);
}

function panelPicker(r: ReturnType<typeof renderer>, configId: string): FakeElement {
  const panel = r.root.find((e) => e.dataset.role === "options-panel");
  assert.ok(panel, "options panel open");
  return pickerOf(panel!, configId);
}

function barInputOf(r: ReturnType<typeof renderer>, configId: string): FakeElement {
  const input = barPicker(r, configId).querySelector(".model-picker-input");
  assert.ok(input, `status-bar picker input for ${configId}`);
  return input!;
}

function panelInputOf(r: ReturnType<typeof renderer>, configId: string): FakeElement {
  const input = panelPicker(r, configId).querySelector(".model-picker-input");
  assert.ok(input, `panel picker input for ${configId}`);
  return input!;
}

function chooseIn(scope: FakeElement, configId: string, label: string): void {
  const row = pickerOf(scope, configId).querySelectorAll(".model-picker-option")
    .find((option) => option.querySelector(".model-picker-option-label")?.textContent === label);
  assert.ok(row, `option ${label} for ${configId}`);
  row!.click();
}

function pushOptions(r: ReturnType<typeof renderer>, options: unknown, usage: unknown = null): void {
  r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage, sessionOptions: options } as never);
}

function panelRow(r: ReturnType<typeof renderer>, configId: string): FakeElement {
  const panel = r.root.find((e) => e.dataset.role === "options-panel");
  assert.ok(panel, "options panel open");
  const row = panel!.find((e) => e.dataset.configId === configId && e.classList.contains("picker"));
  assert.ok(row, `panel row for ${configId}`);
  return row!;
}

/** The host's center, publishing straight into the renderer. */
function hostFor(r: ReturnType<typeof renderer>) {
  return createMessageCenter({
    now: () => 1000,
    dismissals: { has: () => false, add: () => undefined },
    publish: (frame) => { r.receive(frame); },
  });
}

function panelModelInput(r: ReturnType<typeof renderer>): FakeElement {
  const input = panelRow(r, "model").querySelector(".model-picker-input");
  assert.ok(input, "panel model combobox input");
  return input!;
}

function starOf(row: FakeElement, label: string): FakeElement {
  const star = row.find((e) => e.classList.contains("model-picker-star")
    && e.getAttribute("aria-label") === `Favorite ${label}`);
  assert.ok(star, `star for ${label}`);
  return star!;
}

function optionRowOf(row: FakeElement, label: string): FakeElement {
  const option = row.find((e) => e.classList.contains("model-picker-option")
    && e.querySelector(".model-picker-option-label")?.textContent === label);
  assert.ok(option, `option row for ${label}`);
  return option!;
}

describe("U04: optionsView native panel controls (06.2-25)", () => {

  it("50-fix: the opener path moves focus into the dialog container (tabindex -1)", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    assert.equal(panel.getAttribute("tabindex"), "-1");
    assert.equal(r.document.activeElement, panel, "focus lands on the panel, not the opener");
  });

  it("renders one labeled shared picker per picker with canonical group headers", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    const mode = panelInputOf(r, "mode");
    assert.equal(mode.getAttribute("aria-label"), "Mode", "accessible name");
    assert.equal(mode.getAttribute("role"), "combobox");
    const picker = pickerOf(panel, "mode");
    assert.deepEqual(
      picker.querySelectorAll(".model-picker-group").map((g) => g.textContent),
      ["Power"],
      "grouped values keep canonical headers",
    );
    assert.deepEqual(
      picker.querySelectorAll(".model-picker-option-label").map((l) => l.textContent),
      ["Ask", "Build", "Code"],
    );
    assert.equal(mode.value, "Ask", "current label selected");
    chooseIn(panel, "mode", "Code");
    assert.deepEqual({ ...r.sent.at(-1) }, { command: "chat/option-select", chatId: "c", configId: "mode", value: "c" });
  });

  it("panel picker changes post option-select and apply optimistically with a pending label", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    chooseIn(panel, "mode", "Build");
    assert.deepEqual({ ...r.sent.at(-1) }, { command: "chat/option-select", chatId: "c", configId: "mode", value: "b" });
    assert.equal(panelInputOf(r, "mode").value, "Build", "optimistic label sticks");
    assert.ok(panel.find((el) => el.textContent === "applying…"), "pending affordance visible");
  });

  it("patches panel pickers in place by config identity — focused node survives an unrelated options push", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    const mode = panelInputOf(r, "mode");
    chooseIn(panel, "mode", "Build");
    mode.focus();
    const focused = r.document.activeElement;
    // unrelated push: same configs, temp value changed, mode still pending
    pushOptions(r, {
      source: "configOptions",
      options: [
        { ...VIEW_OPTIONS.options[0] },
        { id: "temp", name: "Temperature", category: "thought_level", currentValue: "high",
          values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }] },
      ],
    });
    assert.equal(panelInputOf(r, "mode"), mode, "same input node");
    assert.equal(mode.value, "Build", "pending pick retained through the push");
    assert.equal(r.document.activeElement, focused, "focus not stolen");
    assert.equal(panelInputOf(r, "temp").value, "High", "sibling picker patched to the authoritative value");
  });

  it("genuine picker removal focuses the next same-component picker, else the opener", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const temp = panelInputOf(r, "temp");
    temp.focus();
    // temp vanishes from the push; mode remains
    pushOptions(r, { source: "configOptions", options: [VIEW_OPTIONS.options[0]] });
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    assert.equal(panel.find((e) => e.classList.contains("model-picker") && e.dataset.configId === "temp"), undefined, "removed");
    assert.equal(r.document.activeElement, panelInputOf(r, "mode"), "focus falls to the next panel picker");
    // removing the LAST picker focuses the opener
    const mode = panelInputOf(r, "mode");
    mode.focus();
    pushOptions(r, { source: "none" });
    assert.equal(r.document.activeElement?.dataset.role, "options-opener", "opener is the local focus fallback");
  });

  it("option-error reverts the panel picker in place; its sentence is only a bar entry", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    const host = hostFor(r);
    const mode = panelInputOf(r, "mode");
    chooseIn(panel, "mode", "Build");
    raiseFieldFailure(host, optionFailure("c", "mode", "Mode", "rejected by agent"));
    r.receive({ t: "option-error", chatId: "c", optionName: "Mode", reason: "rejected by agent" } as never);
    assert.equal(panelInputOf(r, "mode"), mode, "same node after rollback");
    assert.equal(mode.value, "Ask", "reverted to the authoritative value");
    assert.equal(barLine(r.root)?.text, "Couldn't set Mode: rejected by agent. Reverted.");
    assert.equal(panel.querySelector(".opt-error"), undefined, "the panel has no error line");
    assert.equal(barMarkers(r.root)[0]?.parent, panelRow(r, "mode"), "the picker carries the bar marker");
  });
});

describe("39-03: model-category combobox in the options panel", () => {
  it("(a) mounts the shared combobox for every picker; only Model enables favorites", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    assert.equal(panel.querySelectorAll(".model-picker").length, 3, "one shared picker root per option");
    assert.equal(panel.querySelectorAll("select").length, 0, "no native selects remain");
    for (const id of ["mode", "temp"]) {
      assert.equal(pickerOf(panel, id).querySelectorAll(".model-picker-star").length, 0,
        `${id} renders no favorite stars`);
    }
    assert.ok(pickerOf(panel, "model").querySelector(".model-picker-star"), "Model renders favorite stars");
    const input = panelModelInput(r);
    assert.equal(input.getAttribute("aria-label"), "Model");
    assert.equal(input.value, "Model 0", "seeded with the committed label");
    assert.equal(input.getAttribute("role"), "combobox");
  });

  it("(a2) non-Model rows render no Favorites group and emit option-select without favorite intents", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    assert.equal(pickerOf(panel, "mode").querySelectorAll(".model-picker-star").length, 0);
    assert.equal(
      pickerOf(panel, "mode").querySelectorAll(".model-picker-group").some((g) => g.textContent === "Favorites"),
      false,
      "no Favorites group",
    );
    chooseIn(panel, "mode", "Build");
    assert.deepEqual({ ...r.sent.at(-1) },
      { command: "chat/option-select", chatId: "c", configId: "mode", value: "b" });
    assert.equal(r.sent.some((m) => m.command === "chat/option-favorite"), false, "no favorite intent emitted");
  });

  it("(a3) non-Model grouped values render group headers in the panel", () => {
    const r = renderer(false);
    chat(r);
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    assert.deepEqual(
      pickerOf(panel, "mode").querySelectorAll(".model-picker-group").map((g) => g.textContent),
      ["Power"],
      "Mode's grouped value keeps its group header",
    );
  });

  it("(a4) a non-Model values-only push keeps input identity, typed query, open list and focus", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const input = panelInputOf(r, "mode");
    input.focus();
    input.value = "bui";
    input.dispatch("input");
    assert.equal(input.getAttribute("aria-expanded"), "true", "list open while typing");
    const modePicker = pickerOf(r.root.find((e) => e.dataset.role === "options-panel")!, "mode");
    assert.deepEqual(
      modePicker.querySelectorAll(".model-picker-option").map((row) => row.querySelector(".model-picker-option-label")?.textContent),
      ["Build"],
    );
    assert.equal(modePicker.querySelector(".model-picker-option-current")
      ?.querySelector(".model-picker-option-label")?.textContent, "Ask",
      "the committed value stays pinned while filtered out");
    pushOptions(r, {
      source: "configOptions",
      options: [
        { ...VIEW_OPTIONS.options[0], values: [...VIEW_OPTIONS.options[0].values, { value: "d", label: "Debug" }] },
        VIEW_OPTIONS.options[1],
        MODEL_PICKER,
      ],
    });
    assert.equal(panelInputOf(r, "mode"), input, "same input node — no rebuild");
    assert.equal(input.value, "bui", "typed query survives the push");
    assert.equal(input.getAttribute("aria-expanded"), "true", "open list survives the push");
    assert.equal(r.document.activeElement, input, "focus does not move");
  });

  it("(b) a values-only push keeps the input node, the typed query, the open list and focus", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const input = panelModelInput(r);
    input.focus();
    input.value = "son";
    input.dispatch("input");
    assert.equal(input.getAttribute("aria-expanded"), "true", "list open while typing");
    pushOptions(r, {
      source: "configOptions",
      options: [VIEW_OPTIONS.options[0], VIEW_OPTIONS.options[1],
        { ...MODEL_PICKER, values: MODEL_VALUES.map((v) => (v.value === "m11" ? { ...v, label: "Model 11 latest" } : v)) }],
    });
    assert.equal(panelModelInput(r), input, "same input node — no rebuild");
    assert.equal(input.value, "son", "typed query survives the push");
    assert.equal(input.getAttribute("aria-expanded"), "true", "open list survives the push");
    assert.equal(r.document.activeElement, input, "focus does not move");
  });

  it("(c) a category change keeps the shared picker and disables favorites", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    assert.ok(panelModelInput(r), "picker before the change");
    pushOptions(r, {
      source: "configOptions",
      options: [VIEW_OPTIONS.options[0], VIEW_OPTIONS.options[1], { ...MODEL_PICKER, category: "thought_level" }],
    });
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    assert.equal(panel.querySelectorAll(".model-picker-input").length, 3, "all rows still use the shared picker");
    assert.equal(panel.querySelectorAll("select").length, 0, "no native select appears");
    assert.equal(pickerOf(panel, "model").querySelectorAll(".model-picker-star").length, 0,
      "favorites are disabled once the picker is no longer Model");
  });

  it("(d) removing the focused model row hands focus to the next control, never to nothing", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const input = panelModelInput(r);
    input.focus();
    pushOptions(r, { source: "configOptions", options: [VIEW_OPTIONS.options[0], VIEW_OPTIONS.options[1]] });
    assert.equal(r.document.activeElement, panelInputOf(r, "mode"), "focus falls to the next panel control");
  });

  it("(e) a model-favorites push flips the star in place without replacing the row", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const row = panelRow(r, "model");
    assert.equal(starOf(row, "Claude Sonnet 4.5").getAttribute("aria-pressed"), "false");
    r.receive({ t: "model-favorites", chatId: "c", favorites: { model: ["m3"] } });
    assert.equal(panelRow(r, "model"), row, "same row node — no rebuild");
    assert.equal(starOf(row, "Claude Sonnet 4.5").getAttribute("aria-pressed"), "true");
  });

  it("(f) the Model pending label survives both the mount and the rebuild write paths", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    // Commit a model pick from the bar, then open the panel (mount path).
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    const barInput = bar.querySelector(".model-picker-input")!;
    barInput.focus();
    barInput.value = "son";
    barInput.dispatch("input");
    optionRowOf(bar, "Claude Sonnet 4.5").dispatch("click");
    assert.deepEqual({ ...r.sent.at(-1) },
      { command: "chat/option-select", chatId: "c", configId: "model", value: "m3" });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    assert.equal(panelRow(r, "model").querySelector(".pending-label")!.textContent, "applying…",
      "mount path renders the pending affordance");
    // A structural rebuild (a sibling category change) keeps it (rebuild path).
    pushOptions(r, {
      source: "configOptions",
      options: [VIEW_OPTIONS.options[0], { ...VIEW_OPTIONS.options[1], category: "other" }, MODEL_PICKER],
    });
    assert.equal(panelRow(r, "model").querySelector(".pending-label")!.textContent, "applying…",
      "rebuild path renders it too");
  });

  it("(g) a favorites push for a foreign chat changes nothing", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const row = panelRow(r, "model");
    const before = starOf(row, "Claude Sonnet 4.5");
    r.receive({ t: "model-favorites", chatId: "other", favorites: { model: ["m3"] } });
    assert.equal(before.getAttribute("aria-pressed"), "false", "foreign set never rendered");
    assert.equal(panelRow(r, "model"), row, "nothing repainted");
  });
});

describe("U04: status-bar control stability (06.2-25)", () => {
  it("keeps the bar and the changed picker's identity through optimistic picks and options pushes", () => {
    const r = renderer(false);
    chat(r);
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    const input = barInputOf(r, "mode");
    input.focus();
    chooseIn(bar, "mode", "Build");
    input.focus();
    assert.equal(r.root.find((e) => e.dataset.role === "status-bar"), bar, "bar element survives the pick");
    assert.equal(barInputOf(r, "mode"), input, "input element survives its own optimistic pick");
    assert.equal(r.document.activeElement, input, "focus stays on the picker input");
    // authoritative confirm
    pushOptions(r, {
      source: "configOptions",
      options: [{ ...VIEW_OPTIONS.options[0], currentValue: "b" }, VIEW_OPTIONS.options[1]],
    }, { used: 5, size: 100 });
    assert.equal(r.root.find((e) => e.dataset.role === "status-bar"), bar, "bar survives the options push");
    assert.equal(barInputOf(r, "mode"), input, "picker input survives the options push");
    assert.equal(input.value, "Build", "confirmed value applied in place");
  });

  it("a removed status-bar picker focuses the next picker, else the opener (component-local fallback)", () => {
    const r = renderer(false);
    chat(r);
    const temp = barInputOf(r, "temp");
    temp.focus();
    pushOptions(r, { source: "configOptions", options: [VIEW_OPTIONS.options[0]] });
    assert.equal(r.document.activeElement, barInputOf(r, "mode"), "next same-component target");
    const mode = barInputOf(r, "mode");
    mode.focus();
    pushOptions(r, { source: "none" });
    assert.equal(r.document.activeElement?.dataset.role, "options-opener", "opener fallback");
  });
});

// 4B: the favorite-write failure is a field-scoped host message. The bar owns
// the sentence and the picker's marker; the panel's former `.opt-error` slot
// is gone.
describe("4B: picker-local favorite-write failure in the options panel", () => {
  const openPanel = (r: ReturnType<typeof renderer>): FakeElement => {
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel");
    assert.ok(panel, "options panel open");
    return panel!;
  };

  it("(a) shows the exact favorite sentence in the bar with the picker's marker", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    openPanel(r);
    raiseFieldFailure(hostFor(r), favoriteFailure("c", "model", "disk full"));
    assert.equal(barLine(r.root)?.text, "Favorite not saved: disk full");
    assert.equal(barLine(r.root)?.text.includes("Reverted."), false, "the rollback word is reserved");
    const marker = barMarkers(r.root)[0]!;
    assert.equal(marker.parent, panelRow(r, "model"));
    assert.equal(marker.getAttribute("aria-label"), "Warning: Favorite not saved: disk full");
    assert.equal(openPanel(r).querySelector(".opt-error"), undefined);
  });

  it("(b) renders hostile host text as inert text, never markup", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    openPanel(r);
    const hostile = "<img src=x onerror=alert(1)>";
    raiseFieldFailure(hostFor(r), favoriteFailure("c", "model", hostile));
    assert.equal(barLine(r.root)?.text, `Favorite not saved: ${hostile}`);
    assert.equal(r.root.find((e) => e.tag === "img"), undefined, "no element is created from the reason");
  });

  it("(c) another chat's failure marks nothing here", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    openPanel(r);
    raiseFieldFailure(hostFor(r), favoriteFailure("other", "model", "disk full"));
    assert.equal(barLine(r.root), undefined);
    assert.equal(barMarkers(r.root).length, 0);
    assert.equal(openPanel(r).querySelector(".opt-error"), undefined);
  });

  it("(d) with the panel closed the message stays in the bar and never mounts the panel", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    raiseFieldFailure(hostFor(r), favoriteFailure("c", "model", "disk full"));
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined,
      "a closed panel is absent from the DOM");
    assert.equal(barLine(r.root)?.text, "Favorite not saved: disk full");
  });

  it("(e) the host's clear drops the marker and the echo still patches the stars", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    openPanel(r);
    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("c", "model", "disk full"));
    assert.equal(barMarkers(r.root).length, 1);
    clearFavoriteFailure(host, "c");
    r.receive({ t: "model-favorites", chatId: "c", favorites: { model: ["m3"] } });
    assert.equal(barLine(r.root), undefined);
    assert.equal(barMarkers(r.root).length, 0);
    assert.equal(starOf(panelRow(r, "model"), "Claude Sonnet 4.5").getAttribute("aria-pressed"), "true",
      "the echo still patches the star");
  });

  it("(f) the most severe message about a picker owns its marker", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    openPanel(r);
    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("c", "model", "disk full"));
    raiseFieldFailure(host, optionFailure("c", "model", "Model", "rejected by agent"));
    const marker = barMarkers(r.root)[0]!;
    assert.equal(marker.getAttribute("aria-label"),
      "Error: Couldn't set Model: rejected by agent. Reverted.");
    assert.equal(barMarkers(r.root).length, 1, "one marker element per field");
  });

  it("(g) closing and reopening the panel moves the marker with the bar", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    openPanel(r);
    raiseFieldFailure(hostFor(r), favoriteFailure("c", "model", "disk full"));
    assert.equal(barMarkers(r.root)[0]?.parent, panelRow(r, "model"));
    openPanel(r).find((e) => e.tag === "button" && e.textContent === "Close")!.click();
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined, "panel closed");
    const bar = r.root.find((e) => e.dataset.role === "status-bar")!;
    assert.equal(barMarkers(bar).length, 1, "the marker returns to the status-bar picker");
    openPanel(r);
    assert.equal(barMarkers(r.root)[0]?.parent, panelRow(r, "model"), "and moves back into the panel");
  });
});

// 50-04 (COMP-03/D-09): a provisional pick is revalidated against the next
// authoritative push, never assumed.
describe("50-04: pending-pick revalidation through the mounted chat", () => {
  const THOUGHT_OPTIONS = {
    source: "configOptions" as const,
    options: [
      { id: "thought", name: "Thought", category: "thought_level", currentValue: "v1",
        values: [{ value: "v1", label: "V1" }, { value: "v2", label: "V2" }] },
      MODEL_PICKER,
    ],
  };

  it("a non-Model pick whose value the next push drops is cleared and shows the host's value", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: THOUGHT_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const panel = r.root.find((e) => e.dataset.role === "options-panel")!;
    chooseIn(panel, "thought", "V2");
    assert.deepEqual({ ...r.sent.at(-1) },
      { command: "chat/option-select", chatId: "c", configId: "thought", value: "v2" });
    assert.equal(panelInputOf(r, "thought").value, "V2", "the optimistic pick shows");
    assert.equal(panelRow(r, "thought").querySelector(".pending-label")!.textContent, "applying…");

    pushOptions(r, {
      source: "configOptions",
      options: [{ id: "thought", name: "Thought", category: "thought_level", currentValue: "v1",
        values: [{ value: "v1", label: "V1" }] }, MODEL_PICKER],
    });
    assert.equal(panelInputOf(r, "thought").value, "V1", "the dropped pick is cleared; host value shown");
    assert.equal(panelRow(r, "thought").querySelector(".pending-label")!.textContent, "",
      "no pending ghost remains");
  });

  it("a model pick the next push confirms stops being pending without a second intent", () => {
    const r = renderer(false);
    chat(r, { sessionOptions: MODEL_VIEW_OPTIONS });
    r.root.find((e) => e.dataset.role === "options-opener")!.click();
    const input = panelModelInput(r);
    input.focus();
    input.value = "son";
    input.dispatch("input");
    optionRowOf(panelRow(r, "model"), "Claude Sonnet 4.5").dispatch("click");
    assert.deepEqual({ ...r.sent.at(-1) },
      { command: "chat/option-select", chatId: "c", configId: "model", value: "m3" });
    assert.equal(panelRow(r, "model").querySelector(".pending-label")!.textContent, "applying…");

    pushOptions(r, {
      source: "configOptions",
      options: [VIEW_OPTIONS.options[0], VIEW_OPTIONS.options[1], { ...MODEL_PICKER, currentValue: "m3" }],
    });
    assert.equal(panelModelInput(r).value, "Claude Sonnet 4.5", "the committed label is the confirmed pick");
    assert.equal(panelRow(r, "model").querySelector(".pending-label")!.textContent, "", "no pending ghost");
    assert.equal(r.sent.filter((m) => m.command === "chat/option-select" && m.configId === "model").length, 1,
      "the confirmation pushed no second intent");
  });
});
