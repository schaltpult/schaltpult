// Characterisation seam for the PanelHostState each host builds. Both hosts hand
// the state to a shared validator on every inbound command, so the argument of
// that call IS the state: the probe wraps the validator's exports for the
// duration of one fixture, records the state and passes the call through. No
// production seam is involved, and the recorded object is the one the host built.

import assert from "node:assert/strict";
import type { PanelHostState } from "../../src/wire/intentValidator.js";

type ModuleFunctions = Record<string, (...args: unknown[]) => unknown>;

export type HostStateProbe = {
  /** Every state the host built while the probe was installed, oldest first. */
  readonly states: PanelHostState[];
  restore(): void;
};

/** A known command with an invalid payload: the host builds its state, the validator refuses, nothing mutates. */
export const PROBE_COMMAND = { command: "ui/composer-height", px: "not-a-number" } as const;

function install(moduleExports: ModuleFunctions, name: string, stateIndex: number, states: PanelHostState[]): () => void {
  const original = moduleExports[name];
  assert.equal(typeof original, "function", `${name} is exported`);
  const wrapped = (...args: unknown[]): unknown => {
    const state = args[stateIndex];
    if (typeof state === "object" && state !== null && "view" in state) states.push(state as PanelHostState);
    return original?.(...args);
  };
  Object.defineProperty(moduleExports, name, { value: wrapped, writable: true, configurable: true, enumerable: true });
  return () => {
    Object.defineProperty(moduleExports, name, { value: original, writable: true, configurable: true, enumerable: true });
  };
}

/** The native panel: `handleIntent` calls validatePanelIntent(raw, hostState()). */
export function probePanelHostState(): HostStateProbe {
  const validator: ModuleFunctions = require("../../src/wire/intentValidator.js");
  const states: PanelHostState[] = [];
  const restore = install(validator, "validatePanelIntent", 1, states);
  return { states, restore };
}
