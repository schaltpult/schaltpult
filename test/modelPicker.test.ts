// 39-01: direct-mount suite for the shared model combobox, driven through the
// shared fake DOM (minimalContext + loadWebviewModule). No private Element
// stub: every renderer seam lives in test/support/fakeDom.ts.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

const VALUES = [
  { value: "m1", label: "Claude Opus 4.1", group: "Anthropic" },
  { value: "m2", label: "Claude Haiku 4.5", group: "Anthropic" },
  { value: "m3", label: "Claude Sonnet 4.5", group: "Anthropic" },
  { value: "g1", label: "Gemini 2.5 Pro", group: "Google" },
  { value: "g2", label: "Gemini 2.5 Flash", group: "Google" },
  { value: "o1", label: "GPT-5 Codex", group: "OpenAI" },
  { value: "o2", label: "GPT-5 Mini", group: "OpenAI" },
  { value: "o3", label: "o4-mini", group: "OpenAI" },
  { value: "x1", label: "Llama 4 Scout", group: "Meta" },
  { value: "x2", label: "Llama 4 Maverick", group: "Meta" },
  { value: "x3", label: "Mistral Large", group: "Mistral" },
  { value: "x4", label: "Qwen3 Coder", group: "Alibaba" },
];

interface Picker {
  id: string;
  name: string;
  currentValue: string;
  currentLabel: string;
  values: { value: string; label: string; group?: string }[];
}

const picker = (patch: Partial<Picker> = {}): Picker => ({
  id: "model",
  name: "Model",
  currentValue: "m3",
  currentLabel: "Claude Sonnet 4.5",
  values: VALUES,
  ...patch,
});

interface Calls {
  select: [string, string][];
  favorite: [string, string, boolean][];
}

interface Mounted {
  env: ReturnType<typeof minimalContext>;
  mod: Record<string, unknown>;
  root: Element;
  input: Element;
  list: Element;
  variant: "overlay" | "inline";
  calls: Calls;
  intents: {
    select(configId: string, value: string): void;
    toggleFavorite(configId: string, value: string, favorite: boolean): void;
  };
}

function mount(patch: Partial<Picker> = {}, favorites: string[] = [], variant: "overlay" | "inline" = "inline"): Mounted {
  const env = minimalContext();
  const mod = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "optionPicker.js"));
  const calls: Calls = { select: [], favorite: [] };
  const intents = {
    select: (configId: string, value: string) => calls.select.push([configId, value]),
    toggleFavorite: (configId: string, value: string, favorite: boolean) => calls.favorite.push([configId, value, favorite]),
  };
  const create = mod.createOptionPicker as (o: unknown) => { root: Element };
  const { root } = create({
    picker: picker(patch),
    pendingValue: undefined,
    favorites: { values: favorites, toggle: intents.toggleFavorite },
    intents: { select: intents.select },
    variant,
    emptyLabel: "No models match",
  });
  env.root.appendChild(root);
  const input = root.querySelector(".model-picker-input");
  const list = root.querySelector(".model-picker-list");
  assert.ok(input, "the combobox input must be mounted");
  assert.ok(list, "the listbox must be mounted");
  return { env, mod, root, input: input!, list: list!, variant, calls, intents };
}

const updatePicker = (m: Mounted, patch: Partial<Picker> = {}, favorites: string[] = []): void => {
  const update = m.mod.updateOptionPicker as (root: Element, o: unknown) => void;
  update(m.root, {
    picker: picker(patch),
    pendingValue: undefined,
    favorites: { values: favorites, toggle: m.intents.toggleFavorite },
    intents: { select: m.intents.select },
    variant: m.variant,
    emptyLabel: "No models match",
  });
};

const optionRows = (root: Element): Element[] => root.querySelectorAll(".model-picker-option");
const labelsOf = (root: Element): string[] =>
  optionRows(root).map((row) => row.querySelector(".model-picker-option-label")!.textContent);
const groupLabels = (root: Element): string[] => root.querySelectorAll(".model-picker-group").map((el) => el.textContent);
const activeRow = (root: Element): Element | undefined => root.querySelector(".model-picker-option-active");
const activeLabel = (root: Element): string | undefined =>
  activeRow(root)?.querySelector(".model-picker-option-label")?.textContent;
