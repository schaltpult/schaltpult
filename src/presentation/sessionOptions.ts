// Canonical session-options view model. Pure/vscode-free (CONVENTIONS.md) — the wire
// calls live in chatAggregate (owner.operation analog), the renderer mirrors
// only the view model shapes.

import {
  LEGACY_MODE_OPTION_ID,
  type AdvertisedSessionOption,
  type ConfigOptionView,
  type SessionOptionsView,
} from "../domain/acpProjection.js";
import { getOwnValue } from "../storage/dictionary.js";

export type OptionsCategory = "Mode" | "Model" | "Thought" | "Other";

type PickerValue = { value: string; label: string; description?: string; group?: string };

type OptionsPicker = {
  /** An on/off option: `values` are "true" and "false". */
  toggle?: true;
  /** configId, or "mode" for the single legacy-modes picker. */
  id: string;
  name: string;
  description?: string;
  currentValue: string;
  currentLabel: string;
  values: PickerValue[];
};

export type OptionsCategoryBlock = { category: OptionsCategory; pickers: OptionsPicker[] };

const CATEGORY_LABELS: Record<string, OptionsCategory> = {
  mode: "Mode",
  model: "Model",
  model_config: "Model",
  thought_level: "Thought",
};
const CATEGORY_ORDER: OptionsCategory[] = ["Mode", "Model", "Thought", "Other"];

/** Spec category → panel header; `_`-custom and unknown/missing → Other. */
export function categoryOf(category: string | undefined): OptionsCategory {
  return getOwnValue(CATEGORY_LABELS, category ?? "") ?? "Other";
}

/**
 * The one picker the palette's "Set Agent Mode/Model" command lists.
 * Precedence: the first option whose raw category is exactly `kind` (the
 * spec's designated selector), in array order; else the first option in the
 * panel category (`model_config` shares "Model" with `model`) — the
 * panel-equivalent fallback, so an agent with only `model_config` still
 * gets a picker. An on/off option chooses no model.
 */
export function findCategoryOption(
  options: readonly ConfigOptionView[],
  kind: "mode" | "model",
): ConfigOptionView | undefined {
  const label = CATEGORY_LABELS[kind];
  const choices = kind === "model" ? options.filter((o) => o.type !== "boolean") : options;
  return choices.find((o) => o.category === kind)
    ?? choices.find((o) => categoryOf(o.category) === label);
}

/**
 * A provisional chat (nothing captured yet) consumes the
 * per-agent cached snapshot exactly as if the values had arrived live. A
 * captured view always wins; `source: "none"` is never pre-filled.
 */
export function prefillSessionOptions(
  captured: SessionOptionsView | null | undefined,
  cached: SessionOptionsView | null | undefined,
): SessionOptionsView | null {
  if ((captured === undefined || captured === null) && cached !== null && cached !== undefined) {
    return cached;
  }
  return captured ?? null;
}

/**
 * Display-only filter: removes hidden session option ids from the view.
 * Matches `configOptions` ids exactly; the literal id `"mode"` hides the
 * single legacy/mode selector. Unknown ids are ignored. The aggregate keeps
 * the full list; only what the view receives is filtered.
 */
export function hideSessionOptions(
  view: SessionOptionsView,
  hidden: readonly string[] | undefined,
): SessionOptionsView {
  if (hidden === undefined || hidden.length === 0 || view.source === "none") return view;
  const hiddenIds = new Set(hidden);
  if ("available" in view) {
    return hiddenIds.has(LEGACY_MODE_OPTION_ID) ? { source: "none" } : view;
  }
  const options = view.options.filter((option) => !hiddenIds.has(option.id));
  return options.length === view.options.length
    ? view
    : { source: "configOptions", options };
}

/** The options an agent has advertised, in display order, for settings checkboxes.
 * Legacy modes expose the single `"mode"` selector id. */
export function advertisedSessionOptions(view: SessionOptionsView | null | undefined): AdvertisedSessionOption[] {
  if (view === null || view === undefined || view.source === "none") return [];
  if (view.source === "modes") return [{ id: LEGACY_MODE_OPTION_ID, name: "Mode" }];
  return view.options.map((option) => ({ id: option.id, name: option.name }));
}

/** Order `[id, value]` picks by the agent's advertised option order; unknown
 * ids keep their relative pending order. */
export function orderPicksByAdvertised(
  view: SessionOptionsView | null | undefined,
  picks: readonly (readonly [string, string])[],
): Array<[string, string]> {
  const unchanged = (): Array<[string, string]> => picks.map(([id, value]) => [id, value]);
  if (view?.source !== "configOptions") return unchanged();
  const rank = new Map(view.options.map((option, index) => [option.id, index]));
  if (rank.size === 0) return unchanged();
  return picks
    .map(([id, value], index) => ({ id, value, rank: rank.get(id) ?? Number.MAX_SAFE_INTEGER, index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ id, value }): [string, string] => [id, value]);
}

/** One picker of the options panel (a config option or the model picker). */
export type PanelPicker = ReturnType<typeof buildOptionsPanel>["blocks"][number]["pickers"][number];

/** Only choices of the Model category can be favourites, not its switches. */
export function takesFavorites(category: OptionsCategory | undefined, picker: { toggle?: true }): boolean {
  return category === "Model" && picker.toggle !== true;
}

/** Canonical panel view. `pending` = nothing captured yet (provisional
 * chat); source "none" is the no-options fallback (opener disabled).
 * `cached` pre-fills the pending state only. */
export function buildOptionsPanel(
  view: SessionOptionsView | null | undefined,
  cached?: SessionOptionsView | null,
): {
  blocks: OptionsCategoryBlock[];
  pending: boolean;
} {
  view = prefillSessionOptions(view, cached) ?? undefined;
  if (view === undefined || view === null) return { blocks: [], pending: true };
  if (view.source === "none") return { blocks: [], pending: false };
  if (view.source === "modes") {
    const current = view.available.find((m) => m.id === view.currentId);
    return {
      blocks: [{
        category: "Mode",
        pickers: [{
          id: LEGACY_MODE_OPTION_ID,
          name: "Mode",
          currentValue: view.currentId ?? "",
          currentLabel: current?.name ?? view.currentId ?? "",
          values: view.available.map((m) => ({ value: m.id, label: m.name })),
        }],
      }],
      pending: false,
    };
  }
  // Array order preserved per category; empty categories omitted (zero-one-many).
  const byCategory = new Map<OptionsCategory, OptionsPicker[]>();
  for (const option of view.options) {
    const category = categoryOf(option.category);
    const pickers = byCategory.get(category) ?? [];
    pickers.push({
      ...(option.type === "boolean" ? { toggle: true as const } : {}),
      id: option.id,
      name: option.name,
      ...(option.description !== undefined ? { description: option.description } : {}),
      currentValue: option.currentValue,
      currentLabel: option.values.find((v) => v.value === option.currentValue)?.label ?? option.currentValue,
      // canonical projection keeps the group label — the
      // shared picker renders group headers from it instead of flattening it away
      values: option.values.map((v) => ({
        value: v.value,
        label: v.label,
        ...(v.description !== undefined ? { description: v.description } : {}),
        ...(v.group !== undefined ? { group: v.group } : {}),
      })),
    });
    byCategory.set(category, pickers);
  }
  const blocks = CATEGORY_ORDER
    .filter((c) => (byCategory.get(c) ?? []).length > 0)
    .map((c) => ({ category: c, pickers: byCategory.get(c)! }));
  return { blocks, pending: false };
}
