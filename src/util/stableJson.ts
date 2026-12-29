import { isPlainObject } from "./guards.js";

/** Sorted-key JSON so wire-delivered object key order cannot change a
 * signature. Arrays keep their order; `undefined` members are omitted exactly
 * as `JSON.stringify` would. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (!isPlainObject(entry)) return entry;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(entry).sort()) sorted[key] = entry[key];
    return sorted;
  });
}
