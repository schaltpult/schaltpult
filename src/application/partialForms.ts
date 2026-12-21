// The one bounded-values parser shared by the native panel
// and the standalone channel. Browser-safe — no Node-only imports. Refusal is
// a tagged union carrying an explicit reason; it never throws and never
// reports success as a bare boolean.

import { isPlainObject } from "../util/guards.js";

export type PartialFormValue = string | number | boolean | readonly string[];
export type PartialFormValues = Readonly<Record<string, PartialFormValue>>;

export type PartialFormParse =
  | { ok: true; values: PartialFormValues }
  | { ok: false; reason: string };

const MAX_KEYS = 64;
const MAX_KEY_LENGTH = 256;
const MAX_STRING_LENGTH = 20_000;
const MAX_ARRAY_ITEMS = 100;

function parseValue(value: unknown): PartialFormValue | undefined {
  if (typeof value === "string") return value.length > MAX_STRING_LENGTH ? undefined : value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) return undefined;
    if (!value.every((item): item is string => typeof item === "string" && item.length <= MAX_STRING_LENGTH)) return undefined;
    return [...value];
  }
  return undefined;
}

/** Bound every key/value the browser may store as a partial form answer. */
export function parsePartialFormValues(raw: unknown): PartialFormParse {
  if (!isPlainObject(raw)) return { ok: false, reason: "partial form values must be a plain object" };
  const entries = Object.entries(raw);
  if (entries.length > MAX_KEYS) return { ok: false, reason: `partial form values exceed ${MAX_KEYS} keys` };
  const values: Record<string, PartialFormValue> = {};
  for (const [key, value] of entries) {
    if (key.length > MAX_KEY_LENGTH) return { ok: false, reason: `partial form key exceeds ${MAX_KEY_LENGTH} characters` };
    if (key === "__proto__") return { ok: false, reason: "partial form key is reserved" };
    const parsed = parseValue(value);
    if (parsed === undefined) return { ok: false, reason: `partial form value for "${key}" is not a bounded primitive` };
    values[key] = parsed;
  }
  return { ok: true, values };
}