const rowByLabel = (root: Element, label: string): Element | undefined =>
  optionRows(root).find((row) => row.querySelector(".model-picker-option-label")!.textContent === label);
const starOf = (root: Element, label: string): Element => {
  const star = rowByLabel(root, label)?.querySelector(".model-picker-star");
  assert.ok(star, `star control missing for ${label}`);
  return star!;
};

const typeQuery = (m: Mounted, query: string): void => {
  m.input.value = query;
  m.input.dispatch("input");
};

describe("modelPicker — mount, filter and commit", () => {
  it("renders one combobox input seeded with the current label and a hidden listbox", () => {
    const m = mount();
    assert.equal(m.root.querySelectorAll(".model-picker-input").length, 1);
    assert.equal(m.input.getAttribute("role"), "combobox");
    assert.equal(m.input.getAttribute("aria-haspopup"), "listbox");
    assert.equal(m.input.getAttribute("aria-autocomplete"), "list");
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
    assert.equal(m.input.getAttribute("aria-label"), "Model");
    assert.equal(m.input.value, "Claude Sonnet 4.5");
    assert.equal(m.input.getAttribute("aria-controls"), m.list.id);
    assert.equal(m.list.getAttribute("role"), "listbox");
    assert.ok(m.list.hasAttribute("hidden"), "the closed list must start hidden");
    assert.equal(optionRows(m.root).length, VALUES.length, "closed picker still contains its rows");
  });

  it("focusing the input opens the list and selects the input text", () => {
    const m = mount();
    m.input.dispatch("focus");
    assert.equal(m.input.getAttribute("aria-expanded"), "true");
    assert.equal(m.list.hasAttribute("hidden"), false);
    assert.deepEqual(m.input.selection, [0, "Claude Sonnet 4.5".length]);
  });

  it("filters by case-insensitive whitespace-token AND over label, value and group", () => {
    const m = mount();
    typeQuery(m, "son 4.5");
    assert.equal(optionRows(m.root).length, 1);
    assert.deepEqual(labelsOf(m.root), ["Claude Sonnet 4.5"]);

    typeQuery(m, "anthropic");
    assert.deepEqual(labelsOf(m.root), ["Claude Opus 4.1", "Claude Haiku 4.5", "Claude Sonnet 4.5"]);

    typeQuery(m, "M3");
    assert.deepEqual(labelsOf(m.root), ["Claude Sonnet 4.5"], "raw values are searchable");
  });

  it("committing a row emits select, seeds the input and closes the list", () => {
    const m = mount();
    typeQuery(m, "son 4.5");
    optionRows(m.root)[0]!.dispatch("click");
    assert.deepEqual(m.calls.select, [["model", "m3"]]);
    assert.equal(m.input.value, "Claude Sonnet 4.5");
    assert.ok(m.list.hasAttribute("hidden"));
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
  });
});

describe("modelPicker — overlay geometry", () => {

  it("re-measures the input-width floor on a values push while open", () => {
    const m = mount({}, [], "overlay");
    m.input.clientWidth = 163;
    m.input.focus();
    m.input.dispatch("focus");
    m.input.clientWidth = 200;
    updatePicker(m, { values: [...VALUES, { value: "g3", label: "Gemini 3 Pro", group: "Google" }] });
    assert.equal(m.list.style.width, "max-content");
    assert.equal(m.list.style.minWidth, "200px");
  });

  it("writes no inline overlay geometry for the inline variant", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    assert.equal(m.list.style.position, undefined);
    assert.equal(m.list.style.width, undefined);
    assert.equal(m.list.style.minWidth, undefined);
  });
});

