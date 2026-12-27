// The mounted options-view component.
// Owns the in-pane session-options panel — one shared editable picker per
// config identity (Model with favorites, every other category without) or a
// checkbox for an on/off option, the
// pending "applying…" affordance, the rollback notice and the auto-approve
// toggle. Pickers are patched in place keyed by configId so unrelated pushes
// never replace the focused input or its open list; a genuinely removed picker
// hands focus to the next picker, else the opener (component-local fallback).
// All option state stays host-authoritative (optimistic picks + rollback).

import { getOwnValue } from "../storage/dictionary.js";
import { buildPanelLite, type SessionOptionsLite } from "./statusBar.js";
import { takesFavorites, type OptionsCategory, type PanelPicker } from "../presentation/sessionOptions.js";
import { createOptionControl, disposeOptionControl, OPTION_CONTROL_SELECTOR, OPTION_FOCUS_SELECTOR, updateOptionControl, returnFocusTo } from "./optionControl.js";
import type { InteractionCapabilities } from "./capabilities.js";
import { activeElement, h } from "./dom.js";
import { isImeComposing } from "./ime.js";
import type { FieldRef } from "../messages/model.js";
import { AUTO_CONTINUE } from "../presentation/usageLimit.js";
import type { AutoContinue } from "../wire/protocol.js";

export interface OptionsViewState {
  sessionOptions: SessionOptionsLite | null;
  pendingPicks: Record<string, string>;
  autoApprove: boolean;
  autoContinue: "off" | AutoContinue;
  /** Per configId favorite values pushed by the host. */
  favorites: Record<string, readonly string[]>;
}

export interface OptionsViewIntents {
  /** False when the choice did not go out. */
  select(configId: string, value: string): boolean | void;
  toggleFavorite(configId: string, value: string, favorite: boolean): void;
  autoApproveToggle(enabled: boolean): void;
  autoContinue(mode: "off" | AutoContinue): void;
  /** Close requested from inside the panel (Escape / Close button). */
  close(): void;
  /** Focus fallback target outside the panel (the bar's opener). */
  focusOpener(): void;
  /** The message bar's marker for a picker field (4B: the panel's error line moved there). */
  markerFor?(field: FieldRef): HTMLElement | null;
}

export interface OptionsView {
  readonly chatId: string;
  readonly root: HTMLElement;
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  /** Patch the pickers to the pushed state, keyed by configId. */
  update(state: OptionsViewState): void;
  dispose(): void;
}

const OPTIONS_ESCAPE_HINT = "Esc closes options";

