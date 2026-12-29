// S09-F7: one pure answer to "what does this pick do to this options view".
// The optimistic fold, the guarded overlay and the already-in-effect check all
// read this outcome instead of restating the modes/configOptions branches.

import { LEGACY_MODE_OPTION_ID, type SessionOptionsView } from "../domain/acpProjection.js";

export type PickOutcome = {
  /** The option exists and advertises the picked value (guarded overlay). */
  readonly applicable: boolean;
  /** The view already reports that value. */
  readonly inEffect: boolean;
  /** The view with the pick folded in, without checking availability. */
  readonly next: SessionOptionsView;
};

export function pickOutcome(view: SessionOptionsView, configId: string, value: string): PickOutcome {
  if (view.source === "modes") {
    const isMode = configId === LEGACY_MODE_OPTION_ID;
    return {
      applicable: isMode && view.available.some((mode) => mode.id === value),
      inEffect: isMode && view.currentId === value,
      next: isMode ? { ...view, currentId: value } : view,
    };
  }
  if (view.source !== "configOptions") {
    return { applicable: false, inEffect: false, next: view };
  }
  const option = view.options.find((candidate) => candidate.id === configId);
  return {
    applicable: option !== undefined && option.values.some((candidate) => candidate.value === value),
    inEffect: option?.currentValue === value,
    next: {
      source: "configOptions",
      options: view.options.map((candidate) =>
        candidate.id === configId ? { ...candidate, currentValue: value } : candidate),
    },
  };
}
