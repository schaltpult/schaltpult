// Shared editable option combobox (substring filter, optional favorites).
// Both mount sites — the session options panel (inline) and the status bar
// (fixed overlay) — render this one component; mounted instances live in a
// module WeakMap keyed by their root element so a values-only push patches in
// place.
//
// updateOptionPicker patches the value set, favorite state and labels only:
// the input node, the typed query, the open list and the active row survive.
// Changing the picker id or variant is unsupported — mount sites rebuild.

import { filterTokens, matchesTokens } from "../presentation/textFilter.js";
import type { PanelPicker } from "../presentation/sessionOptions.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { createPopupState, stepIndex, type PopupState } from "./keyNav.js";

const OPTION_PICKER_CLASS = "model-picker";
const INPUT_CLASS = "model-picker-input";
const LIST_CLASS = "model-picker-list";
const OPTION_CLASS = "model-picker-option";
const OPTION_ACTIVE_CLASS = "model-picker-option-active";
const OPTION_LABEL_CLASS = "model-picker-option-label";
const OPTION_DESCRIPTION_CLASS = "model-picker-option-description";
const OPTION_TEXT_CLASS = "model-picker-option-text";
/** The pinned committed row — deliberately not OPTION_CLASS so canonical-row
 * selectors/counts stay unambiguous. */
const OPTION_CURRENT_CLASS = "model-picker-option-current";
const GROUP_CLASS = "model-picker-group";
const EMPTY_CLASS = "model-picker-empty";
const CLEAR_CLASS = "model-picker-clear";
const STAR_CLASS = "model-picker-star";
const FAVORITES_GROUP = "Favorites";

interface OptionPickerIntents {
  /** Returns false when the choice did not go out, so the label stays. */
  select(configId: string, value: string): boolean | void;
}

/** Present only when the picker offers favorites; absence disables stars,
 * the Favorites group and favorite intents. */
interface OptionPickerFavorites {
  values: readonly string[];
  toggle(configId: string, value: string, favorite: boolean): void;
}

export interface OptionPickerOptions {
  picker: PanelPicker;
  pendingValue: string | undefined;
  intents: OptionPickerIntents;
  favorites?: OptionPickerFavorites;
  /** "overlay" (status bar) or "inline" (options panel). */
  variant: "overlay" | "inline";
  /** Sentence shown when the query matches no advertised value. */
  emptyLabel: string;
}

type PickerValue = PanelPicker["values"][number];

/** Every token must occur in label + raw value + group (case-insensitive). */
function matches(value: PickerValue, tokens: string[]): boolean {
  return matchesTokens([value.label, value.value, value.group ?? ""], tokens);
}

interface OptionPickerInstance {
  rootId: string;
  root: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  picker: PanelPicker;
  pendingValue: string | undefined;
  favorites: OptionPickerFavorites | undefined;
  intents: OptionPickerIntents;
  variant: "overlay" | "inline";
  emptyLabel: string;
  query: string;
  open: boolean;
  /** Value of the active nav-order row, or null. */
  activeValue: string | null;
  /** Nav-order values of the last render (Current pin excluded). */
  nav: PickerValue[];
  popup: PopupState;
  /** The focus comes from a rebuild, not from the user: the list stays closed. */
  returning: boolean;
}

const mounted = new WeakMap<HTMLElement, OptionPickerInstance>();
let pickerCounter = 0;

/** Give a rebuilt picker the focus its predecessor had, without opening its list. */
export function returnFocusToPicker(root: HTMLElement): void {
  const inst = mounted.get(root);
  if (inst === undefined) return;
  inst.returning = true;
  inst.input.focus();
  inst.returning = false;
}

/** Effective committed value: an advertised pending pick wins, else the
 * advertised host value, else undefined (the agent reports a value it does
 * not advertise; no advertised row is the committed one). */
