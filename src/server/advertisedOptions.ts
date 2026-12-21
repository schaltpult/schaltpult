// Per-agent advertised session options for the settings editor's hidden-options
// checkboxes: ids and display names only, projected from a project's persisted
// per-agent options cache. Never filtered by hiddenOptions (the editor toggles them).

import type { AdvertisedSessionOption, SessionOptionsView } from "../domain/acpProjection.js";
import { advertisedSessionOptions } from "../presentation/sessionOptions.js";

export function advertisedOptionsFor(
  getView: ((agentName: string) => SessionOptionsView | undefined) | undefined,
  names: Iterable<string>,
): Record<string, AdvertisedSessionOption[]> {
  const out: Record<string, AdvertisedSessionOption[]> = {};
  if (getView === undefined) return out;
  for (const name of names) {
    const advertised = advertisedSessionOptions(getView(name));
    if (advertised.length > 0) out[name] = advertised;
  }
  return out;
}

/** The optional wire field: present only when at least one agent advertised options. */
export function advertisedOptionsField(
  getView: ((agentName: string) => SessionOptionsView | undefined) | undefined,
  names: Iterable<string>,
): { advertisedOptions?: Record<string, AdvertisedSessionOption[]> } {
  const advertisedOptions = advertisedOptionsFor(getView, names);
  return Object.keys(advertisedOptions).length > 0 ? { advertisedOptions } : {};
}
