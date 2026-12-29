// Best-effort access to browser storage. Storage is a hint only: every call
// takes an optional store (injected in tests, absent in restricted browsers)
// and a storage exception degrades to the documented fallback or a no-op.

import type { KeyValueStore } from "../client/ports.js";

type Readable = Pick<KeyValueStore, "getItem"> | null | undefined;
type Writable = Pick<KeyValueStore, "setItem"> | null | undefined;
type Removable = Pick<KeyValueStore, "removeItem"> | null | undefined;
type FlagStorage = Pick<KeyValueStore, "getItem" | "setItem" | "removeItem"> | null | undefined;

/** Raw string read; absent or a throwing store reads as null. */
export function safeGet(storage: Readable, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Raw string write; a throwing or absent store is ignored. */
export function safeSet(storage: Writable, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch { /* storage is a hint only */ }
}

/** Key removal; a throwing or absent store is ignored. */
export function safeRemove(storage: Removable, key: string): void {
  try {
    storage?.removeItem(key);
  } catch { /* storage is a hint only */ }
}

/** JSON-parsed read; absent, corrupt or a throwing store reads as undefined. */
export function safeJson(storage: Readable, key: string): unknown {
  const raw = safeGet(storage, key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** A stored string flag: true only when the value is exactly `trueValue`. */
export function readFlag(storage: Readable, key: string, trueValue = "on"): boolean {
  return safeGet(storage, key) === trueValue;
}

/** Write or remove one flag; storage failure stays silent. */
export function writeFlag(storage: FlagStorage, key: string, on: boolean, trueValue = "on"): void {
  if (on) safeSet(storage, key, trueValue);
  else safeRemove(storage, key);
}

/** Read JSON and let `validate` shape it; anything rejected yields `fallback`. */
export function readJson<T>(
  storage: Readable,
  key: string,
  fallback: T,
  validate: (value: unknown) => T | undefined,
): T {
  const parsed = safeJson(storage, key);
  if (parsed === undefined) return fallback;
  try {
    const valid = validate(parsed);
    return valid === undefined ? fallback : valid;
  } catch {
    return fallback;
  }
}

/** Validate and serialize a JSON value; a refused or failing write is a no-op. */
export function writeJson(
  storage: Writable,
  key: string,
  value: unknown,
  validate: (value: unknown) => boolean,
): void {
  try {
    if (!validate(value)) return;
    const serialized = JSON.stringify(value);
    if (typeof serialized === "string") storage?.setItem(key, serialized);
  } catch { /* storage is a hint only */ }
}