describe("modelPicker — grouping, current pin, empty state and keyboard", () => {
  it("(a) keeps canonical group order, omits empty groups and matches across group labels", () => {
    const m = mount();
    typeQuery(m, "");
    assert.deepEqual(groupLabels(m.root), ["Anthropic", "Google", "OpenAI", "Meta", "Mistral", "Alibaba"]);
    assert.equal(optionRows(m.root).length, VALUES.length);

    typeQuery(m, "pro");
    assert.deepEqual(groupLabels(m.root), ["Current", "Google"]);
    assert.deepEqual(labelsOf(m.root), ["Gemini 2.5 Pro"]);

    typeQuery(m, "queen 4"); // token AND across label and group
    assert.deepEqual(labelsOf(m.root), []);
    typeQuery(m, "alibaba 4");
    assert.deepEqual(labelsOf(m.root), ["Qwen3 Coder"]);
  });

  it("(b) pins the committed value when the query excludes it", () => {
    const m = mount();
    typeQuery(m, "gemini");
    const pins = m.root.querySelectorAll(".model-picker-option-current");
    assert.equal(pins.length, 1);
    assert.equal(pins[0]!.getAttribute("aria-current"), "true");
    assert.equal(pins[0]!.querySelector(".model-picker-option-label")!.textContent, "Claude Sonnet 4.5");
    assert.equal(pins[0]!.classList.contains("model-picker-option"), false, "the pin is not a canonical row");
    assert.deepEqual(groupLabels(m.root).slice(0, 2), ["Current", "Google"]);

    pins[0]!.dispatch("click");
    assert.deepEqual(m.calls.select, [], "activating the committed pin must not re-emit a pick");
    assert.ok(m.list.hasAttribute("hidden"));
  });

  it("(c) renders the explicit empty state and Clear restores the list", () => {
    const m = mount();
    typeQuery(m, "zzz");
    assert.equal(optionRows(m.root).length, 0);
    assert.equal(m.root.querySelector(".model-picker-option-current")!.getAttribute("aria-current"), "true");
    assert.equal(m.root.querySelector(".model-picker-empty")!.textContent, "No models match");
    const clear = m.root.querySelector(".model-picker-clear");
    assert.ok(clear, "a Clear action must accompany the empty state");
    assert.equal(clear!.textContent, "Clear");

    const prevented = m.input.dispatch("keydown", { key: "Enter" });
    assert.equal(prevented, true, "Enter on an empty list is consumed");
    assert.deepEqual(m.calls.select, [], "Enter on an empty list commits nothing");
    assert.equal(m.list.hasAttribute("hidden"), false, "Enter on an empty list must not close it");

    clear!.dispatch("click");
    assert.equal(m.input.value, "");
    assert.equal(optionRows(m.root).length, VALUES.length);
    assert.equal(m.env.document.activeElement, m.input, "Clear refocuses the input");
    assert.equal(m.root.querySelector(".model-picker-option-current"), undefined);
  });

  it("(d) moves the active row with wrap, Home/End and Enter", () => {
    const m = mount();
    m.input.dispatch("focus");
    assert.equal(activeLabel(m.root), "Claude Sonnet 4.5", "a freshly opened list activates the committed row");
    assert.equal(m.input.getAttribute("aria-activedescendant"), activeRow(m.root)!.id);

    m.input.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(activeLabel(m.root), "Gemini 2.5 Pro");
    m.input.dispatch("keydown", { key: "Home" });
    m.input.dispatch("keydown", { key: "ArrowUp" });
    assert.equal(activeLabel(m.root), "Qwen3 Coder", "ArrowUp wraps past the first row");
    m.input.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(activeLabel(m.root), "Claude Opus 4.1", "ArrowDown wraps past the last row");

    m.input.dispatch("keydown", { key: "Home" });
    assert.equal(activeLabel(m.root), "Claude Opus 4.1");
    m.input.dispatch("keydown", { key: "End" });
    assert.equal(activeLabel(m.root), "Qwen3 Coder");
    assert.equal(m.input.getAttribute("aria-expanded"), "true");
    assert.equal(m.input.getAttribute("aria-activedescendant"), activeRow(m.root)!.id);

    m.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(m.calls.select, [["model", "x4"]]);
  });

  it("(e) consumes Escape while open and lets it bubble when closed", () => {
    const m = mount();
    let bubbled = 0;
    m.env.root.addEventListener("keydown", () => { bubbled++; });
    m.input.focus();
    m.input.dispatch("focus");

    const prevented = m.input.dispatchBubbling("keydown", { key: "Escape" });
    assert.equal(prevented, true);
    assert.equal(m.input.stoppedPropagation, true);
    assert.equal(bubbled, 0, "the panel-level handler must not see the consumed Escape");
    assert.ok(m.list.hasAttribute("hidden"));
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
    assert.equal(m.env.document.activeElement, m.input, "focus stays on the input");

    const again = m.input.dispatchBubbling("keydown", { key: "Escape" });
    assert.equal(again, false);
    assert.equal(bubbled, 1, "an Escape on a closed picker reaches the panel");
  });

  it("(f) Tab closes the list without preventing the default", () => {
    const m = mount();
    m.input.dispatch("focus");
    const prevented = m.input.dispatch("keydown", { key: "Tab" });
    assert.equal(prevented, false);
    assert.ok(m.list.hasAttribute("hidden"));
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
  });

  it("(g) defaults the active row to the first match so Enter commits without an arrow press", () => {
    const m = mount();
    typeQuery(m, "gemini");
    assert.equal(activeLabel(m.root), "Gemini 2.5 Pro", "the pin is never the active row");
    assert.equal(m.root.querySelector(".model-picker-option-current")!.classList.contains("model-picker-option-active"), false);
    m.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(m.calls.select, [["model", "g1"]]);

    const none = mount();
    typeQuery(none, "zzz");
    assert.equal(none.input.getAttribute("aria-activedescendant"), null);
    none.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(none.calls.select, []);
  });

  it("(i) does not pin the committed value when the query matches it", () => {
    const m = mount();
    typeQuery(m, "son");
    assert.deepEqual(labelsOf(m.root), ["Claude Sonnet 4.5"]);
    assert.equal(m.root.querySelector(".model-picker-option-current"), undefined,
      "a query-matched current model renders as an ordinary row");
    assert.equal(groupLabels(m.root).includes("Current"), false);
  });

  it("(j) a keyboard open selects the label so typing replaces it instead of appending", () => {
    const m = mount();
    m.input.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(m.input.getAttribute("aria-expanded"), "true");
    assert.deepEqual(m.input.selection, [0, "Claude Sonnet 4.5".length], "ArrowDown-open selects the current label");

    m.input.dispatch("keydown", { key: "Escape" });
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
    m.input.dispatch("keydown", { key: "Home" });
    assert.equal(m.input.getAttribute("aria-expanded"), "true");
    assert.deepEqual(m.input.selection, [0, "Claude Sonnet 4.5".length], "Home-open selects the current label");
  });
});

