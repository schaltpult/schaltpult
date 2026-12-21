// Extracted from ./modelPicker.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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
  const mod = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "modelPicker.js"));
  const calls: Calls = { select: [], favorite: [] };
  const intents = {
    select: (configId: string, value: string) => calls.select.push([configId, value]),
    toggleFavorite: (configId: string, value: string, favorite: boolean) => calls.favorite.push([configId, value, favorite]),
  };
  const create = mod.createModelPicker as (o: unknown) => { root: Element };
  const { root } = create({
    picker: picker(patch),
    pendingValue: undefined,
    favorites,
    intents,
    variant,
  });
  env.root.appendChild(root);
  const input = root.querySelector(".model-picker-input");
  const list = root.querySelector(".model-picker-list");
  assert.ok(input, "the combobox input must be mounted");
  assert.ok(list, "the listbox must be mounted");
  return { env, mod, root, input: input!, list: list!, variant, calls, intents };
}

const optionRows = (root: Element): Element[] => root.querySelectorAll(".model-picker-option");
const labelsOf = (root: Element): string[] =>
  optionRows(root).map((row) => row.querySelector(".model-picker-option-label")!.textContent);
const groupLabels = (root: Element): string[] => root.querySelectorAll(".model-picker-group").map((el) => el.textContent);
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

  it("renders no rows when nothing matches", () => {
    const m = mount();
    typeQuery(m, "nothing here");
    assert.equal(optionRows(m.root).length, 0);
  });
});

describe("modelPicker — overlay geometry", () => {
  it("sizes the fixed overlay to its content with the input width as the floor", () => {
    const m = mount({}, [], "overlay");
    m.input.clientWidth = 163;
    m.input.focus();
    m.input.dispatch("focus");
    assert.equal(m.list.style.position, "fixed");
    assert.equal(m.list.style.width, "max-content", "long model names must be able to widen the list");
    assert.equal(m.list.style.minWidth, "163px", "the list must never be narrower than its input");
    assert.equal(m.list.style.maxWidth, "calc(100vw - 0px - 8px)", "the list must stay inside the viewport");
    assert.equal(m.list.style.boxSizing, "border-box", "the 1 px border must stay inside the box");
    assert.equal(m.list.style.left, "0px");
  });
});

describe("modelPicker — grouping, current pin, empty state and keyboard", () => {

  it("(h) keeps aria-expanded in sync across open and commit", () => {
    const m = mount();
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
    m.input.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(m.input.getAttribute("aria-expanded"), "true");
    assert.equal(m.list.hasAttribute("hidden"), false);
    m.input.dispatch("keydown", { key: "Enter" });
    assert.equal(m.input.getAttribute("aria-expanded"), "false");
  });
});

describe("modelPicker — favorites, in-place updates and lifecycle", () => {

  it("(d) filters the Favorites group like any other group", () => {
    const m = mount({}, ["x4"]);
    typeQuery(m, "qwen");
    assert.equal(optionRows(m.root).length, 1);
    assert.deepEqual(labelsOf(m.root), ["Qwen3 Coder"]);
    assert.deepEqual(groupLabels(m.root).slice(0, 2), ["Current", "Favorites"]);

    const other = mount({}, ["m2"]);
    typeQuery(other, "son");
    assert.equal(groupLabels(other.root).includes("Favorites"), false, "an empty Favorites group is omitted");
    assert.deepEqual(labelsOf(other.root), ["Claude Sonnet 4.5"]);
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

  it("ignores a middle-button pointerdown", () => {
    const m = openOnSon();
    sonRow(m).dispatchBubbling("pointerdown", { button: 1 });
    assert.deepEqual(m.calls.select, []);
    assert.equal(m.list.hasAttribute("hidden"), false);
    assert.equal(m.input.value, "son");
  });
});

// 50-04 (MODEL-04/MODEL-07/MODEL-08): baseline-preservation evidence that the
// additive failure state did not perturb the shipped picker contract.
describe("50-04: shipped picker contract preserved", () => {
  it("a star click never selects or closes and keeps the typed query and focus", () => {
    const m = mount();
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "son 4.5");
    assert.equal(optionRows(m.root).length, 1, "one matching row");
    starOf(m.root, "Claude Sonnet 4.5").dispatchBubbling("click");
    assert.deepEqual(m.calls.select, [], "no select intent from a star click");
    assert.deepEqual(m.calls.favorite, [["model", "m3", true]], "one explicit-boolean intent");
    assert.equal(m.list.hasAttribute("hidden"), false, "the list stays open");
    assert.equal(m.input.value, "son 4.5", "the query is untouched");
    assert.equal(m.env.document.activeElement, m.input, "focus stays on the combobox");
  });

  it("Clear rebuilds the full list focused and open after the query narrowed it", () => {
    const m = mount({}, ["m2"]);
    m.input.focus();
    m.input.dispatch("focus");
    typeQuery(m, "zzz");
    m.root.querySelector(".model-picker-clear")!.dispatchBubbling("pointerdown");
    assert.equal(m.list.hasAttribute("hidden"), false, "list open");
    assert.equal(m.env.document.activeElement, m.input, "input focused");
    assert.equal(optionRows(m.root).length, VALUES.length, "canonical rows restored");
    assert.deepEqual(groupLabels(m.root), ["Favorites", "Anthropic", "Google", "OpenAI", "Meta", "Mistral", "Alibaba"],
      "the pinned Favorites group is rebuilt first");
  });
});
