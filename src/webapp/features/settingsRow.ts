// Settings row rendering: per-key row markup, the inline Saved · Undo notice,
// row lookup and focus preservation. DOM only; the feature passes state and
// mutations through the row port.

import type { SettingsFacts, SettingsScope, SettingsValue, SettingsValueFacts, StoredLayer } from "../../client/settingsEdits.js";
import { SCOPE_LABELS } from "../../presentation/scopeLabels.js";
import { SETTINGS_META } from "../../presentation/settingsView.js";
import { isSettingsKey, type SettingsKey } from "../../domain/settingsCatalog.js";
import { icon } from "../../webview/icons.js";

export type SettingsRowNotice = {
  scope: SettingsScope;
  previous: StoredLayer;
  entryRevision: string | null;
  timer: unknown;
};

export type SettingsCommitOutcome = "sent" | "refused-offline" | "skipped";

export type SettingsRowPort = {
  /** The row list that holds every settings row. */
  readonly list: HTMLElement;
  /** Whether the settings panel is currently hidden. */
  hidden(): boolean;
  /** Bumped on every row rebuild; a blur from a replaced row is not a commit. */
  rowGeneration(): number;
  activeScope(key: SettingsKey): SettingsScope;
  draftOf(key: SettingsKey, scope: SettingsScope): { readonly value: string; readonly state: "clean" | "typed" | "kept" } | undefined;
  noticeOf(key: SettingsKey): SettingsRowNotice | undefined;
  onDraftChange(key: SettingsKey, scope: SettingsScope, value: string): void;
  onSubmit(key: SettingsKey): SettingsCommitOutcome;
  onRemove(key: SettingsKey): void;
  onUndoNotice(key: SettingsKey): void;
  takeBack(key: SettingsKey, scope: SettingsScope, previousValue: string): void;
};

export type SettingsFocus = {
  key: SettingsKey;
  role: string;
  selectionStart?: number;
  selectionEnd?: number;
};

export type SettingsRows = {
  rowElement(key: SettingsKey): HTMLElement | undefined;
  paintRowNotice(slot: HTMLElement, key: SettingsKey): void;
  refreshRowNotice(key: SettingsKey): void;
  showInvalid(key: SettingsKey, message: string): void;
  clearInvalid(key: SettingsKey): void;
  buildRow(key: SettingsKey, facts: SettingsFacts): HTMLElement;
  captureFocus(): SettingsFocus | null;
  restoreFocus(snapshot: SettingsFocus | null): void;
};

export function settingsKeyLabel(key: SettingsKey): string {
  return SETTINGS_META[key].label;
}

export function formatSettingsValue(key: SettingsKey, value: SettingsValue): string {
  return SETTINGS_META[key].format(value);
}

function shippedDefaultLayer(key: SettingsKey): { value: SettingsValue; revision: string } {
  return { value: SETTINGS_META[key].default, revision: "" };
}

function layerValue(key: SettingsKey, layer: SettingsValueFacts["layers"]["global"] | undefined): string {
  return layer === undefined ? "not set" : formatSettingsValue(key, layer.value);
}

/** The full Default / Global / This project list for the info button. */
function layersText(key: SettingsKey, projection: SettingsValueFacts): string {
  return [
    `${SCOPE_LABELS.default}: ${layerValue(key, shippedDefaultLayer(key))} (shipped)`,
    `${SCOPE_LABELS.global}: ${layerValue(key, projection.layers.global)}`,
    `${SCOPE_LABELS.project}: ${layerValue(key, projection.layers.project)}`,
  ].join("\n");
}

/** For a scope that stores no value of its own. */
function inheritedText(key: SettingsKey, scope: SettingsScope, projection: SettingsValueFacts): string {
  const from = (scope === "project" ? projection.layers.global : undefined) ?? shippedDefaultLayer(key);
  return `Not set, inherits ${formatSettingsValue(key, from.value)}`;
}