describe("modelPicker — Enter never silently changes the committed value", () => {
  it("Enter on a freshly focused picker keeps the committed value and sends nothing", () => {
    const m = mount({ currentValue: "m3", currentLabel: "Claude Sonnet 4.5" });
    m.input.dispatch("focus");
    m.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(m.calls.select, []);
    assert.equal(m.input.value, "Claude Sonnet 4.5");
    assert.ok(m.list.hasAttribute("hidden"));
  });

  it("an unadvertised current value keeps its own label, and Enter without navigating changes nothing", () => {
    const values = [
      { value: "model-a", label: "Model A" },
      { value: "model-b", label: "Model B" },
    ];
    const m = mount({ currentValue: "model-x-preview", currentLabel: "model-x-preview", values });
    assert.equal(m.input.value, "model-x-preview");
    m.input.dispatch("focus");
    assert.equal(activeLabel(m.root), undefined, "no advertised row is the committed one");
    m.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(m.calls.select, []);

    const again = mount({ currentValue: "model-x-preview", currentLabel: "model-x-preview", values });
    again.input.dispatch("focus");
    again.input.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(activeLabel(again.root), "Model A");
    again.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(again.calls.select, [["model", "model-a"]], "explicitly choosing the first row still selects");
  });
});

describe("modelPicker — favorites, in-place updates and lifecycle", () => {
  it("(a) pins advertised favorites above canonical groups without duplication", () => {
    const m = mount({}, ["m2"]);
    assert.equal(optionRows(m.root).length, VALUES.length, "the favorite is moved, not duplicated");
    assert.equal(rowByLabel(m.root, "Claude Haiku 4.5")!.querySelector(".model-picker-option-label")!.textContent, "Claude Haiku 4.5");
    assert.deepEqual(groupLabels(m.root), ["Favorites", "Anthropic", "Google", "OpenAI", "Meta", "Mistral", "Alibaba"]);

    const favored = starOf(m.root, "Claude Haiku 4.5");
    assert.equal(favored.getAttribute("aria-pressed"), "true");
    assert.equal(favored.getAttribute("aria-label"), "Favorite Claude Haiku 4.5");
    const plain = starOf(m.root, "Claude Opus 4.1");
    assert.equal(plain.getAttribute("aria-pressed"), "false");
    assert.equal(plain.getAttribute("aria-label"), "Favorite Claude Opus 4.1");
  });

  it("(b) toggles a favorite without selecting the model or closing the list", () => {
    const m = mount({}, ["m2"]);
    m.input.focus();
    m.input.dispatch("focus");
    // WR-05: bubble from the star so the row handler WOULD run without the
    // star's stopPropagation — the assertions now prove the mechanism.
    starOf(m.root, "Claude Opus 4.1").dispatchBubbling("click");
    starOf(m.root, "Claude Haiku 4.5").dispatchBubbling("click");
    assert.deepEqual(m.calls.favorite, [
      ["model", "m1", true],
      ["model", "m2", false],
    ]);
    assert.deepEqual(m.calls.select, []);
    assert.equal(m.input.value, "Claude Sonnet 4.5", "the star click never seeds a model label");
    assert.equal(m.list.hasAttribute("hidden"), false, "the star never closes the list");
    assert.equal(m.input.getAttribute("aria-expanded"), "true");
  });

  it("(b2) a star pointerdown never reaches the row's activation fast path", () => {
    const m = mount();
    m.input.dispatch("focus");
    starOf(m.root, "Claude Opus 4.1").dispatchBubbling("pointerdown");
    assert.deepEqual(m.calls.select, []);
    assert.equal(m.list.hasAttribute("hidden"), false, "the list stays open");
  });

  it("(c) ignores favorites whose value is no longer advertised", () => {
    const m = mount({}, ["gone", "also-gone"]);
    assert.equal(optionRows(m.root).length, VALUES.length);
    assert.equal(groupLabels(m.root).includes("Favorites"), false);
  });

  it("(e) patches a pushed value list in place, keeping query, open state and focus", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "gemini");
    const inputNode = m.input;
    updatePicker(m, {
      values: [...VALUES, { value: "g3", label: "Gemini 3 Pro", group: "Google" }],
    });
    assert.equal(m.root.querySelector(".model-picker-input"), inputNode, "the input node is never replaced");
    assert.equal(m.input.value, "gemini", "an open query survives the push");
    assert.equal(m.list.hasAttribute("hidden"), false, "the open list survives the push");
    assert.equal(m.env.document.activeElement, inputNode, "focus does not move");
    assert.deepEqual(labelsOf(m.root), ["Gemini 2.5 Pro", "Gemini 2.5 Flash", "Gemini 3 Pro"]);

    const closed = mount();
    updatePicker(closed, { currentValue: "g1" });
    assert.equal(closed.input.value, "Gemini 2.5 Pro", "a closed unfocused input follows the committed model");
  });

  it("(g) dispose is idempotent and a later update is a no-op", () => {
    const m = mount();
    const dispose = m.mod.disposeOptionPicker as (root: Element) => void;
    dispose(m.root);
    dispose(m.root);
    assert.equal(m.root.querySelector(".model-picker-list"), undefined);
    assert.doesNotThrow(() => updatePicker(m));
    assert.equal(m.root.querySelector(".model-picker-list"), undefined);
  });

  it("(h) a chat switch recreates the picker with an empty query and the new label", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "son");
    assert.equal(optionRows(m.root).length, 1);
    starOf(m.root, "Claude Sonnet 4.5").dispatch("click");
    assert.equal(m.calls.favorite.length, 1);

    (m.mod.disposeOptionPicker as (root: Element) => void)(m.root);
    const create = m.mod.createOptionPicker as (o: unknown) => { root: Element };
    const next = create({
      picker: picker({ currentValue: "g1" }),
      pendingValue: undefined,
      favorites: { values: [], toggle: m.intents.toggleFavorite },
      intents: { select: m.intents.select },
      variant: "inline",
      emptyLabel: "No models match",
    }).root;
    m.env.root.appendChild(next);
    assert.equal(next.querySelectorAll(".model-picker-option").length, VALUES.length, "the query starts empty");
    assert.ok(next.querySelector(".model-picker-list")!.hasAttribute("hidden"));
    assert.equal(next.querySelector(".model-picker-input")!.getAttribute("aria-expanded"), "false");
    assert.equal(next.querySelector(".model-picker-input")!.value, "Gemini 2.5 Pro");
    assert.equal(
      next.querySelectorAll(".model-picker-star").every((star) => star.getAttribute("aria-pressed") === "false"),
      true,
      "a fresh instance starts with no star pressed",
    );
  });
});