function effectiveCurrent(inst: OptionPickerInstance): string | undefined {
  const advertised = (value: string | undefined): value is string =>
    value !== undefined && inst.picker.values.some((v) => v.value === value);
  if (advertised(inst.pendingValue)) return inst.pendingValue;
  if (advertised(inst.picker.currentValue)) return inst.picker.currentValue;
  return undefined;
}

/** Label of the committed value; an unadvertised host value shows the host's
 * own label (never another row's). */
function currentLabel(inst: OptionPickerInstance): string {
  const wanted = effectiveCurrent(inst);
  const row = inst.picker.values.find((v) => v.value === wanted);
  if (row !== undefined) return row.label;
  return inst.picker.currentLabel || inst.picker.currentValue;
}

function starButton(
  inst: OptionPickerInstance,
  value: PickerValue,
  favorites: OptionPickerFavorites,
): HTMLElement {
  const pressed = favorites.values.includes(value.value);
  // Trade-off (accepted, see 39-REVIEW-FIX.md): the star is a
  // tabindex="-1" descendant of a role="option" row, so combobox focus never
  // leaves the input; it is reached by pointer or AT browse mode. Interactive
  // descendants of an option are presentation in ARIA, so the star's
  // aria-label/aria-pressed can be dropped from the accessibility tree. A
  // separate focusable star column would fix that but needs a second focus
  // owner; it was rejected for this phase and the limitation is unresolved.
  const star = h("button", STAR_CLASS);
  star.setAttribute("type", "button");
  star.setAttribute("tabindex", "-1");
  star.setAttribute("aria-pressed", pressed ? "true" : "false");
  star.setAttribute("aria-label", `Favorite ${value.label}`);
  star.textContent = pressed ? "\u2605" : "\u2606";
  // Pointerdown is the row-activation fast path; the star must never reach it.
  star.addEventListener("pointerdown", (e) => e.stopPropagation());
  // Keep focus on the input: without this, mousedown blurs the input and the
  // root's focusout handler closes the list before the click toggles.
  star.addEventListener("mousedown", (e) => e.preventDefault());
  star.addEventListener("click", (e) => {
    e.stopPropagation(); // never select or close
    favorites.toggle(inst.picker.id, value.value, !pressed);
  });
  return star;
}

/** Activate on pointerdown (the list may close on the ensuing focusout) with
 * a click fallback for keyboard/AT activation, which has no pointerdown. */
function onActivate(el: HTMLElement, activate: () => void): void {
  let viaPointer = false;
  el.addEventListener("pointerdown", (e: PointerEvent) => {
    // Only a primary, non-touch press selects: non-primary buttons get a
    // pointerdown but no click, and a touch pointerdown may become a scroll.
    if (e.button !== 0 || e.isPrimary === false || e.pointerType === "touch") return;
    // Cancel the compatibility mousedown so the browser never moves focus off
    // the input; activation re-renders and would detach the pressed node before
    // its own mousedown listener could run (the Clear button case).
    e.preventDefault();
    viaPointer = true;
    activate();
  });
  // Keep focus on the combobox input so the root focusout close cannot fire
  // before the activation completes (same mechanism as the star).
  el.addEventListener("mousedown", (e: MouseEvent) => e.preventDefault());
  el.addEventListener("click", () => {
    if (viaPointer) {
      viaPointer = false;
      return;
    }
    activate();
  });
}

function optionRow(inst: OptionPickerInstance, value: PickerValue, id: string, pinned: boolean): HTMLElement {
  const row = h("div", pinned ? OPTION_CURRENT_CLASS : OPTION_CLASS);
  row.id = id;
  row.setAttribute("role", "option");
  if (pinned) row.setAttribute("aria-current", "true");
  const text = h("div", OPTION_TEXT_CLASS);
  const label = h("span", OPTION_LABEL_CLASS);
  label.textContent = value.label; // agent data, textContent only
  label.title = value.label; // §4/§8: full value recovers an ellipsized label
  text.append(label);
  if (value.description !== undefined) {
    const description = h("span", OPTION_DESCRIPTION_CLASS);
    description.textContent = value.description; // agent data, textContent only
    description.title = value.description;
    text.append(description);
  }
  row.append(text);
  if (inst.favorites !== undefined) row.append(starButton(inst, value, inst.favorites));
  onActivate(row, () => {
    // The pinned row is already committed: close without a redundant select.
    if (pinned) closeList(inst);
    else commit(inst, value);
  });
  return row;
}