export function createSettingsRows(port: SettingsRowPort): SettingsRows {
  function rowElement(key: SettingsKey): HTMLElement | undefined {
    for (const row of Array.from(port.list.querySelectorAll<HTMLElement>("li"))) {
      if (row.dataset.key === key) return row;
    }
    return undefined;
  }

  function paintRowNotice(slot: HTMLElement, key: SettingsKey): void {
    const notice = port.noticeOf(key);
    slot.replaceChildren();
    if (notice === undefined) {
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    const text = document.createElement("span");
    text.className = "settings-saved-text";
    text.textContent = "Saved";
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "settings-undo-link";
    undo.dataset.role = "settings-undo";
    undo.textContent = "Undo";
    undo.setAttribute("aria-label", `Undo ${settingsKeyLabel(key)} save`);
    // Keep focus on a dirty input so this click never doubles as a blur-save.
    undo.addEventListener("mousedown", (event) => event.preventDefault());
    undo.addEventListener("click", () => port.onUndoNotice(key));
    slot.append(text, undo);
  }

  function refreshRowNotice(key: SettingsKey): void {
    const slot = rowElement(key)?.querySelector<HTMLElement>("[data-role='settings-row-status']");
    if (slot !== undefined && slot !== null) paintRowNotice(slot, key);
  }

  function showInvalid(key: SettingsKey, message: string): void {
    const row = rowElement(key);
    const target = row?.querySelector<HTMLElement>("[data-role='settings-invalid']");
    if (target === undefined || target === null) return;
    target.textContent = message;
    target.hidden = false;
  }

  function clearInvalid(key: SettingsKey): void {
    const row = rowElement(key);
    const target = row?.querySelector<HTMLElement>("[data-role='settings-invalid']");
    if (target === undefined || target === null) return;
    target.textContent = "";
    target.hidden = true;
  }

  function buildRow(key: SettingsKey, facts: SettingsFacts): HTMLElement {
    const generation = port.rowGeneration();
    const projection = facts.settings[key];
    const scope = port.activeScope(key);
    const draft = port.draftOf(key, scope);
    const inherited = inheritedText(key, scope, projection);
    const row = document.createElement("li");
    row.className = "settings-row";
    row.dataset.key = key;

    const main = document.createElement("div");
    main.className = "settings-row-main";

    const labelBlock = document.createElement("div");
    labelBlock.className = "settings-row-label";

    const titleLine = document.createElement("div");
    titleLine.className = "settings-row-title";

    const heading = document.createElement("h4");
    heading.className = "settings-key";
    heading.textContent = settingsKeyLabel(key);

    const infoLayersText = layersText(key, projection);
    const layersDesc = document.createElement("span");
    layersDesc.className = "sr-only";
    layersDesc.id = `settings-layers-${key}`;
    layersDesc.textContent = infoLayersText;

    const info = document.createElement("button");
    info.type = "button";
    info.className = "settings-info acp-icon-btn";
    info.dataset.role = "settings-layers-info";
    info.setAttribute("aria-label", `${settingsKeyLabel(key)} layers`);
    info.setAttribute("aria-describedby", layersDesc.id);
    info.title = infoLayersText;
    info.append(icon("info", 14));

    titleLine.append(heading, info);

    const description = document.createElement("p");
    description.className = "settings-hint";
    description.textContent = SETTINGS_META[key].description;

    labelBlock.append(titleLine, description, layersDesc);

    const side = document.createElement("div");
    side.className = "settings-row-side";

    let valueInput: HTMLInputElement | HTMLSelectElement;
    const makeSelect = (entries: ReadonlyArray<readonly [string, string]>): HTMLSelectElement => {
      const value = entries.some(([entryValue]) => entryValue === draft?.value) ? draft!.value : "";
      const select = document.createElement("select");
      select.dataset.role = "settings-value";
      if (value === "") {
        // Shown, never chosen: Reset is the way back to it.
        const none = document.createElement("option");
        none.value = "";
        none.textContent = inherited;
        none.disabled = true;
        none.hidden = true;
        select.append(none);
      }
      for (const [entryValue, entryLabel] of entries) {
        const option = document.createElement("option");
        option.value = entryValue;
        option.textContent = entryLabel;
        select.append(option);
      }
      select.value = value;
      return select;
    };
    const meta = SETTINGS_META[key];
    if (meta.options !== undefined) {
      valueInput = makeSelect(meta.options);
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.dataset.role = "settings-value";
      input.value = draft?.value ?? "";
      input.placeholder = inherited;
      valueInput = input;
    }

    const keyLabel = settingsKeyLabel(key);
    valueInput.setAttribute("aria-label", `${keyLabel} value`);

    const storedLayer = scope === "project" ? projection.layers.project : projection.layers.global;
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "settings-reset-link";
    reset.dataset.role = "settings-row-reset";
    reset.textContent = "Reset";
    reset.setAttribute("aria-label", `Reset ${keyLabel} in ${SCOPE_LABELS[scope]}`);
    // Keep focus on a dirty input so this click never doubles as a blur-save.
    reset.addEventListener("mousedown", (event) => event.preventDefault());
    reset.addEventListener("click", () => port.onRemove(key));

    const noticeSlot = document.createElement("span");
    noticeSlot.className = "settings-row-notice";
    noticeSlot.dataset.role = "settings-row-status";
    noticeSlot.hidden = true;

    side.append(valueInput);
    if (storedLayer !== undefined) side.append(reset);
    side.append(noticeSlot);

    const invalid = document.createElement("p");
    invalid.dataset.role = "settings-invalid";
    invalid.hidden = true;

    const changed = (): void => {
      port.onDraftChange(key, scope, valueInput.value);
    };
    const commitTyped = (): void => {
      if (port.draftOf(key, scope)?.state === "typed") port.onSubmit(key);
    };

    if (meta.commit === "enter-blur") {
      valueInput.addEventListener("input", changed);
      valueInput.addEventListener("keydown", (event) => {
        if ((event as KeyboardEvent).key !== "Enter") return;
        event.preventDefault();
        commitTyped();
      });
      valueInput.addEventListener("blur", () => {
        // A broadcast re-render replaces the row; the replaced input's blur
        // is not a user commit and must never post with the stale revision.
        if (generation !== port.rowGeneration() || !valueInput.isConnected) return;
        commitTyped();
      });
    } else {
      valueInput.addEventListener("change", () => {
        const previousValue = port.draftOf(key, scope)?.value ?? valueInput.value;
        changed();
        if (port.onSubmit(key) !== "refused-offline") return;
        port.takeBack(key, scope, previousValue);
        valueInput.value = previousValue;
      });
    }

    main.append(labelBlock, side);
    row.append(main);

    // Round 3 polish: shipped defaults need no line; the control already
    // shows the value and the info button lists the layers.
    if (projection.scope !== scope && projection.scope !== "default") {
      const effective = document.createElement("p");
      effective.className = "settings-effective";
      effective.dataset.role = "settings-effective";
      effective.textContent = `Effective: ${formatSettingsValue(key, projection.value)} (from ${SCOPE_LABELS[projection.scope]})`;
      row.append(effective);
    }
    row.append(invalid);
    if (port.noticeOf(key) !== undefined) paintRowNotice(noticeSlot, key);
    return row;
  }

  /** The focused control inside a settings row, so a rebuild can restore it. */
  function captureFocus(): SettingsFocus | null {
    const active = document.activeElement as HTMLElement | null;
    if (port.hidden() || active === null || active === undefined || !port.list.contains(active)) return null;
    let key: string | undefined;
    let role: string | undefined;
    let node: HTMLElement | null = active;
    while (node !== null && node !== port.list) {
      if (role === undefined && node.dataset.role !== undefined && node.dataset.role !== "") role = node.dataset.role;
      if (key === undefined && node.dataset.key !== undefined && node.dataset.key !== "") key = node.dataset.key;
      node = node.parentElement;
    }
    if (key === undefined || role === undefined || !isSettingsKey(key)) return null;
    const snapshot: SettingsFocus = { key, role };
    const selectable = active as unknown as { selectionStart?: unknown; selectionEnd?: unknown };
    if (typeof selectable.selectionStart === "number" && typeof selectable.selectionEnd === "number") {
      snapshot.selectionStart = selectable.selectionStart;
      snapshot.selectionEnd = selectable.selectionEnd;
    }
    return snapshot;
  }

  function restoreFocus(snapshot: SettingsFocus | null): void {
    if (snapshot === null) return;
    const row = rowElement(snapshot.key);
    if (row === undefined) return;
    let target: HTMLElement | null = null;
    for (const candidate of Array.from(row.querySelectorAll<HTMLElement>("[data-role]"))) {
      if (candidate.dataset.role === snapshot.role) { target = candidate; break; }
    }
    // A vanished control (Reset after removal, Undo after save) is not recreated.
    if (target === null) return;
    target.focus();
    if (snapshot.selectionStart !== undefined && snapshot.selectionEnd !== undefined) {
      const input = target as HTMLInputElement;
      if (typeof input.setSelectionRange === "function") {
        input.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd);
      }
    }
  }

  return { rowElement, paintRowNotice, refreshRowNotice, showInvalid, clearInvalid, buildRow, captureFocus, restoreFocus };
}