describe("modelPicker — pointer activation guard", () => {
  const sonRow = (m: Mounted): Element => {
    const row = rowByLabel(m.root, "Claude Sonnet 4.5");
    assert.ok(row, "the Sonnet row must be rendered");
    return row!;
  };

  const openOnSon = (): Mounted => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "son");
    return m;
  };

  it("ignores a right-button pointerdown", () => {
    const m = openOnSon();
    sonRow(m).dispatchBubbling("pointerdown", { button: 2 });
    assert.deepEqual(m.calls.select, []);
    assert.equal(m.list.hasAttribute("hidden"), false, "the list stays open");
    assert.equal(m.input.value, "son", "the typed query survives");
  });

  it("lets a touch tap commit exactly once through the click fallback", () => {
    const m = openOnSon();
    const row = sonRow(m);
    row.dispatchBubbling("pointerdown", { pointerType: "touch" });
    assert.deepEqual(m.calls.select, [], "a touch pointerdown is not a selection");
    assert.equal(m.list.hasAttribute("hidden"), false);
    row.dispatchBubbling("click");
    assert.deepEqual(m.calls.select, [["model", "m3"]], "the tap commits through the click fallback");
  });

  it("commits exactly once for a primary pointerdown, and not again on the click", () => {
    const m = openOnSon();
    const row = sonRow(m);
    row.dispatchBubbling("pointerdown");
    assert.deepEqual(m.calls.select, [["model", "m3"]]);
    row.dispatchBubbling("click");
    assert.deepEqual(m.calls.select, [["model", "m3"]], "the pointer de-dupe still holds");
  });

  it("prevents the mousedown default on rows and on the Clear action", () => {
    const m = openOnSon();
    assert.equal(sonRow(m).dispatchBubbling("mousedown"), true, "a row keeps focus on the input");
    typeQuery(m, "zzz");
    const clear = m.root.querySelector(".model-picker-clear");
    assert.ok(clear, "the empty state renders Clear");
    assert.equal(clear!.dispatchBubbling("mousedown"), true, "Clear keeps focus on the input");
  });

  it("Clear keeps the list open, focused and repopulated, including after a rebuild", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "zzz");
    const first = m.root.querySelector(".model-picker-clear");
    assert.ok(first, "the empty state renders Clear");
    first!.dispatchBubbling("pointerdown");
    assert.equal(m.list.hasAttribute("hidden"), false, "Clear must not close the list");
    assert.equal(optionRows(m.root).length, VALUES.length);
    assert.equal(m.env.document.activeElement, m.input, "Clear keeps the input focused");
    assert.equal(m.input.value, "");

    typeQuery(m, "zzz");
    const rebuilt = m.root.querySelector(".model-picker-clear");
    assert.ok(rebuilt, "a rebuilt empty state renders a fresh Clear");
    rebuilt!.dispatchBubbling("pointerdown");
    assert.equal(m.list.hasAttribute("hidden"), false, "a rebuilt Clear must not close the list");
    assert.equal(optionRows(m.root).length, VALUES.length);
    assert.equal(m.env.document.activeElement, m.input);
    assert.equal(m.input.value, "");
  });
});