interface RenderGroup {
  label: string | undefined;
  values: PickerValue[];
}

/** Matching values in canonical order, grouped by their group label; groups
 * without a match emit nothing. Ungrouped values form one headerless block. */
function visibleGroups(inst: OptionPickerInstance, tokens: string[], excluded: ReadonlySet<string>): RenderGroup[] {
  const groups: RenderGroup[] = [];
  const index = new Map<string, RenderGroup>();
  for (const value of inst.picker.values) {
    if (excluded.has(value.value) || !matches(value, tokens)) continue;
    const key = value.group ?? "";
    let group = index.get(key);
    if (group === undefined) {
      group = { label: value.group, values: [] };
      index.set(key, group);
      groups.push(group);
    }
    group.values.push(value);
  }
  return groups;
}

/** The bar list is an overlay whose nearest ancestor clips overflow.
 * Position it with `position: fixed` from the input rect so it escapes that
 * clip while staying inside the viewport. Re-measured on every render while
 * open so a layout change (composer growth, window resize) re-anchors it. */
function positionOverlay(inst: OptionPickerInstance): void {
  const rect = inst.input.getBoundingClientRect();
  const viewportHeight = typeof window === "undefined" ? 0 : (window.innerHeight ?? 0);
  // 39 UAT: the overlay sizes to its widest row so long labels fit; the
  // input is the floor, the viewport's right edge the ceiling. The input stays
  // the anchor, so the list grows rightward. border-box keeps the border
  // inside the box, so no click outside the picker band hits a row.
  const left = Math.max(0, rect.left);
  const floor = Math.max(0, rect.right - rect.left);
  inst.list.style.position = "fixed";
  inst.list.style.left = `${left}px`;
  inst.list.style.width = "max-content";
  inst.list.style.minWidth = `${floor}px`;
  inst.list.style.maxWidth = `calc(100vw - ${left}px - 8px)`;
  inst.list.style.boxSizing = "border-box";
  inst.list.style.bottom = `${Math.max(0, viewportHeight - rect.top)}px`;
  inst.list.style.maxHeight = `${Math.min(240, Math.max(0, rect.top - 8))}px`;
}