export function createOptionsView(opts: {
  chatId: string;
  intents: OptionsViewIntents;
  /** Host-advertised affordances; omitted = everything offered (native). */
  capabilities?: InteractionCapabilities;
}): OptionsView {
  const { chatId, intents, capabilities = {} } = opts;
  let state: OptionsViewState = {
    sessionOptions: null, pendingPicks: {},
    autoApprove: false, autoContinue: "off", favorites: {},
  };
  /** Keyed picker rows (configId → row element). */
  const rows = new Map<string, HTMLElement>();
  const rowOrder: string[] = []; // canonical block order from the last build

  const panel = h("div");
  panel.dataset.role = "options-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "false"); // dismissible; chat continues
  panel.setAttribute("aria-label", "Session options");
  // The container is the open-focus target, so it must be
  // programmatically focusable without joining the tab order.
  panel.setAttribute("tabindex", "-1");
  panel.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation(); // Consumed — never cancels the turn
    intents.close();
  });
  const head = h("div", "panel-head");
  const heading = h("div", "card-title");
  heading.textContent = "Session options";
  const closeButton = h("button", "btn-secondary");
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close session options");
  closeButton.addEventListener("click", () => intents.close());
  head.append(heading, closeButton);
  panel.appendChild(head);

  const hint = h("div", "options-hint");
  hint.textContent = OPTIONS_ESCAPE_HINT;
  panel.appendChild(hint);

  const body = h("div");
  panel.appendChild(body);

  // A host that refuses the auto-approve intent gets no dead toggle.
  let toggleBox: HTMLInputElement | null = null;
  if (capabilities.autoApprove !== false) {
    const toggleLabel = h("label", "auto-approve");
    const box = h("input") as HTMLInputElement;
    toggleBox = box;
    box.setAttribute("type", "checkbox");
    const text = h("span");
    text.textContent = "Auto-approve in this chat";
    toggleLabel.title = "Applies from the next request onward; never persists";
    toggleLabel.append(box, text);
    box.addEventListener("change", () => intents.autoApproveToggle(box.checked));
    panel.appendChild(toggleLabel);
  }

  const continueGroup = h("fieldset", "auto-continue");
  const legend = h("legend");
  legend.textContent = AUTO_CONTINUE.label;
  continueGroup.append(legend);
  const continueBoxes = AUTO_CONTINUE.choices.map(({ mode, label, detail }) => {
    const row = h("label", "auto-continue-choice");
    const box = h("input") as HTMLInputElement;
    box.setAttribute("type", "radio");
    box.setAttribute("name", `auto-continue:${chatId}`);
    box.value = mode;
    box.addEventListener("change", () => intents.autoContinue(mode));
    const text = h("span");
    text.textContent = `${label}: ${detail.charAt(0).toLowerCase()}${detail.slice(1)}`;
    row.append(box, text);
    continueGroup.append(row);
    return box;
  });
  const about = h("div", "options-hint");
  about.textContent = AUTO_CONTINUE.about;
  continueGroup.append(about);
  panel.appendChild(continueGroup);

  let builtFor = ""; // signature of the block/picker structure last rendered

  function pickerOf(configId: string): { picker: PanelPicker; category: OptionsCategory } | undefined {
    const { blocks } = buildPanelLite(state.sessionOptions);
    for (const block of blocks) {
      const found = block.pickers.find((p) => p.id === configId);
      if (found !== undefined) return { picker: found, category: block.category };
    }
    return undefined;
  }

  function pickerOptions(picker: PanelPicker, category: OptionsCategory) {
    const favorites = takesFavorites(category, picker)
      ? { values: getOwnValue(state.favorites, picker.id) ?? [], toggle: intents.toggleFavorite }
      : undefined;
    return {
      picker,
      pendingValue: getOwnValue(state.pendingPicks, picker.id),
      intents: { select: intents.select },
      ...(favorites !== undefined ? { favorites } : {}),
      variant: "inline" as const,
      toggleText: "state" as const,
      emptyLabel: category === "Model" ? "No models match" : "No matching options",
    };
  }

  function buildRow(picker: PanelPicker, category: OptionsCategory): HTMLElement {
    const row = h("div", "picker");
    row.dataset.configId = picker.id;
    const label = h("div", "picker-label");
    label.textContent = picker.name; // agent data, textContent only
    if (picker.description !== undefined) label.title = picker.description;
    row.appendChild(label);
    const current = h("div", "picker-current");
    current.appendChild(createOptionControl(pickerOptions(picker, category)));
    const pendingLabel = h("span", "pending-label");
    current.appendChild(pendingLabel);
    row.appendChild(current);
    return row;
  }

  /** The pending affordance — one writer for both control kinds, so the
   * combobox row never renders without `applying…` after a rebuild. */
  function syncPendingLabel(row: HTMLElement, picker: PanelPicker): void {
    const el = row.querySelector(".pending-label") as HTMLElement | null | undefined;
    if (el == null) return;
    el.textContent = getOwnValue(state.pendingPicks, picker.id) !== undefined ? "applying…" : "";
  }

  function structureSignature(): string {
    const { blocks, pending } = buildPanelLite(state.sessionOptions);
    if (pending) return "pending";
    // Every picker patches in place, so only identity/name/category matter:
    // a values-only push must never rebuild the row (a rebuild would destroy
    // the focused input and the open list).
    return JSON.stringify(blocks.map((b) => ({
      category: b.category,
      pickers: b.pickers.map((p) => [p.id, p.name, p.toggle === true]),
    })));
  }

  /** Move each live field marker from the bar next to its picker control. */
  function syncMarkers(): void {
    const markerFor = intents.markerFor;
    if (markerFor === undefined) return;
    for (const id of rowOrder) {
      const row = rows.get(id);
      const current = row?.querySelector(".picker-current") as HTMLElement | null | undefined;
      if (current == null) continue;
      const marker = markerFor(`option:${id}`);
      if (marker !== null && current.nextElementSibling !== marker) current.after(marker);
    }
  }

  function focusNextPicker(removedIds: string[]): void {
    const [focusedId] = removedIds;
    if (focusedId === undefined) return; // focus elsewhere: never steal it
    const same = rows.get(focusedId)?.querySelector(OPTION_CONTROL_SELECTOR) as HTMLElement | null | undefined;
    if (same != null) return returnFocusTo(same);
    const row = rowOrder.map((id) => rows.get(id)).find((r) => r !== undefined);
    const next = row?.querySelector(OPTION_FOCUS_SELECTOR);
    if (next != null) (next as HTMLElement).focus();
    else intents.focusOpener(); // no same-component target left
  }

  /** Release the mounted pickers (list node + instance) before their rows
   * are dropped by a rebuild/dispose instead of relying on WeakMap GC. */
  function disposePickers(): void {
    for (const row of rows.values()) {
      const root = row.querySelector(OPTION_CONTROL_SELECTOR) as HTMLElement | null | undefined;
      if (root != null) disposeOptionControl(root);
    }
  }

  function rebuild(): void {
    const { blocks, pending } = buildPanelLite(state.sessionOptions);
    // capture focus-inside-removed BEFORE the rows map is cleared
    const active = activeElement();
    const removedIds = [...rows.keys()].filter((id) => {
      const row = rows.get(id);
      return row !== undefined && active != null && row.contains(active);
    });
    disposePickers();
    body.textContent = "";
    rows.clear();
    rowOrder.length = 0;
    if (pending) {
      const note = h("div", "pending-note");
      note.textContent = "Session options — pending";
      body.appendChild(note);
      focusNextPicker(removedIds);
      return;
    }
    let lastCategory: string | undefined;
    for (const block of blocks) {
      if (block.category !== lastCategory) {
        const cat = h("div", "panel-cat");
        cat.textContent = block.category;
        body.appendChild(cat);
      }
      lastCategory = block.category;
      for (const picker of block.pickers) {
        const row = buildRow(picker, block.category);
        rows.set(picker.id, row);
        rowOrder.push(picker.id);
        syncPendingLabel(row, picker);
        body.appendChild(row);
      }
    }
    focusNextPicker(removedIds);
  }

  return {
    chatId,
    root: panel,
    get isOpen(): boolean {
      return (panel as HTMLElement).parentElement != null;
    },
    open(): void {
      if (this.isOpen) return;
      builtFor = "";
      this.update(state);
    },
    close(): void {
      panel.remove();
    },
    update(next: OptionsViewState): void {
      state = next;
      if (toggleBox !== null) toggleBox.checked = state.autoApprove;
      for (const box of continueBoxes) box.checked = box.value === state.autoContinue;
      const signature = structureSignature();
      if (signature !== builtFor) {
        builtFor = signature;
        rebuild(); // structure changed — rows re-keyed (content synced inside)
      } else {
        for (const id of rowOrder) {
          const row = rows.get(id);
          const found = pickerOf(id);
          if (row === undefined || found === undefined) continue;
          const { picker, category } = found;
          const root = row.querySelector(OPTION_CONTROL_SELECTOR) as HTMLElement | null | undefined;
          if (root != null) updateOptionControl(root, pickerOptions(picker, category));
          syncPendingLabel(row, picker);
        }
      }
      syncMarkers();
    },
    dispose(): void {
      disposePickers();
      panel.remove();
      rows.clear();
      rowOrder.length = 0;
    },
  };
}
