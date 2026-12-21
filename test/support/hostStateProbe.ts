// Characterisation seam for the PanelHostState each host builds. Both hosts hand
// the state to a shared validator on every inbound command, so the argument of
// that call IS the state: the probe wraps the validator's exports for the
// duration of one fixture, records the state and passes the call through. No
// production seam is involved, and the recorded object is the one the host built.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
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

/** The browser channel: `dispatch` calls validateCommandAuthority(envelope, facts, hostState()). */
export function probeServerHostState(): HostStateProbe {
  const authority: ModuleFunctions = require("../../src/server/commandAuthority.js");
  const states: PanelHostState[] = [];
  const restore = install(authority, "validateCommandAuthority", 2, states);
  return { states, restore };
}

function sortKeys(value: unknown, rename: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map(entry => sortKeys(entry, rename));
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const renamed = rename.get(key) ?? key;
      out[renamed] = sortKeys(record[key], rename);
    }
    return out;
  }
  if (typeof value === "string") return rename.get(value) ?? value;
  return value;
}

/** Key-sorted pretty JSON with run-specific ids replaced by stable labels (JSON drops undefined). */
export function frozenJson(state: PanelHostState, ids: Record<string, string> = {}): string {
  return JSON.stringify(sortKeys(state, new Map(Object.entries(ids))), null, 2);
}

const DIR = path.resolve(__dirname, "..", "..", "..", "test", "fixtures", "hostStateGolden");

async function readGolden(file: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
}

/** Compare (or, with ACP_UPDATE_HOST_STATE_GOLDEN=1, record) one fixture of one host's golden file. */
export async function checkHostStateGolden(host: "panel" | "server", name: string, text: string): Promise<void> {
  const file = path.join(DIR, `${host}.json`);
  const actual: unknown = JSON.parse(text);
  const golden = await readGolden(file);
  if (process.env.ACP_UPDATE_HOST_STATE_GOLDEN === "1") {
    golden[name] = actual;
    await writeFile(file, `${JSON.stringify(golden, null, 2)}\n`, "utf8");
    return;
  }
  assert.ok(name in golden, `${host}: no golden recorded for "${name}"`);
  assert.equal(JSON.stringify(actual, null, 2), JSON.stringify(golden[name], null, 2), `${host}: host state changed for "${name}"`);
}

/** The fixture names a host's golden file holds, for the "no stale fixture" check. */
export async function goldenFixtureNames(host: "panel" | "server"): Promise<string[]> {
  return Object.keys(await readGolden(path.join(DIR, `${host}.json`)));
}