function render(inst: OptionPickerInstance, resetActive: boolean, revealActive = false): void {
  const scrollTop = inst.list.scrollTop;
  const tokens = filterTokens(inst.query);
  const advertised = new Set(inst.picker.values.map((v) => v.value));
  const favorited = new Set(
    (inst.favorites?.values ?? []).filter((value) => advertised.has(value)),
  );
  const favorites = inst.favorites === undefined
    ? []
    : inst.picker.values.filter((v) => favorited.has(v.value) && matches(v, tokens));
  const groups = visibleGroups(inst, tokens, favorited);
  const visible = [...favorites, ...groups.flatMap((group) => group.values)];
  const wanted = effectiveCurrent(inst);
  const current = inst.picker.values.find((v) => v.value === wanted);
  const pin = tokens.length > 0 && current !== undefined && !visible.some((v) => v.value === current.value)
    ? current
    : undefined;

  inst.nav = visible;
  // Without a query the committed row is the active one (Enter on a freshly
  // opened list keeps the value); with none advertised nothing is active.
  // With a query the first match is active.
  const defaultActive = tokens.length === 0
    ? (current !== undefined && visible.some((v) => v.value === current.value) ? current.value : null)
    : visible[0]?.value ?? null;
  const activeVisible = inst.activeValue !== null && visible.some((v) => v.value === inst.activeValue);
  if (resetActive || (!activeVisible && (inst.activeValue !== null || tokens.length > 0))) {
    inst.activeValue = defaultActive;
  }

  inst.list.textContent = "";
  let nextId = 0;
  const idOf = new Map<string, string>();
  const rowOf = new Map<string, HTMLElement>();
  const appendRow = (value: PickerValue, pinned: boolean): void => {
    const id = `${inst.rootId}-opt-${nextId++}`;
    const row = optionRow(inst, value, id, pinned);
    inst.list.appendChild(row);
    if (!pinned) {
      idOf.set(value.value, id);
      rowOf.set(value.value, row);
    }
  };

  if (pin !== undefined) {
    const header = h("div", GROUP_CLASS);
    header.setAttribute("role", "presentation");
    header.textContent = "Current";
    inst.list.appendChild(header);
    appendRow(pin, true);
  }

  if (favorites.length > 0) {
    const header = h("div", GROUP_CLASS);
    header.setAttribute("role", "presentation");
    header.textContent = FAVORITES_GROUP;
    inst.list.appendChild(header);
    for (const value of favorites) appendRow(value, false);
  }

  for (const group of groups) {
    if (group.label !== undefined) {
      const header = h("div", GROUP_CLASS);
      header.setAttribute("role", "presentation");
      header.textContent = group.label; // agent data, textContent only
      inst.list.appendChild(header);
    }
    for (const value of group.values) appendRow(value, false);
  }
  for (const [value, row] of rowOf) row.classList.toggle(OPTION_ACTIVE_CLASS, value === inst.activeValue);

  if (visible.length === 0) {
    const empty = h("div", EMPTY_CLASS);
    empty.textContent = inst.emptyLabel;
    const clear = h("button", CLEAR_CLASS);
    clear.setAttribute("type", "button");
    clear.textContent = "Clear";
    onActivate(clear, () => {
      inst.query = "";
      inst.input.value = "";
      openList(inst);
      inst.input.focus();
      render(inst, true);
    });
    inst.list.append(empty, clear);
  }

  // aria-activedescendant is written from the ids created in this same pass.
  inst.popup.setActive(inst.open && inst.activeValue !== null ? idOf.get(inst.activeValue) : undefined);
  if (inst.open && inst.variant === "overlay") positionOverlay(inst);
  if (!resetActive) inst.list.scrollTop = scrollTop;
  if (revealActive && inst.activeValue !== null) rowOf.get(inst.activeValue)?.scrollIntoView({ block: "nearest" });
}

function closeList(inst: OptionPickerInstance, keepInput = false): void {
  inst.query = "";
  inst.open = false;
  inst.activeValue = null;
  inst.popup.setOpen(false);
  if (!keepInput) inst.input.value = currentLabel(inst);
}

function openList(inst: OptionPickerInstance): void {
  inst.open = true;
  inst.popup.setOpen(true);
}

function selectText(input: HTMLInputElement): void {
  input.select();
}

function commit(inst: OptionPickerInstance, value: PickerValue): void {
  if (inst.intents.select(inst.picker.id, value.value) === false) {
    closeList(inst);
    return;
  }
  inst.input.value = value.label;
  closeList(inst, true);
}