describe("modelPicker — sync, focus loss and accessible name", () => {
  it("(a) a focused, closed input follows a pushed currentValue (WR-01)", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    m.input.dispatch("keydown", { key: "Escape" });
    assert.ok(m.list.hasAttribute("hidden"), "list closed");
    assert.equal(m.env.document.activeElement, m.input, "the input is still focused");
    updatePicker(m, { currentValue: "g1" });
    assert.equal(m.input.value, "Gemini 2.5 Pro", "closed input resyncs to the committed label");
  });

  it("(b) focusout to an element outside the component closes the list (WR-03)", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    const composer = new Element("textarea");
    m.env.root.appendChild(composer);
    m.input.dispatchBubbling("focusout", { relatedTarget: composer });
    assert.ok(m.list.hasAttribute("hidden"), "the list closes on outside focus");
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
  });

  it("(c) focusout that stays inside the component (the star) keeps the list open (WR-03)", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    m.input.dispatchBubbling("focusout", { relatedTarget: starOf(m.root, "Claude Opus 4.1") });
    assert.equal(m.list.hasAttribute("hidden"), false, "a star click must not close the list");
  });

  it("(d) a row pointerdown commits before the ensuing focusout can close (WR-03)", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    optionRows(m.root).find((row) =>
      row.querySelector(".model-picker-option-label")!.textContent === "Gemini 2.5 Pro")!
      .dispatch("pointerdown");
    assert.deepEqual(m.calls.select, [["model", "g1"]]);
  });

  it("(e) a pushed picker rename refreshes the accessible name (IN-04)", () => {
    const m = mount();
    updatePicker(m, { name: "Preferred model" });
    assert.equal(m.input.getAttribute("aria-label"), "Preferred model");
    assert.equal(m.input.title, "Preferred model");
    assert.equal(m.list.getAttribute("aria-label"), "Preferred model");
  });

  it("clicking the still-focused input reopens the list after a pick; a click that also focuses keeps it open", () => {
    const m = mount({ currentValue: "m1", currentLabel: "Claude Opus 4.1" });
    m.input.focus();
    m.input.dispatch("focus");
    m.input.dispatch("keydown", { key: "ArrowDown" });
    m.input.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(m.calls.select, [["model", "m2"]]);
    assert.ok(m.list.hasAttribute("hidden"), "the pick closes the list");
    assert.equal(m.env.document.activeElement, m.input, "the input keeps focus after the pick");

    m.input.dispatch("click");
    assert.equal(m.input.getAttribute("aria-expanded"), "true", "clicking the still-focused input reopens it");
    assert.equal(m.list.hasAttribute("hidden"), false);
    assert.deepEqual(m.input.selection, [0, "Claude Haiku 4.5".length], "the reopened label is selected for replacement");

    m.input.dispatch("keydown", { key: "Escape" });
    assert.ok(m.list.hasAttribute("hidden"), "Escape closes the list");
    m.input.dispatch("focus"); // browser focus from mousedown
    m.input.dispatch("click"); // the same click's click event
    assert.equal(m.input.getAttribute("aria-expanded"), "true", "a focusing click must not open and close the list");
    assert.equal(m.list.hasAttribute("hidden"), false);
  });
});

