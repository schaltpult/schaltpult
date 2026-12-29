// The control of one session option in the status bar and the options panel: a
// checkbox for an on/off option, the shared combobox for a list of values. Both
// mount sites use only this module, so they need not know which one it is.
// Changing the kind of a mounted control is unsupported; mount sites rebuild.

import { h } from "./dom.js";
import { createOptionPicker, disposeOptionPicker, returnFocusToPicker, updateOptionPicker, type OptionPickerOptions } from "./optionPicker.js";
import { buildOptionsPanel, takesFavorites, type OptionsCategory, type PanelPicker } from "../presentation/sessionOptions.js";
import { getOwnValue } from "../storage/dictionary.js";

const TOGGLE_CLASS = "option-toggle";

/** The root of either control, and the element in it that takes the focus. */
export const OPTION_CONTROL_SELECTOR = `.model-picker, .${TOGGLE_CLASS}`;
export const OPTION_FOCUS_SELECTOR = `.model-picker-input, .${TOGGLE_CLASS}-input`;

export type OptionControlOptions = OptionPickerOptions & {
  /** Beside a checkbox: the option's name, or On/Off where the name already stands before it. */
  toggleText: "name" | "state";
};

/** The one option-control option mapping for both mount sites (status bar
 * overlay and inline options panel). */
export function optionPickerOptions(
  picker: PanelPicker,
  category: OptionsCategory | undefined,
  env: {
    pendingPicks: Record<string, string>;
    favorites: Record<string, readonly string[]>;
    variant: "overlay" | "inline";
    select: (configId: string, value: string) => boolean | void;
    toggleFavorite: (configId: string, value: string, favorite: boolean) => void;
  },
): OptionControlOptions {
  const favorites = takesFavorites(category, picker)
    ? { values: getOwnValue(env.favorites, picker.id) ?? [], toggle: env.toggleFavorite }
    : undefined;
  return {
    picker,
    pendingValue: getOwnValue(env.pendingPicks, picker.id),
    intents: { select: env.select },
    ...(favorites !== undefined ? { favorites } : {}),
    variant: env.variant,
    emptyLabel: category === "Model" ? "No models match" : "No matching options",
    // The name stands before the control.
    toggleText: "state",
  };
}

/** The picker block a configId belongs to, with its category. */
export function findPicker(
  blocks: ReturnType<typeof buildOptionsPanel>["blocks"],
  configId: string,
): { picker: PanelPicker; category: OptionsCategory } | undefined {
  for (const block of blocks) {
    const picker = block.pickers.find((p) => p.id === configId);
    if (picker !== undefined) return { picker, category: block.category };
  }
  return undefined;
}

const toggles = new WeakMap<HTMLElement, { box: HTMLInputElement; text: HTMLElement; opts: OptionControlOptions }>();

export function isToggleControl(root: HTMLElement): boolean {
  return root.classList.contains(TOGGLE_CLASS);
}

function renderToggle(root: HTMLElement): void {
  const mounted = toggles.get(root);
  if (mounted === undefined) return;
  const { box, text, opts: { picker, pendingValue, toggleText } } = mounted;
  const value = pendingValue ?? picker.currentValue;
  box.checked = value === "true";
  box.setAttribute("aria-label", picker.name);
  root.title = picker.description ?? picker.name;
  text.textContent = toggleText === "name" ? picker.name : picker.values.find(entry => entry.value === value)?.label ?? value;
}

export function createOptionControl(opts: OptionControlOptions): HTMLElement {
  if (opts.picker.toggle !== true) return createOptionPicker(opts).root;
  const root = h("label", TOGGLE_CLASS);
  root.dataset.configId = opts.picker.id;
  const box = h("input", `${TOGGLE_CLASS}-input`) as HTMLInputElement;
  box.setAttribute("type", "checkbox");
  const text = h("span", `${TOGGLE_CLASS}-text`);
  text.setAttribute("aria-hidden", "true"); // the checkbox has the name and the state
  root.append(box, text);
  toggles.set(root, { box, text, opts });
  box.addEventListener("change", () => {
    const { picker, intents } = toggles.get(root)!.opts;
    if (intents.select(picker.id, String(box.checked)) === false) renderToggle(root);
  });
  renderToggle(root);
  return root;
}

export function updateOptionControl(root: HTMLElement, opts: OptionControlOptions): void {
  const mounted = toggles.get(root);
  if (mounted === undefined) return updateOptionPicker(root, opts);
  mounted.opts = opts;
  renderToggle(root);
}

/** Give a rebuilt control the focus its predecessor had. */
export function returnFocusTo(root: HTMLElement): void {
  const toggle = toggles.get(root);
  if (toggle === undefined) returnFocusToPicker(root);
  else toggle.box.focus();
}

export function disposeOptionControl(root: HTMLElement): void {
  if (!toggles.delete(root)) disposeOptionPicker(root);
}