export function createOptionPicker(opts: OptionPickerOptions): { root: HTMLElement } {
  const rootId = `option-picker-${++pickerCounter}`;
  const root = h("div", `${OPTION_PICKER_CLASS} ${opts.variant === "overlay" ? "model-picker-overlay" : "model-picker-inline"}`);
  root.dataset.configId = opts.picker.id;

  const input = h("input", INPUT_CLASS);
  input.setAttribute("type", "text");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-label", opts.picker.name);
  input.title = opts.picker.name;

  const list = h("div", LIST_CLASS);
  list.id = `${rootId}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", opts.picker.name);
  list.setAttribute("hidden", "");
  input.setAttribute("aria-controls", list.id);

  root.append(input, list);

  const popup = createPopupState({ input, list });
  const inst: OptionPickerInstance = {
    rootId,
    root,
    input,
    list,
    picker: opts.picker,
    pendingValue: opts.pendingValue,
    favorites: opts.favorites,
    intents: opts.intents,
    variant: opts.variant,
    emptyLabel: opts.emptyLabel,
    query: "",
    open: false,
    activeValue: null,
    nav: [],
    popup,
    returning: false,
  };
  mounted.set(root, inst);

  input.value = currentLabel(inst);
  render(inst, true);

  /** Opening from the input selects the label: the next keystroke
   *  replaces it instead of appending to it. */
  function openFromInput(): void {
    openList(inst);
    render(inst, true);
    selectText(input);
  }

  input.addEventListener("focus", () => {
    if (!inst.returning) openFromInput();
  });
  // Reopen after a pick or Escape; a click that also focuses has opened it
  // already (focus fires first) and must not toggle it closed.
  input.addEventListener("click", () => {
    if (!inst.open) openFromInput();
  });
  input.addEventListener("input", () => {
    inst.query = input.value;
    openList(inst);
    render(inst, true);
  });
  input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    const key = e.key;
    if (key === "ArrowDown" || key === "ArrowUp") {
      e.preventDefault();
      if (!inst.open) {
        openFromInput();
        return;
      }
      const nav = inst.nav;
      const index = nav.findIndex((v) => v.value === inst.activeValue);
      const next = stepIndex(key, index, nav.length, { wrap: true });
      if (next !== undefined) inst.activeValue = nav[next]!.value;
      render(inst, false, true);
      return;
    }
    if (key === "Home" || key === "End") {
      e.preventDefault();
      if (!inst.open) openFromInput();
      else render(inst, true);
      const next = stepIndex(key, 0, inst.nav.length, { wrap: true });
      if (next !== undefined) inst.activeValue = inst.nav[next]!.value;
      render(inst, false, true);
      return;
    }
    if (key === "Enter") {
      if (!inst.open) return;
      e.preventDefault();
      const active = inst.nav.find((v) => v.value === inst.activeValue);
      if (active === undefined) return;
      if (active.value === effectiveCurrent(inst)) {
        // Enter on the already committed row is not a change: send no intent.
        inst.input.value = active.label;
        closeList(inst, true);
      } else commit(inst, active);
      return;
    }
    if (key === "Escape") {
      if (!inst.open) return; // let the panel's own Escape handler close it
      e.preventDefault();
      e.stopPropagation(); // the panel must not close on this first Escape
      closeList(inst);
      return;
    }
    if (key === "Tab") {
      if (!inst.open) return;
      closeList(inst); // no preventDefault: focus leaves naturally
    }
  });

  // A focus loss outside the component closes the list. relatedTarget
  // null counts as outside (clicking a non-focusable element); a star click
  // keeps focus inside the root, so it stays exempt.
  root.addEventListener("focusout", (e: FocusEvent) => {
    const related = e.relatedTarget as Node | null;
    if (related !== null && root.contains(related)) return;
    if (!inst.open) return;
    closeList(inst);
  });

  return { root };
}

export function updateOptionPicker(root: HTMLElement, opts: OptionPickerOptions): void {
  const inst = mounted.get(root);
  if (inst === undefined) return;
  inst.picker = opts.picker;
  inst.pendingValue = opts.pendingValue;
  inst.favorites = opts.favorites;
  inst.intents = opts.intents;
  inst.emptyLabel = opts.emptyLabel;
  // A renamed picker must not keep a stale accessible name/tooltip.
  inst.input.setAttribute("aria-label", opts.picker.name);
  inst.input.title = opts.picker.name;
  inst.list.setAttribute("aria-label", opts.picker.name);
  render(inst, false);
  // A closed combobox always displays the committed label, focused or not.
  if (!inst.open) inst.input.value = currentLabel(inst);
}

export function disposeOptionPicker(root: HTMLElement): void {
  const inst = mounted.get(root);
  if (inst === undefined) return;
  closeList(inst);
  inst.list.remove();
  mounted.delete(root);
}