// 50-04 (MODEL-04/MODEL-07/MODEL-08): baseline-preservation evidence that the
// additive failure state did not perturb the shipped picker contract.
describe("50-04: shipped picker contract preserved", () => {

  it("an unadvertised favorite renders no phantom row and reappears when advertised again", () => {
    const stored = ["retired"];
    const m = mount({}, stored);
    assert.equal(optionRows(m.root).length, VALUES.length, "no phantom row and no duplicate");
    assert.equal(groupLabels(m.root).includes("Favorites"), false, "no empty Favorites group");
    assert.deepEqual(stored, ["retired"], "the stored favorite input is retained, not pruned");
    assert.deepEqual(m.calls.favorite, [], "no renderer-side write");

    updatePicker(m, { values: [...VALUES, { value: "retired", label: "Retired Model" }] }, stored);
    assert.deepEqual(groupLabels(m.root).slice(0, 2), ["Favorites", "Anthropic"],
      "the retained value reappears without a new write");
    assert.equal(starOf(m.root, "Retired Model").getAttribute("aria-pressed"), "true");
    assert.deepEqual(m.calls.favorite, [], "reappearing is projection only");
  });

  it("an echo patches the stars in place, keeping the open list, active row and query", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "son");
    assert.equal(activeLabel(m.root), "Claude Sonnet 4.5");
    const inputNode = m.input;
    updatePicker(m, {}, ["m3"]);
    assert.equal(m.root.querySelector(".model-picker-input"), inputNode, "same input node");
    assert.equal(m.input.value, "son", "query survives");
    assert.equal(m.list.hasAttribute("hidden"), false, "list stays open");
    assert.equal(activeLabel(m.root), "Claude Sonnet 4.5", "active row survives");
    assert.deepEqual(labelsOf(m.root), ["Claude Sonnet 4.5"], "no duplicate row for the favorite");
    assert.equal(starOf(m.root, "Claude Sonnet 4.5").getAttribute("aria-pressed"), "true");
  });
});

describe("optionPicker — generic picker without favorites", () => {
  function mountPlain(emptyLabel = "No matching options"): Mounted {
    const env = minimalContext();
    const mod = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "optionPicker.js"));
    const calls: Calls = { select: [], favorite: [] };
    const intents = {
      select: (configId: string, value: string) => calls.select.push([configId, value]),
      toggleFavorite: (configId: string, value: string, favorite: boolean) => calls.favorite.push([configId, value, favorite]),
    };
    const create = mod.createOptionPicker as (o: unknown) => { root: Element };
    const { root } = create({
      picker: picker({
        id: "thought", name: "Thought", currentValue: "m1",
        currentLabel: "Claude Opus 4.1", values: VALUES,
      }),
      pendingValue: undefined,
      intents: { select: intents.select },
      variant: "inline",
      emptyLabel,
    });
    env.root.appendChild(root);
    const input = root.querySelector(".model-picker-input");
    const list = root.querySelector(".model-picker-list");
    assert.ok(input, "the combobox input must be mounted");
    assert.ok(list, "the listbox must be mounted");
    return { env, mod, root, input: input!, list: list!, variant: "inline", calls, intents };
  }

  it("renders no star controls or Favorites group and emits only select", () => {
    const m = mountPlain();
    assert.equal(m.root.querySelectorAll(".model-picker-star").length, 0, "no favorite controls");
    typeQuery(m, "");
    assert.equal(groupLabels(m.root).includes("Favorites"), false, "no Favorites group");
    assert.deepEqual(groupLabels(m.root), ["Anthropic", "Google", "OpenAI", "Meta", "Mistral", "Alibaba"]);
    optionRows(m.root).find((row) =>
      row.querySelector(".model-picker-option-label")!.textContent === "Gemini 2.5 Pro")!.dispatch("click");
    assert.deepEqual(m.calls.select, [["thought", "g1"]]);
    assert.deepEqual(m.calls.favorite, []);
  });

  it("uses the explicit empty-state label", () => {
    const m = mountPlain("No matching options");
    typeQuery(m, "zzz");
    assert.equal(m.root.querySelector(".model-picker-empty")!.textContent, "No matching options");
  });

  it("updates a favorites capability off and on in place", () => {
    const m = mountPlain();
    const input = m.input;
    updatePicker(m, {});
    // updatePicker re-enables favorites; an omitted capability removes them.
    (m.mod.updateOptionPicker as (root: Element, o: unknown) => void)(m.root, {
      picker: picker({ id: "thought", name: "Thought" }),
      pendingValue: undefined,
      intents: { select: m.intents.select },
      variant: "inline",
      emptyLabel: "No matching options",
    });
    assert.equal(m.root.querySelector(".model-picker-input"), input, "same input node");
    assert.equal(m.root.querySelectorAll(".model-picker-star").length, 0, "stars removed");
  });
});
